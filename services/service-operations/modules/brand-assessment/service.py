"""Durable PostgreSQL command boundary; provider facts are freshly resolved on every call."""
import asyncio
import hashlib
import json
from uuid import UUID, uuid4, uuid5
from datetime import datetime, timedelta, timezone
from bt_runtime.app.db import unit_of_work

ASSESSMENT_KEYS = ('assessment_id', 'assessment_revision', 'assessor_id')
FOLLOWUP_KEYS = ('responsible_operator_id', 'next_action', 'escalation_at')
DIMENSIONS = {'color_finish', 'material_grade', 'movement', 'dial_hands_markers', 'finishing_package'}
FOLLOWUP_SECONDS = 1.2
LABOR = 'Workshop labor'
# Read-time name of the labour line this service writes itself; a line a person typed never carries it.
LABOR_KEY = 'workshop_labor'


class Rejected(Exception):
    pass


def lapsed(record, facts):
    # A claim held by someone other than the assessor Catalog now assigns can never be continued.
    assessor = facts.get('assessor_id')
    return record['claimant'] is not None and assessor is not None and record['claimant'] != assessor


async def lock(conn, operation, subject):
    # One order everywhere (operation, then subject) so concurrent writers never deadlock.
    await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'l17-assessment-operation:' + operation)
    await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'l17-assessment-subject:' + subject)


async def record_body(conn, subject):
    body = await conn.fetchval('SELECT body FROM l17_assessment_records WHERE subject_id=$1', subject)
    return json.loads(body) if body is not None else None


async def save(conn, subject, organization, body):
    await conn.execute('''INSERT INTO l17_assessment_records(subject_id,organization_id,body) VALUES($1,$2,$3::jsonb)
        ON CONFLICT(subject_id) DO UPDATE SET body=EXCLUDED.body,updated_at=now()''', subject, organization, body)
    await conn.execute('INSERT INTO l17_assessment_history(subject_id,body) VALUES($1,$2::jsonb)', subject, body)


