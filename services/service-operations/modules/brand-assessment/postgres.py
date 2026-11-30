"""PostgreSQL preparation commands with fresh independent source authority."""
import hashlib
import json
import re
from uuid import uuid4
from datetime import datetime, timedelta, timezone

from bt_contracts.catalog.request_drafts.v2 import Correction


CORRECTION_DIMENSIONS = {
    'color_finish': 'color', 'material_grade': 'material', 'dial_hands_markers': 'dial',
    'finishing_package': 'sophistication', 'movement': 'movement',
}
CORRECTION_KEY = re.compile(r'[A-Za-z0-9_:.\-]{1,100}')


def correction_body(command, record):
    return Correction(expected_revision=command['request_revision'], reason=command['reason'],
        selections={CORRECTION_DIMENSIONS[item['dimension']]: {
            'option_id': item['option_id'], 'option_revision': item['option_revision'],
        } for item in record['option_snapshots']})


def quote_ready(record):
    lines = record.get('lines')
    return (record['state'] == 'assessed' and record.get('feasibility') == 'feasible'
            and record.get('explicit_scope') is True and bool(lines)
            # Earlier generated scope used the server-issued assessment ID as its line ID.
            and all(line.get('mandatory') is True and line.get('id') != record.get('assessment_id')
                    for line in lines)
            and bool(record.get('technical_summary', '').strip()))


class Rejected(Exception):
    pass

