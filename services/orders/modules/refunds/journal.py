"""Refund facade backed exclusively by the Orders money journal."""

from contextlib import asynccontextmanager
from pathlib import Path

from bt_contracts.orders.refunds.v1 import Command, Operation
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module
from service_app.custody_receipts import retained_policy_revision, retained_receipt
from service_app.movement_sources import refund_movement
from service_app.orders_kernel import decoded, lock_order

from .domain import Refused, scope

reserve_movement = Module(id='L13.journal', root=Path(__file__).resolve().parents[1] / 'journal',
                   routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=()).load('movements.py:reserve')


def project(command, row):
    pending = row['state'] == 'pending'
    return Operation(**{key: command[key] for key in (
        'operation_id', 'subject_id', 'watch_id', 'actor_id', 'organization_id', 'expected_revision',
        'amount_minor', 'currency',
    )}, state=row['state'], revision=row['revision'], pending_reason=('reconciliation' if row.get('delivery_review') else 'processing') if pending else None,
        next_actor='payout_operator' if pending else None, next_review_at=row['next_review_at'] if pending else None)


class Journal:
    def __init__(self, pool, provider, money_policy_reader=None):
        self.pool = pool
        self.money_policy_reader = money_policy_reader
        self.provider = provider

    @asynccontextmanager
    async def refund_transaction(self, command):
        if self.provider is None:
            raise Refused('unavailable')
        async with unit_of_work(self.pool) as tx:
            try:
                await lock_order(tx, command.subject_id)
            except PublicError as error:
                if error.code == 'order_unknown':
                    raise Refused('denied') from None
                raise
            yield Transaction(tx, self.provider, self.money_policy_reader)

    async def lookup(self, operation_id, actor_id, organization_id):
        if self.provider is None:
            raise Refused('unavailable')
        async with unit_of_work(self.pool) as tx:
            command = await tx.fetchval(
                """SELECT command FROM l24_refund_bindings WHERE operation_id=$1
                   AND command->>'actor_id'=$2
                   AND (command->>'organization_id') IS NOT DISTINCT FROM $3::text""",
                operation_id, str(actor_id), str(organization_id) if organization_id is not None else None,
            )
            if command is None:
                return None
            command = Command.model_validate(decoded(command))
            if command.actor_id != actor_id or command.organization_id != organization_id:
                return None
            await lock_order(tx, command.subject_id)
            scope(command, await self.provider.authority(tx, command))
            return await Transaction(tx, self.provider, self.money_policy_reader).prior(command)


