"""Dispute cases on the Trust database; Orders stays the money and hold authority.

One case per order. Buyer, seller or a business responder opens it inside the window, the seller side responds,
and an independent reviewer who claimed the case decides a refund of the watch price or a release.
Every money step is a binding that Orders applies idempotently and answers confirmed, pending or denied.
"""
import asyncio
import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from bt_contracts.trust.disputes import v1 as contract
from bt_runtime.app.db import unit_of_work

REVIEW = 'disputes.review'
RECORDS = frozenset({'business.records.read', 'orders.read'})
DEADLINE = 1.2
MAX_STAGED = 15
TOTAL_BYTES = 15_000_000
OPEN_STATES = ('open', 'responded')
PENDING = {'open': 'hold_pending', 'respond': 'responded', 'refund': 'refund_pending', 'release': 'release_pending'}
CONFIRMED = {'open': 'open', 'refund': 'refunded', 'release': 'released'}


class Refusal(Exception):
    STATUS = {'denied': 403, 'not_found': 404, 'unavailable': 503, 'stale': 409, 'conflict': 409, 'late': 409,
              'prerequisites': 409, 'pending': 409, 'evidence': 422, 'invalid': 422, 'request_limit': 413}

    def __init__(self, code, closing_at=None):
        self.code, self.closing_at, self.status = code, closing_at, self.STATUS[code]
        super().__init__(code)


@dataclass(frozen=True)
class Caller:
    """The signed-in actor as Identity answered for this request; never a body field."""
    actor_id: str
    permissions: frozenset
    organizations: frozenset
    bearer: str
    request_id: str
    # Businesses whose records this member may see, so may answer for; membership alone only bars review.
    answers: frozenset = frozenset()


def utc_now():
    return datetime.now(timezone.utc)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def closing(source):
    """Received plus the order's accepted window, never shorter than 72 h private or 168 h business."""
    if source.received_at is None:
        return None
    floor = 72 if source.kind == 'private_watch' else 168
    return source.received_at + timedelta(hours=max(floor, source.window_hours or 0))


def role_of(caller, source, assignment):
    if caller.actor_id == source.buyer_id:
        return 'buyer'
    if not source.organization_id:
        if caller.actor_id == source.seller_id:
            return 'seller'
    elif source.organization_id in caller.organizations:
        return 'responder' if source.organization_id in caller.answers else None
    elif caller.actor_id == source.seller_id:
        # Listed by someone who has since left the business.
        return None
    if assignment and assignment['reviewer_id'] == caller.actor_id and REVIEW in caller.permissions:
        return 'reviewer'
    return None


def may_apply(role, action):
    """Orders checks the caller itself; Trust only sends what that caller is allowed to apply."""
    return role in ('buyer', 'seller', 'responder') if action == 'open' else role == 'reviewer'