class Store:

    def __init__(self, db, resolve, assign_followup=None, resolve_replacement=None):
        self.db = db
        self.resolve = resolve
        self.assign_followup = assign_followup
        self.resolve_replacement = resolve_replacement

    async def authority(self, actor, organization, subject, *, handoff=None, correction_operation=None):
        try:
            facts = await self.resolve(actor, organization, subject)
        except ConnectionError:
            if self.resolve_replacement is None:
                raise
            row = (await self.db.execute(
                'SELECT body FROM l17_records WHERE subject=?', (subject,))).fetchone()
            record = json.loads(row[0]) if row else {}
            # Acknowledgement closes the claim. The same actor can still replay
            # that correction while the source assignment remains current.
            completed_correction = (
                correction_operation is not None
                and record.get('state') == 'correction'
                and record.get('operation_id') == correction_operation
                and record.get('actor_id') == actor
            )
            if (record.get('organization_id') != organization
                    or (record.get('claimant') != actor and not completed_correction)):
                record = handoff or {}
            if not record.get('source_assignee_id'):
                raise
            facts = await self.resolve_replacement(
                actor, organization, subject, record['source_assignee_id'],
                record['source_assignment_revision'])
            # The signed eligibility is current for the source assignment.
            # The retained claim supplies the local assessor assignment.
            facts = {**facts, 'assignment_current': True}
        return self.scoped(facts, actor, organization, subject)

    @staticmethod
    def scoped(facts, actor, organization, subject):
        if not facts:
            raise Rejected('unavailable')
        if not (facts['active'] and facts['technical'] and facts['official_brand'] and (facts['organization_id'] == organization) and (facts['actor_id'] == actor) and (facts['subject_id'] == subject) and (facts['brand_id'] == organization) and (actor not in (facts['approver_id'], facts['quality_reviewer_id']))):
            raise Rejected('denied')
        return facts

    async def lookup(self, actor, organization, subject, operation):
        row = (await self.db.execute('SELECT body FROM l17_receipts WHERE operation=?', (operation,))).fetchone()
        if not row:
            return None
        result = json.loads(row[0])
        if (result['actor_id'], result['organization_id'], result['subject_id']) != (actor, organization, subject):
            raise Rejected('denied')
        if result.get('kind') == 'reassign':
            await self.authority(actor, organization, subject, handoff=result)
            return result
        facts = await self.authority(actor, organization, subject,
                                     correction_operation=operation if result.get('kind') == 'correct' else None)
        current = await self._read(actor, organization, subject, facts)
        # Catalog may have advanced the request before we received its acknowledgement.
        # Retain the reference so the delivery path can reconcile that exact correction.
        correction = (result.get('kind') == 'correct'
                      and current.get('operation_id') == operation
                      and current['state'] in ('correction_pending', 'correction', 'revised')
                      and (current['claimant'] == actor or current['claimant'] is None))
        if current['claimant'] != actor and not correction:
            raise Rejected('denied')
        return result if correction else self.recover(result, facts, current)

    async def read(self, actor, organization, subject):
        return await self._read(actor, organization, subject, await self.authority(actor, organization, subject))

    async def _read(self, actor, organization, subject, f):
        row = (await self.db.execute('SELECT body FROM l17_records WHERE subject=?', (subject,))).fetchone()
        if row:
            r = json.loads(row[0])
            if r['organization_id'] != organization:
                raise Rejected('denied')
            if r['claimant'] is not None and r['claimant'] != actor:
                if not self.stale_claim(r, f):
                    raise Rejected('denied')
                r = {key: r[key] for key in ('schema_version', 'subject_id', 'organization_id',
                                            'revision', 'assignment_revision')}
                r.update(watch_id=f['watch_id'], watch_revision=f['watch_revision'], claimant=None,
                         state='revised', pending_reason=None, next_actor=actor, next_review_at=None)
        else:
            r = {'schema_version': 'brand-assessment.v1', 'subject_id': subject, 'organization_id': organization, 'watch_id': f['watch_id'], 'watch_revision': f['watch_revision'], 'revision': 0, 'assignment_revision': 0, 'claimant': None, 'state': 'submitted', 'pending_reason': None, 'next_actor': actor, 'next_review_at': None}
        revised = self.source_changed(r, f)
        correction_pending = r['state'] == 'correction_pending' and r['claimant'] == actor
        if r['claimant'] is None or revised:
            summary = self.summary(r)
            if correction_pending:
                summary.update({key: r[key] for key in
                                ('responsible_operator_id', 'next_action', 'escalation_at')})
            r = summary
        elif r.get('kind') == 'reassign':
            # The handoff receipt belongs to the author. The replacement reads the claim.
            r = self.summary(r)
            del r['operation_id'], r['expected_revision']
            r['next_actor'] = actor
        r['quote_ready'] = not revised and quote_ready(r)
        return {**r, 'actor_id': actor, 'state': 'revised' if revised and not correction_pending else r['state'], 'current_watch_id': f['watch_id'], 'current_watch_revision': f['watch_revision'], 'current_request_revision': f['request_revision'], 'current_scope': {'base_id': f['base_id'], 'caliber_id': f['caliber_id'], 'option_snapshots': f['option_snapshots']}, 'request_revision': r.get('request_revision', f['request_revision']), 'capability_revision': r.get('capability_revision', f['capability_revision']), 'current_capability_revision': f['capability_revision']}

    @staticmethod
    def stale_claim(record, facts):
        return (record['state'] != 'correction_pending'
                and facts['request_state'] == 'submitted'
                and facts['assignment_revision'] > (record.get('source_assignment_revision') or 0))

    @staticmethod
    def source_changed(record, facts):
        return any(record.get(key) != facts.get(key) for key in
                   ('watch_id', 'watch_revision', 'request_revision', 'capability_revision',
                    'base_id', 'caliber_id', 'option_snapshots')
                   if key in record or key in ('watch_id', 'watch_revision')) or (
            record.get('claimant') is not None
            and record.get('source_assignment_revision') != facts.get('assignment_revision'))

    @staticmethod
    def summary(result):
        return {key: value for key, value in result.items() if key in {'schema_version', 'operation_id', 'subject_id', 'watch_id', 'watch_revision', 'actor_id', 'organization_id', 'expected_revision', 'request_revision', 'assignment_revision', 'capability_revision', 'revision', 'state', 'claimant', 'pending_reason', 'next_actor', 'next_review_at'}}

    def recover(self, result, facts, current):
        revised = self.source_changed(result, facts) or (result['assignment_revision'] != current['assignment_revision'])
        if revised:
            return {**self.summary(result), 'state': 'revised', 'current_request_revision': facts['request_revision'], 'current_capability_revision': facts['capability_revision']}
        if result.get('quote_ready') and not quote_ready(result):
            return {**result, 'quote_ready': False}
        return result

    async def command(self, c):
        c = c.model_dump()
        digest = hashlib.sha256(json.dumps(c, sort_keys=True).encode()).hexdigest()
        await self.db.execute('BEGIN IMMEDIATE')
        try:
            old = (await self.db.execute('SELECT digest,body FROM l17_receipts WHERE operation=?', (c['operation_id'],))).fetchone()
            if old and old[0] == digest and c['kind'] == 'reassign':
                receipt = json.loads(old[1])
                await self.authority(c['actor_id'], c['organization_id'], c['subject_id'], handoff=receipt)
                await self.db.execute('COMMIT')
                return receipt
            f = await self.authority(c['actor_id'], c['organization_id'], c['subject_id'],
                                     correction_operation=c['operation_id']
                                     if old and old[0] == digest and c['kind'] == 'correct' else None)
            if old:
                if old[0] != digest:
                    raise Rejected('operation_conflict')
                record = (await self.db.execute('SELECT body FROM l17_records WHERE subject=?', (c['subject_id'],))).fetchone()
                current = json.loads(record[0]) if record else None
                owns = current and current['organization_id'] == c['organization_id'] and (current['claimant'] == c['actor_id'])
                if not owns and c['kind'] not in ('release', 'correct', 'reassign'):
                    raise Rejected('denied')
                await self.db.execute('COMMIT')
                return self.recover(json.loads(old[1]), f, current) if owns else self.summary(json.loads(old[1]))
            row = (await self.db.execute('SELECT body FROM l17_records WHERE subject=?', (c['subject_id'],))).fetchone()
            r = json.loads(row[0]) if row else {'revision': 0, 'assignment_revision': 0, 'claimant': None, 'state': 'submitted'}
            if f['request_revision'] != c['request_revision'] or f['watch_id'] != c['watch_id'] or f['capability_revision'] != c['capability_revision'] or (r['revision'] != c['expected_revision']) or (r['assignment_revision'] != c['assignment_revision']):
                raise Rejected('stale')
            if row and r['organization_id'] != c['organization_id']:
                raise Rejected('denied')
            snapshots = f['option_snapshots']
            if f['request_state'] != 'submitted' or len(snapshots) != 5 or {item['dimension'] for item in snapshots} != {'color_finish', 'material_grade', 'movement', 'dial_hands_markers', 'finishing_package'} or any((not item['option_id'] or type(item['option_revision']) is not int or item['option_revision'] < 1 for item in snapshots)):
                raise Rejected('request_not_current')
            kind = c['kind']
            source_assignment = f.get('assignment_revision')
            source_assignee = r.get('source_assignee_id') or c['actor_id']
            replacement = None
            revised = row and (self.source_changed(r, f))
            if revised and kind != 'claim':
                raise Rejected('stale')
            if r['state'] == 'correction_pending':
                raise Rejected('pending')
            if kind == 'claim':
                if r['claimant'] is not None:
                    same_claimant = r['claimant'] == c['actor_id']
                    if not (revised if same_claimant else self.stale_claim(r, f)):
                        raise Rejected('claimed')
                source_assignee = c['actor_id']
                r = dict(claimant=c['actor_id'], revision=r['revision'],
                         assignment_revision=r['assignment_revision'] + 1, state='claimed')
            else:
                if r['claimant'] != c['actor_id']:
                    raise Rejected('denied')
                if kind in ('release', 'reassign'):
                    target = c['replacement_id'] if kind == 'reassign' else None
                    if kind == 'reassign':
                        if not target or target == c['actor_id']:
                            raise Rejected('replacement_required')
                        if self.resolve_replacement is None:
                            raise Rejected('unavailable')
                        replacement = self.scoped(await self.resolve_replacement(
                            target, c['organization_id'], c['subject_id'], source_assignee,
                            source_assignment), target, c['organization_id'], c['subject_id'])
                        if any(replacement[key] != f[key] for key in
                               ('request_revision', 'watch_id', 'watch_revision', 'assignment_revision',
                                'capability_revision', 'request_state', 'base_id', 'caliber_id',
                                'option_snapshots', 'approver_id', 'quality_reviewer_id')):
                            raise Rejected('stale')
                    r['claimant'] = target
                    r['assignment_revision'] += 1
                    r['state'] = 'claimed' if target else 'submitted'
                elif kind == 'assess':
                    if not c['feasibility'] or not c['limitations'].strip() or (not c['lead_time_basis'].strip()):
                        raise Rejected('assessment_required')
                    if any((not p.strip() or len(p) > 300 for p in c['parts'])):
                        raise Rejected('parts_invalid')
                    has_lines = bool(c['lines'])
                    has_findings = bool(c['technical_summary'].strip())
                    if has_lines != has_findings:
                        raise Rejected('assessment_scope_required')
                    if any(line['mandatory'] is not True for line in c['lines']):
                        raise Rejected('optional_scope_not_allowed')
                    r['state'] = 'assessed'
                    r['assessment_id'] = str(uuid4())
                    r['assessment_revision'] = 1
                    r['assessor_id'] = c['actor_id']
                    r['explicit_scope'] = has_lines and has_findings
                else:
                    if not CORRECTION_KEY.fullmatch(c['operation_id']):
                        raise Rejected('invalid_correction_key')
                    if not c['reason'].strip():
                        raise Rejected('reason_required')
                    try:
                        correction_body(c, f)
                    except (KeyError, ValueError):
                        raise Rejected('correction_invalid') from None
                    r['state'] = 'correction_pending'
            if kind != 'assess':
                for key in ('assessment_id', 'assessment_revision', 'assessor_id', 'explicit_scope'):
                    r.pop(key, None)
            if kind != 'correct':
                for key in ('responsible_operator_id', 'next_action', 'escalation_at'):
                    r.pop(key, None)
            now = datetime.now(timezone.utc)
            r.update({**c, 'watch_revision': f['watch_revision'], 'option_snapshots': snapshots, 'base_id': f['base_id'], 'caliber_id': f['caliber_id'], 'revision': r['revision'] + 1, 'assignment_revision': r['assignment_revision'], 'state': r['state'], 'pending_reason': 'catalog_receipt' if kind == 'correct' else None, 'next_actor': 'catalog' if kind == 'correct' else c['actor_id'], 'next_review_at': (now + timedelta(hours=24)).isoformat() if kind == 'correct' else None})
            r['source_assignment_revision'] = source_assignment
            r['source_assignee_id'] = source_assignee
            if kind == 'correct':
                try:
                    owner = await self.assign_followup(c['organization_id'], c['subject_id'], c['operation_id']) if self.assign_followup else None
                except (TimeoutError, ConnectionError):
                    raise Rejected('unavailable') from None
                if not isinstance(owner, str) or not owner.strip() or len(owner) > 100:
                    raise Rejected('unavailable')
                r.update(responsible_operator_id=owner, next_action='recover_catalog_receipt' if owner else 'assignment_unavailable', escalation_at=(now + timedelta(hours=48)).isoformat())
            checked_at = datetime.now(timezone.utc)
            for authority in (f, replacement):
                if authority is not None and 'valid_until' in authority:
                    deadline = authority['valid_until']
                    if isinstance(deadline, str):
                        deadline = datetime.fromisoformat(deadline)
                    if checked_at >= deadline:
                        raise Rejected('stale')
            if kind == 'correct':
                await self.db.execute('INSERT INTO l17_outbox(operation,body) VALUES(?,?)',
                                      (c['operation_id'], json.dumps(c)))
            r['quote_ready'] = quote_ready(r)
            body = json.dumps(r)
            await self.db.execute('INSERT OR REPLACE INTO l17_records VALUES(?,?)', (c['subject_id'], body))
            await self.db.execute('INSERT INTO l17_history(subject,body) VALUES(?,?)', (c['subject_id'], body))
            await self.db.execute('INSERT INTO l17_receipts VALUES(?,?,?)', (c['operation_id'], digest, body))
            await self.db.execute('COMMIT')
            return r
        except Exception:
            await self.db.execute('ROLLBACK')
            raise

    async def catalog_receipt(self, operation, subject, old_revision, new_revision):
        """Called only by the authenticated Catalog adapter after its durable receipt."""
        await self.db.execute('BEGIN IMMEDIATE')
        try:
            item = (await self.db.execute('SELECT body,delivered FROM l17_outbox WHERE operation=?', (operation,))).fetchone()
            if not item:
                raise Rejected('unknown_operation')
            c = json.loads(item[0])
            if c['subject_id'] != subject or c['request_revision'] != old_revision or new_revision != old_revision + 1:
                raise Rejected('receipt_conflict')
            if not item[1]:
                r = json.loads((await self.db.execute('SELECT body FROM l17_records WHERE subject=?', (subject,))).fetchone()[0])
                for key in ('assessment_id', 'assessment_revision', 'assessor_id', 'explicit_scope'):
                    r.pop(key, None)
                for key in ('responsible_operator_id', 'next_action', 'escalation_at'):
                    r.pop(key, None)
                r.update(state='correction', quote_ready=False, pending_reason=None, request_revision=new_revision, claimant=None, assignment_revision=r['assignment_revision'] + 1, revision=r['revision'] + 1, next_actor='buyer', next_review_at=None)
                body = json.dumps(r)
                await self.db.execute('UPDATE l17_records SET body=? WHERE subject=?', (body, subject))
                await self.db.execute('INSERT INTO l17_history(subject,body) VALUES(?,?)', (subject, body))
                await self.db.execute('UPDATE l17_outbox SET delivered=1 WHERE operation=?', (operation,))
            await self.db.execute('COMMIT')
        except Exception:
            await self.db.execute('ROLLBACK')
            raise
