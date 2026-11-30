"""Custody persistence in the serialized Orders transaction."""

import asyncio
import json
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from bt_runtime.modules import Module
from bt_runtime.app.db import unit_of_work
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue
from service_app.cancellation_decisions import requested as cancellation_requested
from service_app.carried_custody import initial_state
from service_app.customization_return import closed_return, exact_history
from service_app.custody_receipts import journal_source_id, operation, retained_policy_revision
from service_app.orders_kernel import lock_order

from .domain import CustodyError, JobAuthorization, check_facts, due_actions, proof_digest, transition, validate


JOB_AUTHORIZATION_FIELDS = ('job_id', 'job_assignee_id', 'job_source_revision')


financial_readiness = Module(
    id='L13.journal', root=Path(__file__).resolve().parents[1] / 'journal',
    routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=(),
).load('movements.py:financial_readiness')


def with_source(result, order_id):
    if result.get('receipt_id'):
        result['receipt_source_id'] = str(journal_source_id(order_id, result['receipt_id']))
    return result


def decode(value):
    return json.loads(value) if isinstance(value, str) else value


async def confirmed_failed_return_collection(tx, order_id, facts, retained):
    if (facts.collection_confirmed is not True or not isinstance(facts.collection_operation_id, str)
            or type(facts.collection_revision) is not int or not 0 < facts.collection_revision < 2**63):
        return False
    try:
        operation_id = UUID(facts.collection_operation_id)
    except ValueError:
        return False
    commission = retained.get('seller_commission_minor')
    trip = retained.get('return_fee_minor')
    if (type(commission) is not int or type(trip) is not int or min(commission, trip) < 0
            or not 0 < commission + trip <= 18_000_000_000_000):
        return False
    binding = json.dumps({
        'watch_id': facts.watch_id, 'quote_id': facts.quote_id, 'quote_revision': facts.quote_revision,
        'recipient_id': facts.seller_id, 'method': {'payer_id': facts.seller_id},
    })
    economics = json.dumps({'seller_commission_minor': commission, 'return_fee_minor': trip, 'currency': 'USD'})
    return await tx.fetchval(
        """SELECT EXISTS(
               SELECT 1 FROM l13_money_operations m
               JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
               WHERE m.id=$1 AND m.order_id=$2 AND m.kind='failed_authentication'
                 AND m.state='confirmed' AND m.revision=$3 AND m.fee_minor=$4
                 AND m.amount_minor=$5 AND m.request @> $6::jsonb AND m.money @> $7::jsonb
                 AND p.total_minor=m.amount_minor AND p.currency='USD'
           )""",
        operation_id, order_id, facts.collection_revision, commission, commission + trip, binding, economics,
    )


def handoff_binding(command):
    """Bind the authority read to the exact receipt without sharing its private observations."""
    proof = command.get('proof')
    valid_proof = proof if isinstance(proof, dict) else {}
    metadata = {key: value for key in ('watch_id','recipient','received_at','source','return_mode','return_address')
                if isinstance(value := valid_proof.get(key), str) and len(value) <= 1000}
    return {key: command[key] for key in (
        'action', 'operation_id', 'expected_revision', 'source_revision',
        'watch_revision', 'quote_id', 'quote_revision', 'policy_revision',
    )} | {'proof_digest': proof_digest(proof) if isinstance(proof, dict) else None, 'receipt_claim': metadata}


async def current_scope(tx, provider, context, order_id, order, *, handoff=None):
    if provider is None:
        raise CustodyError('unavailable')
    try:
        async with asyncio.timeout(2):
            command_current = getattr(provider, 'for_command', None) if handoff is not None else None
            if command_current is None:
                facts = await provider(tx, context, order_id)
            else:
                facts = await command_current(tx, context, order_id, handoff)
    except PermissionError:
        raise CustodyError('denied') from None
    if (facts is None or facts.order_id != order_id or facts.watch_id != str(order['watch_id'])
            or facts.quote_id != str(order['quote_id'])
            or (order.get('buyer_id') is not None and facts.buyer_id != str(order['buyer_id']))
            or (order.get('seller_id') is not None and facts.seller_id != str(order['seller_id']))):
        raise CustodyError('denied')
    return facts


def canonical_order_id(order_id):
    if not isinstance(order_id, str):
        raise CustodyError('invalid')
    try:
        selected = UUID(order_id)
    except ValueError:
        raise CustodyError('invalid') from None
    # The order lock uses a UUID, while custody rows are keyed by its text form.
    if order_id != str(selected):
        raise CustodyError('invalid')
    return selected