class Assessment:
    def __init__(self, pool, resolve, assign_followup=None):
        self.pool = pool
        self.resolve = resolve
        self.assign_followup = assign_followup

    async def authority(self, actor, organization, subject):
        # The resolver must use a bounded current provider read, never a projection.
        facts = await self.resolve(actor, organization, subject)
        if not facts:
            raise Rejected('unavailable')
        if not (facts['active'] and facts['official_brand']
                and facts['organization_id'] == organization and facts['actor_id'] == actor
                and facts['subject_id'] == subject and facts['brand_id'] == organization
                and actor not in (facts['approver_id'], facts['quality_reviewer_id'])):
            raise Rejected('denied')
        if facts['assessor_id'] is None or facts['watch_id'] is None:
            # The brand's own member is told the request has no watch or people yet, never refused as a stranger.
            raise Rejected('awaiting_people')
        if not facts['technical']:
            raise Rejected('denied')
        return facts

    async def lookup(self, actor, organization, subject, operation):
        facts = await self.authority(actor, organization, subject)
        async with self.pool.acquire(timeout=2) as conn:
            record = await record_body(conn, subject)
            receipt = await conn.fetchval('SELECT body FROM l17_assessment_receipts WHERE operation_id=$1', operation)
        current = self._read(actor, organization, subject, facts, record)
        if receipt is None:
            return None
        result = json.loads(receipt)
        if (result['actor_id'], result['organization_id'], result['subject_id']) != (actor, organization, subject):
            raise Rejected('denied')
        if current['claimant'] != actor:
            if (current['claimant'] is None and result.get('kind') == 'correct'
                    and result['state'] == 'correction'):
                return self.summary(result)
            raise Rejected('denied')
        return self.recover(result, facts, current)

    async def read(self, actor, organization, subject):
        facts = await self.authority(actor, organization, subject)
        async with self.pool.acquire(timeout=2) as conn:
            record = await record_body(conn, subject)
        return self._read(actor, organization, subject, facts, record)

    def _read(self, actor, organization, subject, f, r):
        if r is not None:
            if r['organization_id'] != organization or (
                    r['claimant'] is not None and r['claimant'] != actor and not lapsed(r, f)):
                raise Rejected('denied')
        else:
            r = {'schema_version': 'brand-assessment.v1', 'subject_id': subject, 'organization_id': organization,
                 'watch_id': f['watch_id'], 'revision': 0, 'assignment_revision': 0, 'claimant': None,
                 'state': 'submitted', 'pending_reason': None, 'next_actor': actor, 'next_review_at': None}
        revised = (r.get('request_revision', f['request_revision']) != f['request_revision']
                   or r.get('capability_revision', f['capability_revision']) != f['capability_revision']
                   or r['watch_id'] != f['watch_id'] or lapsed(r, f))
        if r['claimant'] is None or revised:
            r = self.summary(r)
        return {**r, 'actor_id': actor, 'state': 'revised' if revised else r['state'],
                'current_watch_id': f['watch_id'],
                'current_request_revision': f['request_revision'],
                'current_scope': {'base_id': f['base_id'], 'caliber_id': f['caliber_id'], 'option_snapshots': f['option_snapshots']},
                'request_revision': r.get('request_revision', f['request_revision']),
                'capability_revision': r.get('capability_revision', f['capability_revision']),
                'current_capability_revision': f['capability_revision']}

    @staticmethod
    def summary(result):
        return {key: value for key, value in result.items() if key in {
            'schema_version', 'operation_id', 'subject_id', 'watch_id', 'actor_id', 'organization_id',
            'expected_revision', 'request_revision', 'assignment_revision', 'capability_revision',
            'revision', 'state', 'claimant', 'pending_reason', 'next_actor', 'next_review_at'}}

    def recover(self, result, facts, current):
        revised = (result['request_revision'] != facts['request_revision']
                   or result['capability_revision'] != facts['capability_revision']
                   or result['watch_id'] != facts['watch_id']
                   or result['assignment_revision'] != current['assignment_revision'])
        if revised:
            return {**self.summary(result), 'state': 'revised',
                    'current_request_revision': facts['request_revision'],
                    'current_capability_revision': facts['capability_revision']}
        return result

    async def followup(self, c):
        try:
            if not self.assign_followup:
                return None
            return await asyncio.wait_for(self.assign_followup(c['organization_id'], c['subject_id'], c['operation_id']),
                                          timeout=FOLLOWUP_SECONDS)
        except (TimeoutError, ConnectionError):
            raise Rejected('unavailable') from None

    async def command(self, c):
        c = c.model_dump()
        f = await self.authority(c['actor_id'], c['organization_id'], c['subject_id'])
        digest = hashlib.sha256(json.dumps(c, sort_keys=True).encode()).hexdigest()
        replacement = None
        if c['kind'] == 'reassign' and c['replacement_id'] and c['replacement_id'] != c['actor_id']:
            # Resolve the replacement before any lock is held; its answer is applied at the same point as before.
            try:
                await self.authority(c['replacement_id'], c['organization_id'], c['subject_id'])
            except Rejected as error:
                replacement = error
        owner = None
        if c['kind'] == 'correct':
            # The follow-up owner is a provider call: ask before any lock is held, and only when no receipt exists yet.
            async with self.pool.acquire(timeout=2) as conn:
                replay = await conn.fetchval('SELECT 1 FROM l17_assessment_receipts WHERE operation_id=$1', c['operation_id'])
            if replay is None:
                owner = await self.followup(c)
        async with unit_of_work(self.pool) as conn:
            await lock(conn, c['operation_id'], c['subject_id'])
            old = await conn.fetchrow('SELECT digest,body FROM l17_assessment_receipts WHERE operation_id=$1', c['operation_id'])
            current = await record_body(conn, c['subject_id'])
            if old:
                if old['digest'] != digest:
                    raise Rejected('operation_conflict')
                owns = current and current['organization_id'] == c['organization_id'] and current['claimant'] == c['actor_id']
                if not owns and c['kind'] not in ('release', 'correct', 'reassign'):
                    raise Rejected('denied')
                return self.recover(json.loads(old['body']), f, current) if owns else self.summary(json.loads(old['body']))
            r = current if current is not None else {'revision': 0, 'assignment_revision': 0, 'claimant': None, 'state': 'submitted'}
            if (f['request_revision'] != c['request_revision'] or f['watch_id'] != c['watch_id']
                    or f['capability_revision'] != c['capability_revision']
                    or r['revision'] != c['expected_revision']
                    or r['assignment_revision'] != c['assignment_revision']):
                raise Rejected('stale')
            if current is not None and r['organization_id'] != c['organization_id']:
                raise Rejected('denied')
            snapshots = f['option_snapshots']
            if (f['request_state'] != 'submitted' or len(snapshots) != 5
                    or {item['dimension'] for item in snapshots} != DIMENSIONS
                    or any(not item['option_id'] or type(item['option_revision']) is not int or item['option_revision'] < 1 for item in snapshots)):
                raise Rejected('request_not_current')
            kind = c['kind']
            revised = current is not None and (r['request_revision'] != f['request_revision'] or r['capability_revision'] != f['capability_revision']
                                               or r['watch_id'] != f['watch_id'] or lapsed(r, f))
            if revised and kind != 'claim':
                raise Rejected('stale')
            if r['state'] == 'correction_pending':
                raise Rejected('pending')
            if kind == 'claim':
                if r['claimant'] is not None and not (revised and (r['claimant'] == c['actor_id'] or lapsed(r, f))):
                    raise Rejected('claimed')
                r['claimant'] = c['actor_id']
                r['assignment_revision'] += 1
                r['state'] = 'claimed'
            else:
                if r['claimant'] != c['actor_id']:
                    raise Rejected('denied')
                if kind in ('release', 'reassign'):
                    target = c['replacement_id'] if kind == 'reassign' else None
                    if kind == 'reassign':
                        if not target or target == c['actor_id']:
                            raise Rejected('replacement_required')
                        if replacement is not None:
                            raise replacement
                    r['claimant'] = target
                    r['assignment_revision'] += 1
                    r['state'] = 'claimed' if target else 'submitted'
                elif kind == 'assess':
                    if not c['feasibility'] or not c['limitations'].strip() or not c['lead_time_basis'].strip():
                        raise Rejected('assessment_required')
                    if any(not p.strip() or len(p) > 300 for p in c['parts']):
                        raise Rejected('parts_invalid')
                    r['state'] = 'assessed'
                    r['assessment_id'] = str(uuid4())
                    r['assessment_revision'] = 1
                    r['assessor_id'] = c['actor_id']
                else:
                    if not c['reason'].strip():
                        raise Rejected('reason_required')
                    r['state'] = 'correction_pending'
            if kind != 'assess':
                for key in ASSESSMENT_KEYS:
                    r.pop(key, None)
            if kind != 'correct':
                for key in FOLLOWUP_KEYS:
                    r.pop(key, None)
            now = datetime.now(timezone.utc)
            r.update({**c, 'option_snapshots': snapshots, 'base_id': f['base_id'], 'caliber_id': f['caliber_id'], 'revision': r['revision'] + 1, 'assignment_revision': r['assignment_revision'],
                      'state': r['state'], 'pending_reason': 'catalog_receipt' if kind == 'correct' else None,
                      'next_actor': 'catalog' if kind == 'correct' else c['actor_id'],
                      'next_review_at': (now + timedelta(hours=24)).isoformat() if kind == 'correct' else None})
            if kind == 'correct':
                if not isinstance(owner, str) or not owner.strip() or len(owner) > 100:
                    raise Rejected('unavailable')
                r.update(responsible_operator_id=owner,
                         next_action='recover_catalog_receipt' if owner else 'assignment_unavailable',
                         escalation_at=(now + timedelta(hours=48)).isoformat())
            body = json.dumps(r)
            await save(conn, c['subject_id'], c['organization_id'], body)
            await conn.execute('INSERT INTO l17_assessment_receipts(operation_id,subject_id,digest,body) VALUES($1,$2,$3,$4::jsonb)',
                               c['operation_id'], c['subject_id'], digest, body)
            if kind == 'correct':
                await conn.execute('INSERT INTO l17_assessment_outbox(operation_id,subject_id,body) VALUES($1,$2,$3::jsonb)',
                                   c['operation_id'], c['subject_id'], json.dumps(c))
            return r

    async def catalog_receipt(self, operation, subject, old_revision, new_revision):
        """Called only by the authenticated Catalog adapter after its durable receipt."""
        async with unit_of_work(self.pool) as conn:
            await lock(conn, operation, subject)
            item = await conn.fetchrow('SELECT body,delivered FROM l17_assessment_outbox WHERE operation_id=$1', operation)
            if not item:
                raise Rejected('unknown_operation')
            c = json.loads(item['body'])
            if c['subject_id'] != subject or c['request_revision'] != old_revision or new_revision != old_revision + 1:
                raise Rejected('receipt_conflict')
            if item['delivered']:
                return
            r = await record_body(conn, subject)
            for key in ASSESSMENT_KEYS + FOLLOWUP_KEYS:
                r.pop(key, None)
            r.update(state='correction', pending_reason=None, request_revision=new_revision,
                     claimant=None, assignment_revision=r['assignment_revision'] + 1,
                     revision=r['revision'] + 1, next_actor='buyer', next_review_at=None)
            body = json.dumps(r)
            await save(conn, subject, r['organization_id'], body)
            await conn.execute('UPDATE l17_assessment_receipts SET body=$2::jsonb WHERE operation_id=$1', operation, body)
            await conn.execute('UPDATE l17_assessment_outbox SET delivered=true WHERE operation_id=$1', operation)


