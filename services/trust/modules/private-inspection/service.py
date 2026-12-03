"""Independent private-watch inspection on the Trust database; Orders stays the money and custody authority."""
import asyncio
import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4, uuid5

from asyncpg import UniqueViolationError
from bt_contracts.trust.private_inspection import v1 as contract
from bt_runtime.app.db import unit_of_work

from .evidence import accepted_bytes

Submit, Source, Collection = contract.Submit, contract.Source, contract.Collection
NAMESPACE = UUID('b3df46d4-f623-4bd6-8d2b-d27465ac17da')
PERMISSION = 'private-inspection.perform'
# Trust's own checklist and proof versions; Orders never supplies them.
CHECKLIST_REVISION = 1
PROOF_REVISION = 1
MAX_EVIDENCE = 12
DEADLINE = 1.2


class Refusal(Exception):
    def __init__(self, code, status):
        self.code, self.status = code, status
        super().__init__(code)


@dataclass(frozen=True)
class Caller:
    """The signed-in actor as Identity answered for this request; never a body field."""
    actor_id: UUID
    permissions: frozenset
    bearer: str
    request_id: str


def utc_now():
    return datetime.now(timezone.utc)


class Inspection:
    def __init__(self, pool, provider, clock=utc_now):
        self.pool, self.provider, self.clock = pool, provider, clock

    async def bounded(self, awaitable):
        try:
            async with asyncio.timeout(DEADLINE):
                return await awaitable
        except Refusal:
            raise
        except (TimeoutError, ValueError, TypeError, KeyError, OSError):
            raise Refusal('unavailable', 503) from None

    async def evidence_refs(self, tx, subject, actor):
        rows = await tx.fetch('SELECT reference FROM l18_inspection_evidence WHERE subject_id=$1 AND actor_id=$2'
                              ' ORDER BY created_at, reference LIMIT $3', subject, actor, MAX_EVIDENCE)
        return tuple(row['reference'] for row in rows)

    async def source(self, caller, subject):
        if PERMISSION not in caller.permissions:
            raise Refusal('denied', 403)
        raw = await self.bounded(self.provider.source(caller, subject))
        try:
            orders = contract.OrdersSource.model_validate(raw)
            contract.utc(orders.received_at)
            if not contract.fresh(orders.checked_at, orders.valid_until, self.clock()):
                raise ValueError('expired')
        except ValueError:
            raise Refusal('unavailable', 503) from None
        if orders.subject_id != subject:
            raise Refusal('unavailable', 503)
        if orders.expert_id != caller.actor_id:
            raise Refusal('denied', 403)
        async with self.pool.acquire() as tx:
            refs = await self.evidence_refs(tx, subject, caller.actor_id)
        try:
            return Source.model_validate({
                **orders.model_dump(), 'actor_id': caller.actor_id, 'organization_id': None,
                'expert_independent': orders.expert_id not in (orders.seller_id, orders.buyer_id),
                'authorized': True, 'proof_revision': PROOF_REVISION,
                'checklist_revision': CHECKLIST_REVISION, 'evidence_refs': refs})
        except ValueError:
            raise Refusal('unavailable', 503) from None

    @staticmethod
    def eligible(source):
        if source.seller_kind != 'private':
            raise Refusal('business_assurance_route', 409)
        if (not source.expert_independent or source.actor_id != source.expert_id
                or source.expert_id in (source.seller_id, source.buyer_id)):
            raise Refusal('independence_required', 403)
        if (source.payment_state != 'paid_held' or not source.commitment_current
                or not source.custody_current or source.incident_open
                or source.custody_to_actor != source.expert_id
                or source.authorized_recipient != source.expert_id
                or source.custody_watch_revision != source.watch_revision):
            raise Refusal('prerequisites_required', 409)
        if contract.utc(source.received_at) > contract.utc(source.checked_at):
            raise Refusal('prerequisites_required', 409)
        commission = (source.price_minor * 5 + 50) // 100
        buyer_fee = (source.price_minor * 3 + 50) // 100
        # Decision 306 = 1: the 5% commission only, the return trip is 0.
        if (commission != source.seller_commission_minor or buyer_fee != source.buyer_fee_minor
                or source.return_trip_minor != 0 or not source.return_line_accepted):
            raise Refusal('retained_economics_required', 409)

    @staticmethod
    async def saved(tx, subject, lock=False):
        row = await tx.fetchrow('SELECT body FROM l18_inspection_results WHERE subject_id=$1'
                                + (' FOR UPDATE' if lock else ''), subject)
        return json.loads(row['body']) if row else None

    @staticmethod
    def matches(body, source):
        return all(body[key] == str(getattr(source, key)) if isinstance(getattr(source, key), UUID)
                   else body[key] == getattr(source, key)
                   for key in contract.Binding.model_fields) and body['custody_receipt_id'] == str(source.custody_receipt_id)

    @staticmethod
    def same_source(body, source):
        # Freshness stamps and later evidence uploads do not change what was inspected.
        historic = dict(body['source'])
        actual = source.model_dump(mode='json')
        for key in ('checked_at', 'valid_until', 'evidence_refs'):
            historic.pop(key, None)
            actual.pop(key, None)
        return historic == actual

    async def submit(self, caller, raw):
        if len(json.dumps(raw, ensure_ascii=False).encode()) > 16384:
            raise Refusal('request_limit', 413)
        try:
            command = Submit.model_validate(raw)
        except ValueError:
            raise Refusal('invalid_request', 422) from None
        if command.actor_id != caller.actor_id or command.organization_id is not None:
            raise Refusal('denied', 403)
        digest = hashlib.sha256(command.model_dump_json().encode()).hexdigest()
        source = await self.source(caller, command.subject_id)
        self.eligible(source)
        try:
            return await self.record(caller, command, source, digest)
        except UniqueViolationError:
            # The same operation reference reached another assignment at the same moment.
            raise Refusal('operation_conflict', 409) from None

    async def record(self, caller, command, source, digest):
        """Write one result, its history, the acknowledgement and the outbox rows together."""
        body = command.model_dump(mode='json')
        async with unit_of_work(self.pool, lock_key='l18-inspection:' + str(command.subject_id)) as tx:
            prior = await tx.fetchrow('SELECT actor_id,digest,body FROM l18_inspection_operations WHERE operation_id=$1',
                                      command.operation_id)
            if prior:
                if (prior['actor_id'], prior['digest']) != (caller.actor_id, digest):
                    raise Refusal('operation_conflict', 409)
                return json.loads(prior['body'])
            if not self.matches(body, source) or command.checklist_revision != source.checklist_revision:
                raise Refusal('stale_revision', 409)
            if (len(set(command.evidence_refs)) != len(command.evidence_refs)
                    or not set(command.evidence_refs).issubset(source.evidence_refs)):
                raise Refusal('evidence_denied', 403)
            checks = {item.item: item.verdict for item in command.checklist}
            verdicts = set(checks.values())
            derived = 'failed' if 'failed' in verdicts else 'inconclusive' if 'inconclusive' in verdicts else 'passed'
            if len(checks) != 4 or command.result != derived or not command.reason.strip():
                raise Refusal('checklist_required', 422)
            previous = await self.saved(tx, command.subject_id, lock=True)
            revision = previous['revision'] if previous else 0
            if command.expected_revision != revision:
                raise Refusal('stale_revision', 409)
            if previous and previous['state'] == 'failed':
                raise Refusal('operational_decision_required', 409)
            now = contract.utc(self.clock())
            if not contract.fresh(source.checked_at, source.valid_until, now):
                raise Refusal('unavailable', 503)
            body.update(state=command.result, revision=revision + 1, result_revision=revision + 1,
                        recorded_at=now.isoformat(), pending_reason=None, next_actor=None, next_review_at=None)
            body['source'] = source.model_dump(mode='json')
            encoded = json.dumps(body)
            await tx.execute(
                'INSERT INTO l18_inspection_results(subject_id,watch_id,watch_revision,state,revision,body,recorded_at)'
                ' VALUES($1,$2,$3,$4,$5,$6::jsonb,$7) ON CONFLICT(subject_id) DO UPDATE SET watch_id=excluded.watch_id,'
                ' watch_revision=excluded.watch_revision,state=excluded.state,revision=excluded.revision,'
                ' body=excluded.body,recorded_at=excluded.recorded_at',
                command.subject_id, command.watch_id, command.watch_revision, command.result, revision + 1, encoded, now)
            await tx.execute('INSERT INTO l18_inspection_history(subject_id,revision,body) VALUES($1,$2,$3::jsonb)',
                             command.subject_id, revision + 1, encoded)
            receipt = self.receipt(body)
            await tx.execute('INSERT INTO l18_inspection_operations(operation_id,actor_id,subject_id,digest,body)'
                             ' VALUES($1,$2,$3,$4,$5::jsonb)',
                             command.operation_id, caller.actor_id, command.subject_id, digest, json.dumps(receipt))
            kinds = ['trust.private-inspection-current.v1']
            if command.result == 'failed':
                kinds += ['trust.seller-charge-required.v1', 'trust.buyer-watch-price-refund-ready.v1']
            fact = {key: receipt[key] for key in ('schema_version', 'operation_id', 'subject_id', 'watch_id',
                                                'state', 'revision')}
            for kind in kinds:
                await tx.execute('INSERT INTO l18_inspection_outbox(event_id,kind,body) VALUES($1,$2,$3::jsonb)'
                                 ' ON CONFLICT(event_id) DO NOTHING',
                                 uuid5(NAMESPACE, str(command.operation_id) + kind), kind, json.dumps(fact))
            return receipt

    @staticmethod
    def receipt(body):
        keys = ('schema_version', 'operation_id', 'subject_id', 'watch_id', 'actor_id', 'organization_id',
                'expected_revision', 'state', 'revision', 'result_revision', 'pending_reason', 'next_actor',
                'next_review_at', 'recorded_at')
        receipt = {key: body[key] for key in keys}
        receipt.update({key: body[key] for key in contract.Binding.model_fields})
        receipt.update({key: body[key] for key in ('custody_receipt_id', 'checklist_revision')})
        receipt.update({key: body['source'][key] for key in ('payment_operation_id', 'payment_revision', 'proof_revision')})
        return contract.Receipt.model_validate(receipt).model_dump(mode='json')

    async def workspace(self, caller, subject):
        source = await self.source(caller, subject)
        self.eligible(source)
        async with self.pool.acquire() as tx:
            body = await self.saved(tx, subject)
        return {**{key: source.model_dump(mode='json')[key] for key in contract.Binding.model_fields},
                'schema_version': 'private-inspection.v1',
                'expected_revision': body['revision'] if body else 0,
                'current_state': body['state'] if body and self.same_source(body, source) else None,
                'custody_receipt_id': str(source.custody_receipt_id),
                'checklist_revision': source.checklist_revision,
                'evidence_refs': [str(ref) for ref in source.evidence_refs]}

    async def lookup(self, caller, subject, operation):
        await self.source(caller, subject)
        async with self.pool.acquire() as tx:
            row = await tx.fetchrow('SELECT body FROM l18_inspection_operations WHERE operation_id=$1 AND actor_id=$2'
                                    ' AND subject_id=$3', operation, caller.actor_id, subject)
        if not row:
            raise Refusal('not_found', 404)
        return json.loads(row['body'])

    async def current(self, caller, subject):
        source = await self.source(caller, subject)
        self.eligible(source)
        async with self.pool.acquire() as tx:
            body = await self.saved(tx, subject)
        if not body:
            raise Refusal('not_found', 404)
        if not self.same_source(body, source):
            raise Refusal('stale_revision', 409)
        failed = body['state'] == 'failed'
        charge_id = str(uuid5(NAMESPACE, str(subject) + ':failure-charge'))
        facts = {**self.receipt(body), 'inspection_prerequisite_passed': body['state'] == 'passed',
                 'buyer_handover_blocked': body['state'] != 'passed',
                 'seller_payout_blocked': body['state'] != 'passed',
                 'seller_charge_required': failed, 'buyer_watch_price_refund_ready': failed,
                 'refundable_watch_price_minor': source.price_minor if failed else 0,
                 'refundable_fee_minor': 0, 'currency': 'USD',
                 'charge_operation_id': charge_id if failed else None,
                 # Decision 306 = 1: the 5% commission only; the return trip is 0.
                 'charge_amount_minor': source.seller_commission_minor if failed else 0,
                 'private_publication_restricted': failed, 'return_blocked': True,
                 'next_actor': 'support' if body['state'] != 'passed' else None,
                 'next_review_at': (contract.utc(datetime.fromisoformat(body['recorded_at']))
                                    + timedelta(hours=24)).isoformat() if body['state'] != 'passed' else None}
        return contract.CurrentResult.model_validate(facts).model_dump(mode='json')

    async def return_readiness(self, caller, subject):
        facts = await self.current(caller, subject)
        if not facts['seller_charge_required']:
            raise Refusal('failed_result_required', 409)
        source = await self.source(caller, subject)
        try:
            if source.saved_simulated_method_id is None:
                raise ValueError('no saved seller method')
            raw = await self.bounded(self.provider.collection(caller, facts['charge_operation_id']))
            collection = Collection.model_validate(raw)
            if not contract.fresh(collection.checked_at, collection.valid_until, self.clock()):
                raise ValueError('expired')
        except (Refusal, ValueError):
            current = await self.current(caller, subject)
            if current['revision'] != facts['revision']:
                raise Refusal('stale_revision', 409) from None
            # The return waits for support while the collection is unknown (decision 306 = 1).
            return {**current, 'pending_reason': 'collection_unavailable'}
        if (str(collection.operation_id) != facts['charge_operation_id']
                or collection.subject_id != source.subject_id or collection.seller_id != source.seller_id
                or collection.method_id != source.saved_simulated_method_id
                or collection.amount_minor != facts['charge_amount_minor']
                or collection.watch_id != source.watch_id or collection.watch_revision != source.watch_revision
                or collection.source_revision != source.source_revision
                or collection.result_revision != facts['revision']
                or collection.assignment_revision != source.assignment_revision
                or collection.custody_receipt_id != source.custody_receipt_id):
            raise Refusal('collection_binding_mismatch', 409)
        current = await self.current(caller, subject)
        if not contract.fresh(collection.checked_at, collection.valid_until, self.clock()):
            return {**current, 'pending_reason': 'collection_unavailable'}
        if current['revision'] != facts['revision']:
            raise Refusal('stale_revision', 409)
        ready = collection.state == 'confirmed' and collection.custody_instruction_id is not None
        return {**current, 'return_blocked': not ready, 'private_publication_restricted': not ready,
                'pending_reason': None if ready else 'collection_or_custody_pending'}

    async def assigned(self, caller, offset):
        if PERMISSION not in caller.permissions:
            raise Refusal('denied', 403)
        raw = await self.bounded(self.provider.assigned(caller, offset))
        try:
            page = contract.OrdersAssignments.model_validate(raw)
        except ValueError:
            raise Refusal('unavailable', 503) from None
        subjects = [item.subject_id for item in page.items]
        async with self.pool.acquire() as tx:
            results = {row['subject_id']: row for row in await tx.fetch(
                'SELECT subject_id,state,revision FROM l18_inspection_results WHERE subject_id=ANY($1::uuid[])', subjects)}
            counts = {row['subject_id']: row['count'] for row in await tx.fetch(
                'SELECT subject_id,count(*)::int AS count FROM l18_inspection_evidence WHERE subject_id=ANY($1::uuid[])'
                ' AND actor_id=$2 GROUP BY subject_id', subjects, caller.actor_id)}
        current = await self.still_current(caller, subjects, results)
        items = [{**item.model_dump(mode='json'),
                  'state': results[item.subject_id]['state'] if item.subject_id in current else None,
                  'revision': results[item.subject_id]['revision'] if item.subject_id in results else 0,
                  'evidence_count': min(counts.get(item.subject_id, 0), MAX_EVIDENCE)} for item in page.items]
        return contract.Assigned.model_validate({'schema_version': 'private-inspection.v1', 'items': items,
                                                 'next_offset': page.next_offset}).model_dump(mode='json')

    async def still_current(self, caller, subjects, results):
        """The assignments whose recorded result still describes the watch as Orders reports it now.

        The workspace shows a result only while it matches the current source, so the list must say the same:
        a card reading Passed above a form that says the earlier result no longer matches contradicts itself.
        A source Orders cannot give right now (custody moved on, a refusal, a timeout) leaves the stored result
        as it is, since nothing says it changed."""
        async with self.pool.acquire() as tx:
            bodies = {subject: await self.saved(tx, subject) for subject in subjects if subject in results}

        async def check(subject):
            try:
                return subject, self.same_source(bodies[subject], await self.source(caller, subject))
            except (Refusal, KeyError, TypeError):
                return subject, True
        return {subject for subject, same in await asyncio.gather(*(check(subject) for subject in bodies)) if same}

    async def assignment_result(self, subject):
        """For Orders (service-signed): the result bound to one assignment, its custody receipt and a short validity."""
        async with self.pool.acquire() as tx:
            row = await tx.fetchrow('SELECT state, revision, body, recorded_at FROM l18_inspection_results'
                                    ' WHERE subject_id=$1', subject)
        if not row:
            raise Refusal('not_found', 404)
        source = json.loads(row['body'])['source']
        now = contract.utc(self.clock())
        return {'schema_version': 'private-inspection-result.v1', 'subject_id': str(subject),
                'order_id': source['order_id'], 'watch_id': source['watch_id'],
                'watch_revision': source['watch_revision'], 'assignment_revision': source['assignment_revision'],
                'expert_id': source['expert_id'], 'custody_receipt_id': source['custody_receipt_id'],
                'result': row['state'], 'revision': row['revision'], 'recorded_at': row['recorded_at'].isoformat(),
                'valid_until': (now + timedelta(minutes=2)).isoformat()}

    async def public(self, watch):
        """Only a latest passed result is public; any other latest result reads as no result."""
        async with self.pool.acquire() as tx:
            row = await tx.fetchrow('SELECT watch_revision,state,revision,recorded_at FROM l18_inspection_results'
                                    ' WHERE watch_id=$1 ORDER BY recorded_at DESC LIMIT 1', watch)
        if row and row['state'] != 'passed':
            row = None
        return contract.PublicResult.model_validate({
            'schema_version': 'private-inspection.v1', 'watch_id': watch,
            'watch_revision': row['watch_revision'] if row else None, 'inspection': row['state'] if row else None,
            'revision': row['revision'] if row else 0, 'recorded_at': row['recorded_at'] if row else None,
        }).model_dump(mode='json')

    async def stage(self, caller, subject, key, media, checksum, raw):
        """Store one expert file for this assignment; the same key and bytes return the same reference."""
        source = await self.source(caller, subject)
        self.eligible(source)
        content = accepted_bytes(raw, media, checksum)
        if content is None:
            raise Refusal('evidence_invalid', 422)
        stored = hashlib.sha256(content).hexdigest()
        async with unit_of_work(self.pool, lock_key='l18-inspection-evidence:' + str(caller.actor_id)) as tx:
            prior = await tx.fetchrow('SELECT * FROM l18_inspection_evidence WHERE actor_id=$1 AND idempotency_key=$2',
                                      caller.actor_id, key)
            if prior:
                if prior['subject_id'] != subject or prior['sha256'] != stored or prior['media_type'] != media:
                    raise Refusal('operation_conflict', 409)
                return self.evidence(prior)
            count = await tx.fetchval('SELECT count(*) FROM l18_inspection_evidence WHERE subject_id=$1 AND actor_id=$2',
                                      subject, caller.actor_id)
            if count >= MAX_EVIDENCE:
                raise Refusal('evidence_limit', 409)
            row = await tx.fetchrow('INSERT INTO l18_inspection_evidence(reference,subject_id,actor_id,idempotency_key,'
                                    'sha256,size,media_type,content) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
                                    uuid4(), subject, caller.actor_id, key, stored, len(content), media, content)
            return self.evidence(row)

    @staticmethod
    def evidence(row):
        return contract.Evidence.model_validate({'reference': row['reference'], 'sha256': row['sha256'],
                                                 'size': row['size'], 'media_type': row['media_type']}).model_dump(mode='json')

    async def download(self, caller, subject, reference):
        source = await self.source(caller, subject)
        if reference not in source.evidence_refs:
            raise Refusal('denied', 403)
        async with self.pool.acquire() as tx:
            row = await tx.fetchrow('SELECT * FROM l18_inspection_evidence WHERE reference=$1 AND subject_id=$2'
                                    ' AND actor_id=$3', reference, subject, caller.actor_id)
        if not row or hashlib.sha256(row['content']).hexdigest() != row['sha256'] or len(row['content']) != row['size']:
            raise Refusal('unavailable', 503)
        # Recheck current authority after the file read, before releasing bytes.
        await self.source(caller, subject)
        return row['content'], row['media_type']
