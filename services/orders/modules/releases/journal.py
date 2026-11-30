"""Release authority within the sole serialized Orders money transaction."""

import asyncio
from base64 import b64encode
from datetime import datetime, timedelta
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from bt_contracts.orders.journal.v3 import Movement, MovementCallback, ReleaseAmounts
from bt_contracts.orders.payments.signatures import sign
from bt_contracts.orders.releases.v1 import Receipt, SignedCompletion
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module
from service_app.custody_receipts import (
    accepted_receipt_deadline, buyer_handoff_recipient, journal_source_id, matches_retained_policy,
    receipt as custody_receipt,
    retained_policy_revision,
)
from service_app.movement_sources import release_movement
from service_app.orders_kernel import decoded, dispute_held, lock_order, lock_watch
from service_app.service_work import active_hold

from .contracts import Command, Context, Operation
from .policy import conditions
from .service import Denied, UnknownOperation

money_journal = Module(id='L13.journal', root=Path(__file__).resolve().parents[1] / 'journal',
                          routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=())
reserve_movement = money_journal.load('movements.py:reserve')
mark_reconciliation = money_journal.load('movements.py:mark_reconciliation')
recover_release = money_journal.load('movements.py:recover_release')
settle_movement = money_journal.load('movements.py:settle')

SALE_KINDS = {'private': 'private_watch', 'dealer': 'dealer_watch', 'brand': 'brand_watch'}
JOB_KINDS = {'service_job': 'service', 'customization_job': 'customization'}


async def charges_scope(tx, movement, *, actor_id=None):
    # The journal still requires an independent charges-only money policy and
    # exact non-transfer amounts. A no-transfer operation has no payout version.
    order = await lock_order(tx, movement.order_id)
    assigned = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE',
                                 movement.order_id)
    if assigned != (actor_id or movement.actor_id) or (order['watch_id'], order['quote_id'], order['organization_id']) != (
        movement.watch_id, movement.quote_id, movement.organization_id,
    ):
        return False
    custody = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(order['id'])))
    return not ((custody or {}).get('held') or await dispute_held(tx, order['id'])
                or (order['order_kind'] in JOB_KINDS and await active_hold(tx, order['id'])))


def receipt_amounts(amounts):
    return {
        'gross_minor': amounts.gross_minor,
        'fee_minor': amounts.gross_minor - amounts.transfer_minor,
        'net_minor': amounts.transfer_minor,
    }