class Transaction:
    def __init__(self, tx, provider, money_policy_reader=None):
        self.tx = tx
        self.money_policy_reader = money_policy_reader
        self.provider = provider
        self.custody = None
        self.basis_valid_until = None

    async def now(self):
        return await self.tx.fetchval('SELECT clock_timestamp()')

    async def authority(self, command):
        return await self.provider.authority(self.tx, command)

    async def prior(self, command):
        prior = await self.tx.fetchrow(
            'SELECT b.command,m.*,d.review_event_id IS NOT NULL AS delivery_review '
            'FROM l24_refund_bindings b JOIN l13_money_operations m ON m.id=b.operation_id '
            """LEFT JOIN l24_refund_delivery d ON d.operation_id=m.id
                WHERE b.operation_id=$1 AND m.order_id=$2 AND b.command->>'actor_id'=$3
                  AND (b.command->>'organization_id') IS NOT DISTINCT FROM $4::text""",
            command.operation_id, command.subject_id, str(command.actor_id),
            str(command.organization_id) if command.organization_id is not None else None,
        )
        if prior is None:
            return None
        if decoded(prior['command']) != command.model_dump(mode='json'):
            raise Refused('conflict')
        return project(command.model_dump(mode='json'), prior)

    async def facts(self, command):
        source = await self.provider.facts(self.tx, command)
        self.basis_valid_until = source.basis_valid_until
        order = await lock_order(self.tx, command.subject_id)
        retained = await self.tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1', command.subject_id)
        if (not retained or retained['quote_revision'] != command.quote_revision
                or order['watch_id'] != command.watch_id or order['quote_id'] != command.quote_id):
            raise Refused('stale')
        money = decoded(retained['snapshot'])
        policy = await retained_policy_revision(self.tx, command.subject_id, money)
        if policy is not None and (type(policy) is not int or policy != command.policy_revision):
            raise Refused('stale')
        kind = 'watch' if order['order_kind'] == 'sale' else 'job'
        private_sale = kind == 'watch' and retained['seller_type'] == 'private'
        if (source.buyer_id, source.kind, source.private_sale) != (order['buyer_id'], kind, private_sale):
            raise Refused('stale')
        payment = await self.tx.fetchrow('SELECT * FROM l13_journal_groups WHERE order_id=$1', command.subject_id)
        principal = money.get('price_minor')
        if type(principal) is not int or principal < 0:
            raise Refused('unavailable')
        rows = await self.tx.fetch("SELECT kind,state,amount_minor FROM l13_money_operations WHERE order_id=$1 AND state<>'declined'",
                                   command.subject_id)
        confirmed = sum(row['amount_minor'] for row in rows if row['kind'] == 'refund' and row['state'] == 'confirmed')
        unresolved = sum(row['amount_minor'] for row in rows if row['kind'] == 'refund' and row['state'] == 'pending')
        released = any(row['kind'] == 'release' for row in rows)
        current = decoded(await self.tx.fetchval(
            'SELECT body FROM l24_custody_records WHERE order_id=$1', str(command.subject_id),
        ))
        if current and (current.get('watch_id') != str(command.watch_id)
                        or current.get('quote_id') != str(command.quote_id)
                        or current.get('quote_revision') != command.quote_revision):
            raise Refused('stale')
        self.custody = await retained_receipt(self.tx, command.subject_id, command.watch_id, current, require_origin=True)
        transferred = bool(current and (current.get('dispatched_at') or current.get('receipt_id')
                                        or current.get('held')))
        approval = source.return_approval
        returned = bool(approval and self.custody and not current.get('held') and current['state'] == 'returned'
                        and self.custody['state'] == 'returned'
                        and self.custody['to_actor'] == current['custodian']
                        and self.custody.get('approved_return_operation_id') == str(approval.operation_id)
                        and self.custody.get('approved_return_revision') == approval.revision)
        paid = order['state'] == 'paid_held' and payment is not None
        return source.model_copy(update={
            'paid_principal_minor': principal if paid else 0, 'retained_principal_minor': principal,
            'confirmed_minor': confirmed, 'unresolved_minor': unresolved,
            'business_fee_minor': money['seller_commission_minor'],
            'custody_transferred': transferred or source.custody_transferred or source.controlled_return_received,
            'controlled_return_received': returned and source.controlled_return_received,
            'payment_state': 'released' if released else 'paid_held' if paid else 'unpaid',
        })

    async def reserve(self, plan):
        command = plan.command
        order = await lock_order(self.tx, command.subject_id)
        destination = getattr(self.provider, 'recipient', None)
        if destination is None:
            movement, reader, producer = await self.provider.movement(self.tx, plan)
        else:
            movement, reader, producer = await refund_movement(
                self.tx, order, plan, destination, self.money_policy_reader,
            )
        if (movement.kind != 'refund' or movement.operation_id != command.operation_id
                or movement.order_id != command.subject_id or movement.watch_id != command.watch_id
                or movement.actor_id != command.actor_id or movement.organization_id != command.organization_id
                or movement.quote_id != command.quote_id or movement.quote_revision != command.quote_revision
                or movement.source_id != command.basis_id or movement.source_revision != command.source_revision
                or movement.expected_revision != order['revision'] or movement.amount_minor != command.amount_minor
                or movement.recipient_id != plan.buyer_id):
            raise Refused('denied')
        def check_basis_expiry(now):
            if self.basis_valid_until is None or now >= self.basis_valid_until:
                raise Refused('basis_required')

        await reserve_movement(
            self.tx, movement, reader, producer=producer, before_insert=check_basis_expiry, require_new=True,
            refund_fee=(plan.fee_collection_key, plan.business_fee_receivable_minor),
        )
        custody = self.custody
        await self.tx.execute(
            'INSERT INTO l24_refund_bindings(operation_id,command,custody_operation_id,custody_revision) '
            'VALUES($1,$2::jsonb,$3,$4)',
            command.operation_id, command.model_dump_json(),
            custody['receipt_id'] if custody else None, custody['revision'] if custody else None,
        )
        row = await self.tx.fetchrow('SELECT * FROM l13_money_operations WHERE id=$1', command.operation_id)
        return project(command.model_dump(mode='json'), row)