async def recorded(pool, assessment_id):
    """The record that holds this assessment now; reassignment, release and correction clear it."""
    async with pool.acquire(timeout=2) as conn:
        body = await conn.fetchval("SELECT body FROM l17_assessment_records WHERE body->>'assessment_id'=$1", assessment_id)
    return json.loads(body) if body is not None else None


def optional_id(value):
    return str(UUID(str(value))) if value is not None else None


def scope_lines(record):
    """Each assessed part is a mandatory part line, plus one mandatory workshop labor line; ids are stable per assessment."""
    root = UUID(record['assessment_id'])
    lines = [{'id': str(uuid5(root, f'part:{index}')), 'label': part.strip()[:160], 'kind': 'part',
              'mandatory': True, 'part_reference': None, 'builtin_key': None}
             for index, part in enumerate(record['parts'])]
    lines.append({'id': str(uuid5(root, 'labor')), 'label': LABOR, 'kind': 'labor', 'mandatory': True,
                  'part_reference': None, 'builtin_key': LABOR_KEY})
    return lines


def current_view(record, request, binding):
    """One recorded assessment as Catalog and Pricing bind it, judged against Catalog's current request facts."""
    assessor = record['assessor_id']
    approver = optional_id(binding['approver_id'])
    watch = optional_id(binding['watch_id'])
    buyer = optional_id(request['buyer_id'])
    qualified = optional_id(binding['assessor_id']) == assessor and record['claimant'] == assessor
    scope_current = (request['id'] == binding['request_id'] == record['subject_id']
                     and request['revision'] == record['request_revision'] == binding['request_revision']
                     and watch == record['watch_id'])
    assignment_current = scope_current and qualified
    current = (assignment_current and record['state'] == 'assessed'
               and record['capability_revision'] == request['revision']
               and optional_id(request['brand_id']) == record['organization_id'])
    lines = scope_lines(record)
    return {'id': record['assessment_id'], 'revision': record['assessment_revision'],
            'request_id': record['subject_id'], 'request_revision': record['request_revision'],
            'organization_id': record['organization_id'], 'buyer_id': buyer, 'watch_id': record['watch_id'],
            'status': record['feasibility'],
            'current': current, 'qualified': qualified, 'assignment_current': assignment_current,
            'assessor_id': assessor, 'assignment_revision': record['assignment_revision'],
            'capability_revision': record['capability_revision'], 'approver_id': approver,
            'approval_assignment_current': scope_current and approver is not None and approver not in (assessor, buyer),
            'currency': 'USD', 'lines': lines, 'line_ids': [line['id'] for line in lines],
            'technical_summary': record['limitations'].strip()[:2000]}