class Journal:
    def __init__(self, pool, provider, money_policy_reader=None):
        self.pool = pool
        self.provider = provider
        self.money_policy_reader = money_policy_reader

    async def source(self, tx, context, order_id, *, original_transfer=None, operation_id=None, history_only=False):
        order = await lock_order(tx, order_id)
        if self.provider is None:
            raise ConnectionError('release_sources_unavailable')
        recovery = getattr(self.provider,'recovery_view',None) if history_only else None
        recovery = recovery or getattr(self.provider,'recovery',None)
        try:
            if original_transfer is not None and recovery is not None:
                source = await recovery(tx, context, order_id, original_transfer)
            elif operation_id is not None and hasattr(self.provider,'for_release'):
                source = await self.provider.for_release(tx,context,order_id,operation_id)
            else:
                source = await self.provider.current(tx, context, order_id)
        except PermissionError:
            raise Denied() from None
        if source.subject_id != order_id or source.organization_id != context.organization_id:
            raise Denied()
        quote = await tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1', order_id)
        if (not quote or quote['quote_revision'] != source.quote_revision or source.watch_id != order['watch_id']
                or source.organization_id != order['organization_id']
                or source.quote_id != order['quote_id'] or source.total_minor != order['total_minor']
                or source.buyer_id != order['buyer_id'] or source.seller_id != order['seller_id']):
            raise ConnectionError('release_binding_changed')
        order_kind = order['order_kind']
        kind = SALE_KINDS.get(quote['seller_type']) if order_kind == 'sale' else JOB_KINDS.get(order_kind)
        if kind != source.kind:
            raise ConnectionError('release_kind_changed')
        economics = decoded(quote['snapshot'])
        if any(economics.get(key) != value for key, value in (
            ('price_minor', source.principal_minor), ('buyer_fee_minor', source.buyer_fee_minor),
            ('seller_commission_minor', source.business_fee_minor),
            ('shipping_minor', source.shipping_minor), ('tax_minor', source.tax_minor),
        )):
            raise ConnectionError('release_economics_changed')
        payment = await tx.fetchrow('SELECT * FROM l13_journal_groups WHERE order_id=$1', order_id)
        rows = await tx.fetch("SELECT * FROM l13_money_operations WHERE order_id=$1 AND state<>'declined'", order_id)
        refunded = sum(row['amount_minor'] for row in rows if row['kind'] == 'refund' and row['state'] == 'confirmed')
        reserved = sum(row['amount_minor'] for row in rows if row['kind'] == 'refund' and row['state'] == 'pending')
        active = next((row['id'] for row in rows if row['kind'] == 'release'), None)
        actual = await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(order_id))
        receipt = None
        actual = decoded(actual)
        custody_held = actual is not None and actual.get('held') is True
        immutable = await custody_receipt(tx, order_id, source.watch_id, actual, require_origin=True)
        recipient = buyer_handoff_recipient(immutable, actual, source.buyer_id)
        if recipient is not None and not custody_held:
            watch = await lock_watch(tx, order['watch_id'])
            policy = await retained_policy_revision(tx, order_id, economics)
            minimum = 72 if source.kind == 'private_watch' else 168
            deadline = accepted_receipt_deadline(immutable, minimum)
            if (deadline is not None and payment is not None
                    and payment['posted_at'] <= datetime.fromisoformat(immutable['last_receipt_at'])
                    and actual.get('state') == 'received' and actual.get('buyer_received_at')
                    and watch['revision'] == source.watch_revision
                    and immutable.get('buyer_received_at') == immutable['last_receipt_at']
                    and source.policy_revision == policy and matches_retained_policy(immutable, actual, policy)
                    and immutable.get('quote_id') == str(source.quote_id)
                    and immutable.get('quote_revision') == source.quote_revision
                    and actual.get('quote_id') == str(source.quote_id)
                    and actual.get('quote_revision') == source.quote_revision
                    and actual['watch_id'] == str(source.watch_id)
                    and actual['watch_revision'] == source.watch_revision
                    and immutable.get('watch_revision') == source.watch_revision
                    and immutable['buyer_received_at'] == actual['buyer_received_at']):
                receipt = Receipt(order_id=order_id, watch_id=source.watch_id, watch_revision=immutable['watch_revision'],
                                  authorized_recipient=recipient, recipient=recipient, buyer_id=source.buyer_id,
                                  kind='buyer_acknowledgement' if immutable['proof']['source'] == 'buyer_acknowledgement'
                                  else 'approved_handoff', approved=True, received_at=actual['buyer_received_at'],
                                  source_id=journal_source_id(order_id, immutable['receipt_id']),
                                  source_revision=immutable['revision'], dispute_deadline=deadline)
        # Recovery of a reserved transfer checks active reviews separately and can
        # resolve its own review. A new release cannot spend funds under review.
        reconciliation = original_transfer is None and bool(await tx.fetchval(
            'SELECT EXISTS(SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1)', order_id,
        ))
        paid = order.get('state') == 'paid_held' and payment is not None and not reconciliation
        held = (custody_held or await dispute_held(tx, order_id)
                or (order_kind in JOB_KINDS and await active_hold(tx, order_id)))
        return source.model_copy(update={
            'hold_state': 'held' if held else source.hold_state,
            'payment_state': 'paid_held' if paid else 'pending' if reconciliation or order.get('state') in (
                'payment_unknown', 'expired_fenced',
            ) else 'unpaid',
            'payment_operation_id': payment['attempt_id'] if paid else None,
            'payment_revision': order['revision'] + order.get('financial_revision', 0) if paid else None,
            'receipt': receipt, 'refunded_minor': refunded, 'refund_reserved_minor': reserved,
            'held_principal_minor': max(0, source.principal_minor - refunded - reserved) if paid else 0,
            'active_release_operation_id': active,
        })

    async def reservation_guard(self, tx, movement):
        if movement.release_amounts.transfer_minor == 0:
            return await charges_scope(tx, movement)
        context = Context(actor_id=movement.actor_id, organization_id=movement.organization_id)
        try:
            source = await self.source(tx,context,movement.order_id,operation_id=movement.operation_id)
        except Denied:
            return False
        if source.hold_state == 'unknown' or not source.sources_current:
            raise ConnectionError('release_sources_unavailable')
        if (source.responsible_operator_id != context.actor_id or source.hold_state != 'clear'
                or source.active_release_operation_id is not None
                or (source.watch_id, source.quote_id, source.quote_revision)
                != (movement.watch_id, movement.quote_id, movement.quote_revision)
                or not source.recipient_verified
                or (source.recipient_id, source.recipient_revision, source.recipient_owner_id)
                != (movement.destination.id, movement.destination.revision, movement.destination.owner_id)):
            return False
        matches_recipient = getattr(self.provider, 'matches_recipient', None)
        if matches_recipient is not None and not await matches_recipient(tx, movement):
            return False
        if (source.receipt is None or source.receipt.source_id != movement.source_id
                or source.receipt.source_revision != movement.source_revision):
            return False
        return not conditions(
            source, await tx.fetchval('SELECT clock_timestamp()'), allow_confirmed_partial_refund=True,
        )

    async def bind_transfer(self, tx, movement, *, context=None):
        if movement.release_amounts.transfer_minor == 0:
            return
        bind = getattr(self.provider, 'bind_transfer', None)
        if bind is None:
            raise ConnectionError('payout_transfer_binding_unavailable')
        context = context or Context(actor_id=movement.actor_id, organization_id=movement.organization_id)
        try:
            async with asyncio.timeout(2):
                await bind(tx, context, movement)
        except PermissionError:
            raise PublicError('recipient_denied', 'Current recipient access is required.', status=403) from None

    async def settlement_guard(self, tx, movement, *, context=None, decline=False):
        if movement.release_amounts.transfer_minor == 0:
            actor = context.actor_id if context else movement.actor_id
            return not await charges_scope(tx, movement, actor_id=actor)
        row = await tx.fetchrow(
            'SELECT command FROM l24_release_bindings WHERE movement_id=$1', movement.operation_id,
        )
        command = Command.model_validate(decoded(row['command'])) if row else None
        if context is None:
            actor = command if command is not None else movement
            context = Context(actor_id=actor.actor_id, organization_id=actor.organization_id)
        order_id = command.subject_id if command is not None else movement.order_id
        try:
            source = await self.source(tx, context, order_id, original_transfer=movement)
        except (Denied, PermissionError):
            return True
        if source.responsible_operator_id != context.actor_id:
            return True
        if source.hold_state == 'held' and (not decline or not await dispute_held(tx, order_id)):
            return True
        if source.hold_state == 'unknown' or not source.sources_current:
            if decline:
                return True
            raise ConnectionError('release_sources_unavailable')
        if decline:
            return False
        if (not source.recipient_verified
                or (source.recipient_id, source.recipient_revision, source.recipient_owner_id)
                != (movement.destination.id, movement.destination.revision, movement.destination.owner_id)):
            return True
        if command is None and (
            source.watch_id != movement.watch_id or source.quote_id != movement.quote_id
            or source.quote_revision != movement.quote_revision
        ):
            return True
        now = await tx.fetchval('SELECT clock_timestamp()')
        active = command.model_copy(update={'expected_revision': source.revision}) if command else None
        missing = conditions(source, now, active, allow_confirmed_partial_refund=command is None)
        if any(condition != 'release_exists' for condition in missing):
            return True
        # The journal checks the exact receipt binding for direct transfers,
        # including the migration path for an original non-custody source.
        if command is not None and (
            source.receipt is None or source.receipt.source_id != movement.source_id
            or source.receipt.source_revision != movement.source_revision
        ):
            return True
        try:
            await self.bind_transfer(tx, movement, context=context)
        except PublicError as error:
            if error.status != 403:
                raise
            return True
        return False

    async def current(self, context, order_id):
        async with unit_of_work(self.pool) as tx:
            source = await self.source(tx, context, order_id)
            if source.responsible_operator_id != context.actor_id:
                raise Denied()
        await self.acknowledge_job_fence(source)
        return source

    async def acknowledge_job_fence(self,source):
        consume = getattr(self.provider,'consume_committed',None)
        if source.kind in ('service','customization') and consume is not None:
            await consume(self.pool,source.subject_id)

    async def original(self, tx, command):
        return await tx.fetchrow(
            """SELECT * FROM l24_release_bindings
               WHERE operation_id=$1 AND order_id=$2 AND command->>'actor_id'=$3
                 AND (command->>'organization_id') IS NOT DISTINCT FROM $4::text""",
            command.operation_id, command.subject_id, str(command.actor_id),
            str(command.organization_id) if command.organization_id is not None else None,
        )

    async def original_transfer(self, tx, row):
        if row['movement_id'] is None:
            return None
        stored = await tx.fetchval('SELECT request FROM l13_money_operations WHERE id=$1', row['movement_id'])
        if stored is None:
            raise ConnectionError('release_movement_unavailable')
        return Movement.model_validate(decoded(stored))

    async def outcome(self, tx, row, source):
        result = Operation.model_validate(decoded(row['result']))
        if row['movement_id'] is None:
            return result
        movement = await tx.fetchrow('SELECT * FROM l13_money_operations WHERE id=$1', row['movement_id'])
        if movement is None:
            raise ConnectionError('release_movement_unavailable')
        amounts = ReleaseAmounts.model_validate(decoded(movement['request'])['release_amounts'])
        result = result.model_copy(update=receipt_amounts(amounts))
        review = await tx.fetchval('SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', row['order_id'])
        if movement['state'] == 'pending' and source.hold_state == 'held':
            release_review = await tx.fetchval(
                '''SELECT 1 FROM l13_money_reconciliations_active r
                   JOIN l13_release_recovery_checks c ON c.event_id=r.event_id
                   WHERE r.operation_id=$1 LIMIT 1''', movement['id'],
            )
            if not release_review:
                event_id = uuid5(NAMESPACE_URL, 'orders/release-hold/' + str(row['operation_id']))
                await mark_reconciliation(tx, movement, event_id, str(row['operation_id']), release_check=True)
            review = True
        result = result.model_copy(update={'order_investigation': bool(review)})
        if movement['state'] == 'pending' and (review or source.hold_state != 'clear' or not source.sources_current):
            return result.model_copy(update={
                'state': 'pending', 'revision': movement['revision'],
                'pending_reason': 'investigation', 'next_action': 'reconcile_transfer',
            })
        declined = movement['state'] == 'declined'
        confirmed = movement['state'] == 'confirmed'
        completion = None
        if confirmed:
            proof = await tx.fetchrow(
                '''SELECT c.payload,c.signature FROM l13_movement_origins o
                   JOIN l13_release_recovery_confirmations c
                     ON c.event_id=o.confirmation_event_id AND c.operation_id=o.operation_id
                   JOIN l13_journal_postings p ON p.movement_id=o.operation_id
                   WHERE o.operation_id=$1 AND o.operation_revision=$2''',
                row['movement_id'], movement['revision'],
            )
            if proof is None:
                raise ConnectionError('release_completion_unavailable')
            completion = SignedCompletion(
                body_base64=b64encode(proof['payload']).decode('ascii'), signature=proof['signature'],
            )
        return result.model_copy(update={
            'state': 'paid_out' if confirmed else 'denied' if declined else 'pending', 'revision': movement['revision'],
            'signed_completion': completion,
            'pending_reason': None if confirmed else 'transfer_failed' if declined else 'transfer_pending',
            'next_action': 'complete' if confirmed else 'review_conditions' if declined else 'reconcile_transfer',
        })

    async def reserve(self, command, decide):
        context = Context(actor_id=command.actor_id, organization_id=command.organization_id)
        async with unit_of_work(self.pool) as tx:
            order = await lock_order(tx, command.subject_id)
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'release:' + str(command.operation_id))
            prior = await self.original(tx, command)
            movement = await self.original_transfer(tx, prior) if prior else None
            source = await self.source(tx,context,command.subject_id,original_transfer=movement,
                                       operation_id=command.operation_id if prior is None else None,history_only=prior is not None)
            if source.responsible_operator_id != context.actor_id:
                raise Denied()
            if prior:
                if decoded(prior['command']) != command.model_dump(mode='json'):
                    raise Denied()
                result = await self.outcome(tx, prior, source)
                if result.pending_reason != 'transfer_pending' or movement is None:
                    return result
                reader = self.money_policy_reader
            else:
                if await tx.fetchval(
                    'SELECT EXISTS (SELECT 1 FROM l24_release_bindings WHERE operation_id=$1)',
                    command.operation_id,
                ):
                    raise UnknownOperation()
                now = await tx.fetchval('SELECT clock_timestamp()')
                missing = decide(source, now, command)
                result = Operation(**command.model_dump(), state='denied' if missing else 'pending',
                                   revision=source.revision, missing=missing,
                                   pending_reason=None if missing else 'transfer_pending', next_actor='payout_operator',
                                   responsible_operator_id=source.responsible_operator_id,
                                   responsibility_revision=source.responsibility_revision,
                                   next_action='review_conditions' if missing else 'reconcile_transfer',
                                   next_review_at=now + timedelta(hours=24))
                movement_id = None
                if not missing:
                    destination = getattr(self.provider, 'recipient', None)
                    if destination is None:
                        movement, reader, producer = await self.provider.movement(tx, command, source)
                    else:
                        movement, reader, producer = await release_movement(
                            tx, order, command, source, destination, self.money_policy_reader,
                        )
                    if (movement.kind != 'release' or movement.operation_id != command.operation_id
                            or movement.order_id != command.subject_id or movement.watch_id != command.watch_id
                            or movement.actor_id != command.actor_id or movement.organization_id != command.organization_id
                            or movement.quote_id != command.quote_id or movement.quote_revision != command.quote_revision
                            or movement.destination.id != command.recipient_id
                            or movement.destination.owner_id != source.recipient_owner_id
                            or movement.destination.revision != command.recipient_revision
                            or movement.expected_revision != order['revision']):
                        raise Denied()
                    if (source.receipt is None or movement.source_id != source.receipt.source_id
                            or movement.source_revision != source.receipt.source_revision):
                        raise Denied()
                    try:
                        await reserve_movement(
                            tx, movement, reader, producer=producer, require_new=True,
                            bind_release_transfer=self.bind_transfer,
                        )
                    except PublicError as error:
                        if error.code != 'money_operation_unknown':
                            raise
                        raise UnknownOperation() from None
                    movement_id = movement.operation_id
                    result = result.model_copy(update=receipt_amounts(movement.release_amounts))
                inserted = await tx.fetchval(
                    '''INSERT INTO l24_release_bindings(operation_id,order_id,command,result,movement_id)
                       VALUES($1,$2,$3::jsonb,$4::jsonb,$5)
                       ON CONFLICT(operation_id) DO NOTHING RETURNING operation_id''',
                    command.operation_id, command.subject_id, command.model_dump_json(), result.model_dump_json(), movement_id,
                )
                if inserted is None:
                    raise UnknownOperation()
                if movement_id is None:
                    return result
        # The journal reservation and its outbox event are durable before signing.
        await self.acknowledge_job_fence(source)
        await self.dispatch(movement, context, reader=reader)
        await self.acknowledge_job_fence(source)
        return await self.lookup(context, command.operation_id)

    async def dispatch(self, movement, context, *, reader=None):
        async def guard(tx, movement, **options):
            return await self.settlement_guard(tx, movement, context=context, **options)

        try:
            async with asyncio.timeout(2), unit_of_work(self.pool) as tx:
                await lock_order(tx, movement.order_id)
                if await dispute_held(tx, movement.order_id):
                    return
                sequence = await tx.fetchval(
                    """SELECT latest.sequence+1 FROM l13_money_operations m
                       CROSS JOIN LATERAL (
                           SELECT GREATEST(m.sequence, max(p.sequence)) AS sequence
                           FROM l13_release_recovery_pending p WHERE p.operation_id=m.id
                       ) latest
                       WHERE m.id=$1 AND m.state='pending'
                         AND NOT EXISTS (
                             SELECT 1 FROM l13_release_recovery_confirmations c
                             WHERE c.operation_id=m.id AND c.sequence>latest.sequence
                         )
                         AND NOT EXISTS (
                             SELECT 1 FROM l13_release_recovery_declines d
                             WHERE d.operation_id=m.id AND d.sequence>=latest.sequence
                         )""",
                    movement.operation_id,
                )
                if sequence is not None:
                    event_key = 'orders/simulated-release/' + str(movement.operation_id)
                    if sequence > 1:
                        event_key += f'/{sequence}'
                    event_id = uuid5(NAMESPACE_URL, event_key)
                    # The receiver locks the event first. Yield if it already owns this event.
                    if not await tx.fetchval('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))',
                                             'l13-money-event:' + str(event_id)):
                        return
                    callback = MovementCallback(event_id=event_id, request=movement, outcome='confirmed',
                                                sequence=sequence)
                    raw = callback.model_dump_json().encode()
                    await settle_movement(tx, raw, sign(raw), str(movement.operation_id),
                                          reader=reader or self.money_policy_reader, release_guard=guard,
                                          recovery_actor=context.actor_id if context.actor_id != movement.actor_id else None)
        except (TimeoutError, ConnectionError):
            return
        except PublicError as error:
            if error.status != 503:
                raise

    async def resolve(self, context, operation_id, *, recover, dispatch=False):
        async with unit_of_work(self.pool) as tx:
            row = await tx.fetchrow('SELECT * FROM l24_release_bindings WHERE operation_id=$1', operation_id)
            if row is None:
                raise UnknownOperation()
            command = Command.model_validate(decoded(row['command']))
            if command.organization_id != context.organization_id:
                raise Denied()
            if row['movement_id'] is None and command.actor_id != context.actor_id:
                raise Denied()
            order = await lock_order(tx, command.subject_id)
            movement = await self.original_transfer(tx, row)
            source = await self.source(tx,context,command.subject_id,original_transfer=movement,history_only=True)
            if source.responsible_operator_id != context.actor_id:
                raise Denied()
            if recover and movement is not None:
                if source.hold_state == 'clear' or (
                    source.hold_state == 'held' and await dispute_held(tx, movement.order_id)
                ):
                    async def guard(tx, movement, **options):
                        return await self.settlement_guard(tx, movement, context=context, **options)

                    await recover_release(tx, movement, order, actor_id=context.actor_id,
                                          reader=self.money_policy_reader, release_guard=guard,
                                          request_id=str(operation_id),
                                          recovery_actor=context.actor_id if context.actor_id != command.actor_id else None)
            result = await self.outcome(tx, row, source)
            if movement is not None and context.actor_id != command.actor_id:
                result = result.model_copy(update={
                    'responsible_operator_id': source.responsible_operator_id,
                    'responsibility_revision': source.responsibility_revision,
                })
                if recover:
                    result = result.model_copy(update={'recovered_by': context.actor_id})
        await self.acknowledge_job_fence(source)
        if (dispatch and movement is not None and source.hold_state == 'clear'
                and result.pending_reason in {'transfer_pending', 'investigation'}):
            await self.dispatch(movement, context)
            await self.acknowledge_job_fence(source)
            return await self.resolve(context, operation_id, recover=True)
        return result

    async def lookup(self, context, operation_id):
        return await self.resolve(context, operation_id, recover=False)

    async def reconcile(self, context, operation_id):
        return await self.resolve(context, operation_id, recover=True, dispatch=True)