class Disputes:
    def __init__(self, pool, orders, clock=utc_now):
        self.pool, self.orders, self.clock = pool, orders, clock

    async def bounded(self, awaitable):
        try:
            async with asyncio.timeout(DEADLINE):
                return await awaitable
        except Refusal:
            raise
        except (TimeoutError, ValueError, TypeError, KeyError, OSError):
            raise Refusal('unavailable') from None

    async def source(self, caller, subject):
        source = contract.OrdersSource.model_validate(await self.bounded(self.orders.source(caller, subject)))
        if source.subject_id != subject:
            raise Refusal('unavailable')
        return source

    @staticmethod
    async def assignment(tx, subject):
        return await tx.fetchrow('SELECT reviewer_id, revision FROM l18_dispute_assignments WHERE subject_id=$1', subject)

    @staticmethod
    async def case(tx, subject, lock=False):
        row = await tx.fetchrow('SELECT body FROM l18_dispute_cases WHERE subject_id=$1' + (' FOR UPDATE' if lock else ''),
                                subject)
        return json.loads(row['body']) if row else None

    @staticmethod
    async def inspection_passed(tx, watch):
        """A private sale is disputable only after the independent inspection passed (Trust's own record)."""
        if await tx.fetchval("SELECT to_regclass('l18_inspection_results')") is None:
            return False
        try:
            watch_id = UUID(watch)
        except ValueError:
            return False
        state = await tx.fetchval('SELECT state FROM l18_inspection_results WHERE watch_id=$1'
                                  ' ORDER BY recorded_at DESC LIMIT 1', watch_id)
        return state == 'passed'

    async def waiting(self, tx, source):
        """Why a case cannot open yet, or None when it can."""
        if not source.paid_held:
            return 'not_paid'
        if source.received_at is None:
            return 'not_received'
        if source.kind == 'private_watch' and not await self.inspection_passed(tx, source.watch_id):
            return 'inspection_required'
        return None

    async def authority(self, caller, subject):
        """Current Orders source, Trust assignment and the caller's role; a stranger is refused."""
        source = await self.source(caller, subject)
        async with self.pool.acquire() as tx:
            assignment = await self.assignment(tx, subject)
        role = role_of(caller, source, assignment)
        if role is None:
            raise Refusal('denied')
        return source, assignment, role

    @staticmethod
    def responsible(assignment):
        return assignment['reviewer_id'] if assignment else 'support'

    @staticmethod
    def result(case):
        # Only the receipt fields: reasons, evidence, notes and party details never leave in a command answer.
        return contract.Result.model_validate(
            {k: case[k] for k in contract.Result.model_fields if k in case}).model_dump(mode='json')

    @staticmethod
    def detail(case, role):
        """The private case for its parties and its reviewer; never the internal hold reference."""
        if case is None:
            return None
        body = {k: v for k, v in case.items() if k not in ('hold_operation_id', 'prior_state')}
        return {**body, 'viewer_role': role}

    def actions(self, role, case, waiting, now, closes):
        if case is None:
            ready = role in ('buyer', 'seller', 'responder') and waiting is None and closes and now < closes
            return ['open'] if ready else []
        if case['state'] not in OPEN_STATES:
            return []
        if role == 'reviewer':
            return ['refund', 'release']
        if role in ('seller', 'responder'):
            return ['respond']
        return []

    async def context(self, caller, subject):
        source, assignment, role = await self.authority(caller, subject)
        await self.deliver_pending(caller, subject, role)
        async with self.pool.acquire() as tx:
            case = await self.case(tx, subject)
            waiting = await self.waiting(tx, source)
        now, closes = self.clock(), closing(source)
        return {'schema_version': 'disputes.v1', 'subject_id': subject, 'watch_id': source.watch_id,
                'listing_id': source.listing_id, 'watch_title': source.watch_title, 'kind': source.kind, 'role': role,
                'source_revision': source.revision,
                'assignment_revision': assignment['revision'] if assignment else 0,
                'reviewer_assigned': assignment is not None,
                'expected_revision': case['revision'] if case else 0, 'principal_minor': source.principal_minor,
                'currency': 'USD', 'received_at': source.received_at.isoformat() if source.received_at else None,
                'closing_at': closes.isoformat() if closes else None,
                'waiting_reason': waiting if case is None else None,
                'actions': self.actions(role, case, waiting, now, closes), 'case': self.detail(case, role)}

    async def evidence_for(self, caller, subject, refs):
        """Every attached file was staged by this actor for this order and still matches what was stored."""
        if not refs:
            return []
        if len({e.reference for e in refs}) != len(refs) or sum(e.size for e in refs) > TOTAL_BYTES:
            raise Refusal('evidence')
        try:
            references = [UUID(e.reference) for e in refs]
        except ValueError:
            raise Refusal('evidence') from None
        async with self.pool.acquire() as tx:
            rows = await tx.fetch('SELECT reference, sha256, size, media_type FROM l18_dispute_evidence'
                                  ' WHERE subject_id=$1 AND actor_id=$2 AND reference = ANY($3::uuid[])',
                                  subject, caller.actor_id, references)
        stored = {str(row['reference']): row for row in rows}
        for item in refs:
            row = stored.get(str(UUID(item.reference)))
            if not row or (row['sha256'], row['size'], row['media_type']) != (item.sha256, item.size, item.media_type):
                raise Refusal('evidence')
        return [{**item.model_dump(mode='json'), 'reference': str(UUID(item.reference))} for item in refs]

    async def command(self, caller, raw):
        try:
            command = contract.Command.model_validate(raw)
        except ValueError:
            raise Refusal('invalid') from None
        subject = command.subject_id
        source, assignment, role = await self.authority(caller, subject)
        request_hash = digest(command.model_dump(mode='json'))
        async with self.pool.acquire() as tx:
            prior = await tx.fetchrow('SELECT actor_id, request_hash FROM l18_dispute_operations WHERE operation_id=$1',
                                      command.operation_id)
        if prior:
            if (prior['actor_id'], prior['request_hash']) != (caller.actor_id, request_hash):
                raise Refusal('conflict')
            return await self.lookup(caller, subject, command.operation_id)
        if (source.revision, assignment['revision'] if assignment else 0) != (command.source_revision,
                                                                             command.assignment_revision):
            raise Refusal('stale')
        if command.organization_id != (source.organization_id if role == 'responder' else None):
            raise Refusal('denied')
        evidence = await self.evidence_for(caller, subject, command.evidence)
        # Revalidate identity, source and assignment after the evidence check and before anything is kept.
        source, assignment, role = await self.authority(caller, subject)
        if (source.revision, assignment['revision'] if assignment else 0) != (command.source_revision,
                                                                             command.assignment_revision):
            raise Refusal('stale')
        now, closes = self.clock(), closing(source)
        async with unit_of_work(self.pool, lock_key='l18-dispute:' + subject) as tx:
            prior = await tx.fetchrow('SELECT actor_id, request_hash, body FROM l18_dispute_operations'
                                      ' WHERE operation_id=$1', command.operation_id)
            if prior:
                if (prior['actor_id'], prior['request_hash']) != (caller.actor_id, request_hash):
                    raise Refusal('conflict')
                return self.result(json.loads(prior['body']))
            case = await self.case(tx, subject, lock=True)
            if command.kind == 'open' and case:
                raise Refusal('conflict')
            if command.expected_revision != (case['revision'] if case else 0):
                raise Refusal('stale')
            if command.kind == 'open':
                if role not in ('buyer', 'seller', 'responder') or command.amount_minor:
                    raise Refusal('denied')
                if await self.waiting(tx, source) is not None or now < source.received_at:
                    raise Refusal('prerequisites')
                if now >= closes:
                    raise Refusal('late', closes.isoformat())
                if source.hold_state != 'none':
                    raise Refusal('prerequisites')
                case = {'schema_version': 'disputes.v1', 'subject_id': subject, 'watch_id': source.watch_id,
                        'listing_id': source.listing_id, 'watch_title': source.watch_title,
                        'buyer_id': source.buyer_id, 'seller_id': source.seller_id,
                        'principal_minor': source.principal_minor, 'currency': 'USD', 'revision': 0,
                        'opened_by': role, 'reason': command.reason, 'evidence': evidence,
                        'closing_at': closes.isoformat(), 'response': None, 'decision': None}
            elif case is None:
                raise Refusal('prerequisites')
            elif case['state'] not in OPEN_STATES:
                raise Refusal('pending')
            if command.kind == 'respond':
                if role not in ('seller', 'responder') or command.amount_minor:
                    raise Refusal('denied')
                case['response'] = {'reason': command.reason, 'evidence': evidence, 'by': role,
                                    'at': now.isoformat()}
            if command.kind in ('refund', 'release'):
                if role != 'reviewer':
                    raise Refusal('denied')
                if command.kind == 'refund' and not 0 < command.amount_minor <= source.principal_minor:
                    raise Refusal('invalid')
                if command.kind == 'release' and command.amount_minor:
                    raise Refusal('invalid')
                case['decision'] = {'kind': command.kind, 'reason': command.reason, 'evidence': evidence,
                                    'assignment_revision': assignment['revision'], 'at': now.isoformat()}
            financial = command.kind != 'respond'
            case['prior_state'] = case.get('state')
            case.update(operation_id=command.operation_id, actor_id=caller.actor_id,
                        organization_id=command.organization_id, expected_revision=command.expected_revision,
                        state=PENDING[command.kind], revision=case['revision'] + 1,
                        pending_reason='orders_confirmation' if financial else None,
                        next_actor=self.responsible(assignment),
                        next_action='confirm_orders' if financial else 'independent_review',
                        next_review_at=(now + timedelta(hours=24)).isoformat(),
                        financial_operation_id='dispute_' + command.operation_id if financial else None,
                        amount_minor=command.amount_minor)
            binding = None
            if financial:
                binding = {'subject_id': subject, 'watch_id': source.watch_id, 'buyer_id': source.buyer_id,
                           'seller_id': source.seller_id, 'organization_id': source.organization_id,
                           'sale_kind': source.kind, 'source_revision': source.revision,
                           'assignment_revision': assignment['revision'] if assignment else 0,
                           'reviewer_id': assignment['reviewer_id'] if assignment else None,
                           'receipt_id': source.receipt_id, 'received_at': source.received_at.isoformat(),
                           'closing_at': case['closing_at'], 'quote_id': source.quote_id,
                           'quote_revision': source.quote_revision, 'policy_revision': source.policy_revision,
                           'payment_revision': source.payment_revision, 'principal_minor': source.principal_minor,
                           'buyer_fee_minor': source.buyer_fee_minor, 'business_fee_minor': source.business_fee_minor,
                           'recipient_id': source.recipient_id, 'actor_id': caller.actor_id,
                           'operation_id': command.operation_id, 'action': command.kind,
                           'financial_operation_id': case['financial_operation_id'],
                           'amount_minor': command.amount_minor, 'request_hash': request_hash,
                           'hold_operation_id': case.get('hold_operation_id')}
                binding['binding_hash'] = digest(binding)
            if command.kind == 'open':
                case['hold_operation_id'] = case['financial_operation_id']
            await self.save(tx, case, source)
            await tx.execute('INSERT INTO l18_dispute_operations(operation_id,subject_id,actor_id,request_hash,binding,body)'
                             ' VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)', command.operation_id, subject, caller.actor_id,
                             request_hash, json.dumps(binding) if binding else None, json.dumps(case))
            if evidence:
                await tx.execute('UPDATE l18_dispute_evidence SET attached=true WHERE subject_id=$1 AND actor_id=$2'
                                 ' AND reference = ANY($3::uuid[])', subject, caller.actor_id,
                                 [UUID(e['reference']) for e in evidence])
        if financial and may_apply(role, command.kind):
            await self.deliver(caller, command.operation_id)
        return await self.lookup(caller, subject, command.operation_id, deliver=False)

    @staticmethod
    async def save(tx, case, source=None):
        await tx.execute(
            'INSERT INTO l18_dispute_cases(subject_id,watch_id,buyer_id,seller_id,organization_id,state,revision,body,'
            'updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,now()) ON CONFLICT (subject_id) DO UPDATE SET'
            ' state=EXCLUDED.state, revision=EXCLUDED.revision, body=EXCLUDED.body, updated_at=now()',
            case['subject_id'], case['watch_id'], case['buyer_id'], case['seller_id'],
            source.organization_id if source else None, case['state'], case['revision'], json.dumps(case))
        # Events carry no reason, evidence or note.
        await tx.execute('INSERT INTO l18_dispute_outbox(event_id,kind,body) VALUES($1,$2,$3::jsonb)', uuid4(),
                         'dispute.changed', json.dumps({'subject_id': case['subject_id'], 'watch_id': case['watch_id'],
                                                        'state': case['state'], 'revision': case['revision']}))

    async def deliver(self, caller, operation):
        """Send the kept binding unchanged; only a matching confirmed or denied answer moves the case."""
        async with self.pool.acquire() as tx:
            row = await tx.fetchrow('SELECT subject_id, binding FROM l18_dispute_operations WHERE operation_id=$1',
                                    operation)
            case = await self.case(tx, row['subject_id']) if row else None
        if not row or not row['binding'] or not case or case.get('operation_id') != operation \
                or not case['state'].endswith('_pending'):
            return
        binding = json.loads(row['binding'])
        try:
            answer = contract.ApplyAnswer.model_validate(
                await self.bounded(self.orders.apply(caller, binding['subject_id'], binding)))
        except (Refusal, ValueError):
            return
        if answer.binding_hash != binding['binding_hash'] or answer.financial_operation_id != binding[
                'financial_operation_id'] or answer.state == 'pending':
            return
        async with unit_of_work(self.pool, lock_key='l18-dispute:' + binding['subject_id']) as tx:
            latest = await self.case(tx, binding['subject_id'], lock=True)
            if latest.get('operation_id') != operation or not latest['state'].endswith('_pending'):
                return
            denied = answer.state == 'denied'
            action = binding['action']
            latest['state'] = (('denied' if action == 'open' else latest['prior_state']) if denied
                               else CONFIRMED[action])
            if denied and action != 'open':
                # A refused decision is not a recorded one; pending_reason still says it was refused.
                latest['decision'], latest['amount_minor'] = None, 0
            latest['pending_reason'] = 'orders_denied' if denied else None
            latest['next_action'] = ('support_review' if denied else
                                     'independent_review' if action == 'open' else 'closed')
            latest['revision'] += 1
            await self.save(tx, latest)
            await tx.execute('UPDATE l18_dispute_operations SET body=$2::jsonb WHERE operation_id=$1', operation,
                             json.dumps(latest))

    async def deliver_pending(self, caller, subject, role):
        async with self.pool.acquire() as tx:
            case = await self.case(tx, subject)
        if case and case['state'].endswith('_pending') and case.get('financial_operation_id'):
            action = 'open' if case['state'] == 'hold_pending' else case['state'].removesuffix('_pending')
            if may_apply(role, action):
                await self.deliver(caller, case['operation_id'])

    async def lookup(self, caller, subject, operation, deliver=True):
        source, assignment, role = await self.authority(caller, subject)
        async with self.pool.acquire() as tx:
            row = await tx.fetchrow('SELECT actor_id, binding FROM l18_dispute_operations WHERE operation_id=$1'
                                    ' AND subject_id=$2', operation, subject)
        # A current reviewer may reconcile a money step after reassignment; nobody else reads another's operation.
        if not row or (row['actor_id'] != caller.actor_id and not (role == 'reviewer' and row['binding'])):
            raise Refusal('denied')
        if deliver and row['binding']:
            binding = json.loads(row['binding'])
            if may_apply(role, binding['action']):
                await self.deliver(caller, operation)
        async with self.pool.acquire() as tx:
            body = await tx.fetchval('SELECT body FROM l18_dispute_operations WHERE operation_id=$1', operation)
        return self.result(json.loads(body))

    async def read(self, caller, subject):
        source, assignment, role = await self.authority(caller, subject)
        await self.deliver_pending(caller, subject, role)
        async with self.pool.acquire() as tx:
            case = await self.case(tx, subject)
        if case is None:
            raise Refusal('not_found')
        return self.detail(case, role)

    @staticmethod
    def summary(row, role, reviewer_assigned):
        body = json.loads(row['body'])
        return contract.CaseSummary.model_validate({
            'subject_id': body['subject_id'], 'watch_id': body['watch_id'],
            'listing_id': body.get('listing_id'), 'watch_title': body.get('watch_title'),
            'role': role, 'state': body['state'], 'revision': body['revision'],
            'reviewer_assigned': reviewer_assigned, 'amount_minor': body['amount_minor'],
            'principal_minor': body['principal_minor'], 'closing_at': body['closing_at'],
            'updated_at': row['updated_at']}).model_dump(mode='json')

    async def mine(self, caller, offset):
        """Cases where the caller is a party, a business responder or the assigned reviewer."""
        organizations = sorted(caller.answers)
        async with self.pool.acquire() as tx:
            rows = await tx.fetch(
                'SELECT c.body, c.updated_at, c.buyer_id, c.seller_id, c.organization_id, a.reviewer_id'
                ' FROM l18_dispute_cases c LEFT JOIN l18_dispute_assignments a USING (subject_id)'
                ' WHERE c.buyer_id=$1 OR (c.organization_id IS NULL AND c.seller_id=$1)'
                ' OR c.organization_id = ANY($2::text[])'
                ' OR (a.reviewer_id=$1 AND $3 AND (c.organization_id IS NULL'
                ' OR (c.seller_id<>$1 AND NOT c.organization_id = ANY($4::text[]))))'
                ' ORDER BY c.updated_at DESC, c.subject_id LIMIT 51 OFFSET $5',
                caller.actor_id, organizations, REVIEW in caller.permissions, sorted(caller.organizations), offset)
        items = []
        for row in rows[:50]:
            role = ('buyer' if row['buyer_id'] == caller.actor_id
                    else 'responder' if row['organization_id'] in caller.answers
                    else 'seller' if row['organization_id'] is None and row['seller_id'] == caller.actor_id
                    else 'reviewer')
            items.append(self.summary(row, role, row['reviewer_id'] is not None))
        return {'schema_version': 'disputes.v1', 'items': items, 'next_offset': offset + 50 if len(rows) > 50 else None}

    async def queue(self, caller, offset):
        """Cases waiting for an independent reviewer, or already claimed by this one; never the caller's own."""
        if REVIEW not in caller.permissions:
            raise Refusal('denied')
        async with self.pool.acquire() as tx:
            rows = await tx.fetch(
                'SELECT c.body, c.updated_at, a.reviewer_id FROM l18_dispute_cases c'
                ' LEFT JOIN l18_dispute_assignments a USING (subject_id)'
                " WHERE ((a.reviewer_id IS NULL AND c.state IN ('open','responded'))"
                " OR (a.reviewer_id=$1 AND c.state NOT IN ('refunded','released','denied')))"
                ' AND c.buyer_id<>$1 AND c.seller_id<>$1'
                ' AND (c.organization_id IS NULL OR NOT c.organization_id = ANY($2::text[]))'
                ' ORDER BY (a.reviewer_id IS NULL), c.updated_at, c.subject_id LIMIT 51 OFFSET $3',
                caller.actor_id, sorted(caller.organizations), offset)
        items = [self.summary(row, 'reviewer', row['reviewer_id'] is not None) for row in rows[:50]]
        return {'schema_version': 'disputes.v1', 'items': items, 'next_offset': offset + 50 if len(rows) > 50 else None}

    async def claim(self, caller, subject):
        """An independent reviewer takes an unassigned case; the parties and their business never can."""
        if REVIEW not in caller.permissions:
            raise Refusal('denied')
        source = await self.source(caller, subject)
        if caller.actor_id in (source.buyer_id, source.seller_id) or (
                source.organization_id and source.organization_id in caller.organizations):
            raise Refusal('denied')
        async with unit_of_work(self.pool, lock_key='l18-dispute:' + subject) as tx:
            case = await self.case(tx, subject, lock=True)
            if case is None:
                raise Refusal('not_found')
            if case['state'] in ('refunded', 'released', 'denied'):
                raise Refusal('pending')
            current = await self.assignment(tx, subject)
            if current and current['reviewer_id'] != caller.actor_id:
                raise Refusal('conflict')
            # Nobody takes a case before Orders has confirmed the hold.
            if not current and case['state'] not in OPEN_STATES:
                raise Refusal('pending')
            if not current:
                await tx.execute('INSERT INTO l18_dispute_assignments(subject_id,reviewer_id,revision) VALUES($1,$2,1)',
                                 subject, caller.actor_id)
                case.update(next_actor=caller.actor_id, revision=case['revision'] + 1)
                await self.save(tx, case, source)
        return await self.context(caller, subject)

    async def choices(self, caller, role, offset):
        """The caller's paid orders for the picker, with any case already open on each."""
        answer = contract.OrderChoices.model_validate(await self.bounded(self.orders.choices(caller, role, offset)))
        subjects = [item.subject_id for item in answer.items]
        async with self.pool.acquire() as tx:
            rows = await tx.fetch('SELECT subject_id, state FROM l18_dispute_cases WHERE subject_id = ANY($1::text[])',
                                  subjects)
        states = {row['subject_id']: row['state'] for row in rows}
        return {'items': [{**item.model_dump(mode='json'), 'case_state': states.get(item.subject_id)}
                          for item in answer.items], 'next_offset': answer.next_offset}

    async def stage(self, caller, subject, key, media, checksum, raw, accepted_bytes):
        """Store one sanitized file for this order; the same key and bytes return the same reference."""
        await self.authority(caller, subject)
        content = accepted_bytes(raw, media, checksum)
        if content is None:
            raise Refusal('evidence')
        stored = hashlib.sha256(content).hexdigest()
        async with unit_of_work(self.pool, lock_key='l18-dispute-evidence:' + caller.actor_id) as tx:
            prior = await tx.fetchrow('SELECT * FROM l18_dispute_evidence WHERE actor_id=$1 AND idempotency_key=$2',
                                      caller.actor_id, key)
            if prior:
                if prior['subject_id'] != subject or prior['sha256'] != stored or prior['media_type'] != media:
                    raise Refusal('conflict')
                return self.evidence(prior)
            count = await tx.fetchval('SELECT count(*) FROM l18_dispute_evidence WHERE subject_id=$1 AND actor_id=$2',
                                      subject, caller.actor_id)
            if count >= MAX_STAGED:
                raise Refusal('evidence')
            row = await tx.fetchrow('INSERT INTO l18_dispute_evidence(reference,subject_id,actor_id,idempotency_key,'
                                    'sha256,size,media_type,content) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
                                    uuid4(), subject, caller.actor_id, key, stored, len(content), media, content)
            return self.evidence(row)

    @staticmethod
    def evidence(row):
        return contract.Evidence.model_validate({'reference': str(row['reference']), 'sha256': row['sha256'],
                                                 'size': row['size'], 'media_type': row['media_type']}).model_dump(mode='json')

    @staticmethod
    def attached(case):
        """The files the case records, by reference."""
        if not case:
            return {}
        files = list(case.get('evidence') or [])
        for part in ('response', 'decision'):
            files += (case.get(part) or {}).get('evidence') or []
        return {item['reference']: item for item in files}

    async def download(self, caller, subject, reference):
        """A file attached to the case, for its parties and reviewer, or the uploader's own staged file."""
        await self.authority(caller, subject)
        async with self.pool.acquire() as tx:
            case = await self.case(tx, subject)
            row = await tx.fetchrow('SELECT * FROM l18_dispute_evidence WHERE reference=$1 AND subject_id=$2',
                                    reference, subject)
        kept = self.attached(case).get(str(reference))
        if not row or (kept is None and row['actor_id'] != caller.actor_id):
            raise Refusal('denied')
        if hashlib.sha256(row['content']).hexdigest() != row['sha256'] or len(row['content']) != row['size'] or (
                kept is not None and kept != self.evidence(row)):
            raise Refusal('unavailable')
        # Recheck current authority after the file read, before releasing bytes.
        await self.authority(caller, subject)
        return row['content'], row['media_type']