class PostgresCustody:
    def __init__(self, pool, provider, *, current_buyer=False):
        self.pool = pool
        self.provider = provider
        self.current_buyer = current_buyer

    async def current(self, tx, context, order_id, *, command=None, replay=False, operation_lookup=False):
        selected = canonical_order_id(order_id)
        if self.provider is None:
            raise CustodyError('unavailable')
        try:
            order = await lock_order(tx, selected)
            # Only repair handback lookups need historical action authority.
            # Sales use ordinary current scope for both ways of recovering an old receipt.
            use_handoff = command is not None
            if use_handoff and replay:
                kind = order['order_kind']
                repair_handback = kind == 'service_job' and command['action'] in {'buyer_receipt', 'return_receipt'}
                use_handoff = kind != 'sale' and (not operation_lookup or repair_handback)
            bound_handoff = handoff_binding(command) if use_handoff else None
            if replay and bound_handoff is not None:
                bound_handoff['handoff_replay'] = True
            facts = await current_scope(tx, self.provider, context, order_id, order, handoff=bound_handoff)
        except PublicError as error:
            if error.code != 'order_unknown' and error.status != 403:
                raise
            raise CustodyError('not_found') from None
        except CustodyError as error:
            if error.code != 'denied':
                raise
            raise CustodyError('not_found') from None
        quote = await tx.fetchrow('SELECT * FROM l13_order_quotes WHERE order_id=$1', selected)
        if not quote or quote['quote_revision'] != facts.quote_revision:
            raise CustodyError('stale')
        order_kind = order['order_kind']
        route = {
            'sale': quote['seller_type'],
            'service_job': 'job',
            'customization_job': 'job',
        }.get(order_kind)
        if route is None or facts.route != route:
            raise CustodyError('stale')
        if route == 'job' and 'job_intake' in facts.permitted_actions and (
            order['organization_id'] is None or facts.job_organization_id != str(order['organization_id'])
        ):
            raise CustodyError('stale')
        payment = await tx.fetchrow('SELECT * FROM l13_journal_groups WHERE order_id=$1', selected)
        money = decode(quote['snapshot'])
        readiness = await financial_readiness(tx, selected)
        payment_posted = payment is not None and order['state'] == 'paid_held'
        refunded_return_allowed = False
        if payment_posted and readiness['movement_status'] in {'refund_pending', 'refunded'}:
            refunded_return_allowed = facts.route == 'private' and facts.inspection_current and facts.inspection == 'failed'
            if not refunded_return_allowed and readiness['movement_status'] == 'refunded' and facts.approved_return:
                refunded_principal = await tx.fetchval(
                    """SELECT COALESCE(sum(amount_minor),0) FROM l13_money_operations
                       WHERE order_id=$1 AND kind='refund' AND state='confirmed'""",
                    selected,
                )
                refunded_return_allowed = 0 < refunded_principal < money['price_minor']
        return replace(facts, refunded_return_allowed=refunded_return_allowed, paid_held=readiness['state'] == 'paid_held' and payment is not None,
                       incident_allowed_during_money_hold=(
                           payment_posted and readiness['movement_status'] in {'release_pending', 'reconciliation'}
                       ),
                       paid_held_at=payment['posted_at'].isoformat() if payment else None,
                       currency=order['currency'], principal_minor=money['price_minor'],
                       seller_commission_minor=money['seller_commission_minor'],
                       return_trip_minor=money.get('return_fee_minor') or 0)

    @staticmethod
    async def scoped_operation(tx, context, order_id, operation_id):
        row = await tx.fetchrow('''SELECT request,result FROM l24_custody_operations
            WHERE operation_id=$1 AND order_id=$2 AND request::jsonb->>'actor_id'=$3
              AND (request::jsonb->>'organization_id') IS NOT DISTINCT FROM $4::text''',
            operation_id,order_id,context.actor_id,context.organization_id)
        if row is None:
            return None
        original = decode(row['request'])
        if ((original.get('operation_id'),original.get('subject_id'),original.get('actor_id'),original.get('organization_id'))
                != (operation_id,order_id,context.actor_id,context.organization_id)):
            raise CustodyError('not_found')
        return original,decode(row['result'])

    async def recover_original(self, tx, context, order_id, original, result, *, operation_lookup=False):
        if original['action']=='return_receipt' and result.get('state')=='returned':
            try:
                historical = await closed_return(tx,UUID(order_id),original['operation_id'],context.actor_id)
            except PermissionError:
                raise CustodyError('not_found') from None
            if historical is not None:
                if (not self.current_buyer or context.organization_id is not None
                        or not exact_history(*historical,original,result,context.actor_id)):
                    raise CustodyError('not_found')
                return
        # Check today's scope for the stored action, never a substituted command.
        facts = await self.current(tx,context,order_id,command=original,replay=True,operation_lookup=operation_lookup)
        if original['action'] not in facts.permitted_actions:
            raise CustodyError('not_found')

    async def execute(self, context, command, *, technical_recipient=False):
        validate(command, context)
        encoded = json.dumps(command, sort_keys=True, separators=(',', ':'), ensure_ascii=False)
        if len(encoded.encode()) > 16384:
            raise CustodyError('invalid')
        order_id = command['subject_id']
        canonical_order_id(order_id)
        async with unit_of_work(self.pool) as tx:
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                             'custody:' + command['operation_id'])
            prior = await self.scoped_operation(tx,context,order_id,command['operation_id'])
            if prior:
                original,result = prior
                await self.recover_original(tx,context,order_id,original,result)
                if original != command:
                    raise CustodyError('conflict')
                return with_source(result,order_id)
            # The key is globally unique. Check occupancy without reading another scope's payload.
            if await tx.fetchval('SELECT 1 FROM l24_custody_operations WHERE operation_id=$1',
                                 command['operation_id']):
                raise CustodyError('not_found')
            facts = await self.current(tx, context, order_id, command=command)
            if command['action'] in {'prepare','dispatch','ready','job_intake'} and await cancellation_requested(tx, UUID(order_id)):
                raise CustodyError('held')
            check_facts(command, facts)
            if command['action'] == 'job_intake':
                # Authorization is immutable and is written under the same order lock.
                job = await tx.fetchrow(
                    """SELECT id,assignee_id,source_revision FROM l21_brand_jobs
                       WHERE order_id=$1 AND watch_id=$2 AND quote_id=$3 AND quote_revision=$4
                         AND binding->>'organization_id'=$5""",
                    UUID(facts.order_id), UUID(facts.watch_id), UUID(facts.quote_id),
                    facts.quote_revision, context.organization_id,
                )
                if job is None or job['assignee_id'] != context.actor_id:
                    raise CustodyError('denied')
                facts = replace(facts, job_authorization=JobAuthorization(
                    str(job['id']), job['assignee_id'], job['source_revision'],
                ))
                if not technical_recipient and facts.carried_custody is not None:
                    raise CustodyError('denied')
            if command['action'] in {'expert_receipt', 'job_intake', 'buyer_receipt', 'return_receipt'}:
                order_id = UUID(facts.order_id)
                retained = decode(await tx.fetchval(
                    'SELECT snapshot FROM l13_order_quotes WHERE order_id=$1', order_id,
                ))
                if retained is None:
                    raise CustodyError('unavailable')
                policy_revision = await retained_policy_revision(tx, order_id, retained)
                if type(policy_revision) is not int or policy_revision < 1:
                    raise CustodyError('unavailable')
                if command['policy_revision'] != policy_revision:
                    raise CustodyError('stale')
                if command['action'] == 'return_receipt' and facts.route == 'private' and facts.inspection == 'failed':
                    facts = replace(facts, collection_confirmed=await confirmed_failed_return_collection(
                        tx, order_id, facts, retained,
                    ))
            if command['action'] == 'buyer_receipt' and facts.accepted_window_hours is None:
                raise CustodyError('unavailable')
            previous = await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1 FOR UPDATE',
                                         facts.order_id)
            previous = decode(previous) or initial_state(facts)
            if previous and previous['custodian'] != facts.custodian:
                raise CustodyError('stale')
            now = await tx.fetchval('SELECT clock_timestamp()')
            intake = None
            if previous and facts.route == 'job' and command['action'] == 'buyer_receipt':
                intake = await operation(tx, facts.order_id, previous.get('job_intake_receipt_id'), require_origin=True)
            result = transition(command, facts, previous, now, job_intake=intake)
            for field in JOB_AUTHORIZATION_FIELDS:
                result.pop(field, None)
            result.update({key: command[key] for key in (
                'schema_version', 'operation_id', 'subject_id', 'watch_id', 'actor_id', 'organization_id',
                'expected_revision', 'source_revision', 'quote_id', 'quote_revision', 'policy_revision', 'watch_revision',
            )})
            with_source(result, facts.order_id)
            if command['action'] == 'job_intake' and result['state'] == 'job_received':
                authorization = facts.job_authorization
                result.update(job_id=authorization.job_id, job_assignee_id=authorization.assignee_id,
                              job_source_revision=authorization.source_revision)
            serialized_result = json.dumps(result, ensure_ascii=False)
            await tx.execute('INSERT INTO l24_custody_records(order_id,body) VALUES($1,$2) '
                             'ON CONFLICT(order_id) DO UPDATE SET body=excluded.body',
                             facts.order_id, serialized_result)
            await tx.execute('INSERT INTO l24_custody_operations(operation_id,order_id,revision,request,result) '
                             'VALUES($1,$2,$3,$4,$5)', command['operation_id'], facts.order_id,
                             result['revision'], encoded, serialized_result)
            await tx.execute('INSERT INTO l24_custody_origins(operation_id) VALUES($1)', command['operation_id'])
            event = {'schema_version': 'custody.changed.v1', 'operation_id': command['operation_id'],
                     'subject_id': facts.order_id, 'revision': result['revision']}
            await tx.execute('INSERT INTO l24_custody_outbox(operation_id,event) VALUES($1,$2)',
                             command['operation_id'], json.dumps(event))
            request_id = command['operation_id']
            if len(request_id) > 64:
                request_id = sha256(request_id.encode()).hexdigest()
            await enqueue(tx, EventEnvelope(type='orders.custody-changed.v1', source='orders',
                          subject=facts.order_id, request_id=request_id, data=event),
                          ['communications-order-timeline'])
            if (command['action'] == 'return_receipt' and result['state'] == 'returned'
                    and facts.route == 'private' and facts.inspection == 'failed' and facts.inspection_current
                    and facts.collection_confirmed and facts.return_instruction and facts.inspection_revision
                    and result.get('expert_receipt_id') and result.get('receipt_id') == command['operation_id']
                    and result.get('to_actor') == facts.seller_id):
                await enqueue(tx, EventEnvelope(type='orders.failed-watch-returned.v1', source='orders',
                    subject=facts.order_id, request_id=request_id, data={
                        'subject_id': facts.order_id, 'watch_id': facts.watch_id, 'seller_id': facts.seller_id,
                        'inspection_revision': facts.inspection_revision, 'expert_receipt_id': result['expert_receipt_id'],
                        'return_receipt_id': result['receipt_id'], 'collection_operation_id': facts.collection_operation_id,
                        'confirmed_collection': True, 'actual_return': True,
                    }), ['trust-private-return'])
            return result

    async def lookup(self, context, order_id, operation_id):
        canonical_order_id(order_id)
        async with unit_of_work(self.pool) as tx:
            prior = await self.scoped_operation(tx,context,order_id,operation_id)
            if prior is None:
                raise CustodyError('not_found')
            original,result = prior
            await self.recover_original(tx,context,order_id,original,result,operation_lookup=True)
            return with_source(result,order_id)

    async def read(self, context, order_id):
        async with unit_of_work(self.pool) as tx:
            facts = await self.current(tx, context, order_id)
            body = await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', order_id)
            snapshot = decode(body) or initial_state(facts)
            if snapshot is None:
                return None
            result = with_source(snapshot, order_id)
            binding = {key: getattr(facts, key) for key in (
                'watch_id', 'watch_revision', 'source_revision', 'quote_id', 'quote_revision', 'policy_revision',
            )}
            if result['custodian'] != facts.custodian or any(
                result.get(key) != value for key, value in binding.items() if key != 'source_revision'
            ):
                raise CustodyError('stale')
            for field in JOB_AUTHORIZATION_FIELDS:
                result.pop(field, None)
            result['due_actions'] = due_actions(result, facts, await tx.fetchval('SELECT clock_timestamp()'))
            result['current'] = binding
            result['current'].update(actor_id=context.actor_id, organization_id=context.organization_id)
            return result

    async def history(self, context, order_id, offset=0, limit=25):
        if type(offset) is not int or type(limit) is not int or not 0 <= offset <= 1000000 or not 1 <= limit <= 100:
            raise CustodyError('invalid')
        async with unit_of_work(self.pool) as tx:
            await self.current(tx, context, order_id)
            total = await tx.fetchval('SELECT count(*) FROM l24_custody_operations WHERE order_id=$1', order_id)
            rows = await tx.fetch('SELECT result FROM l24_custody_operations WHERE order_id=$1 '
                                  'ORDER BY revision DESC LIMIT $2 OFFSET $3', order_id, limit, offset)
            keys = ('operation_id', 'revision', 'state', 'held', 'buyer_received_at', 'dispute_deadline')
            return {'subject_id': order_id, 'items': [{key: decode(row['result'])[key] for key in keys} for row in rows],
                    'total': total, 'offset': offset, 'limit': limit}
