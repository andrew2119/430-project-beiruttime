"""Transactional quality records and immutable acknowledgements."""
import json
from datetime import datetime, timedelta, timezone
from uuid import UUID

from bt_runtime.app.db import unit_of_work
from service_app.repair_scope import repair_scope_current
from .core import Refused, authorize, evaluate, contract


def decoded(value):
    return json.loads(value) if isinstance(value, str) else value


def acknowledgement(command, receipt):
    result = decoded(receipt).copy()
    if 'lines' not in result:
        result['lines'] = decoded(command)['lines']
    return result


class Store:
    def __init__(self, pool, *, clock=lambda: datetime.now(timezone.utc)):
        self.pool = pool
        self.clock = clock

    async def record(self, command, current, now):
        authorize(command, current, now)
        raw = command.model_dump_json()
        async with unit_of_work(self.pool, lock_key=f'quality:{command.organization_id}:{command.job_id}') as tx:
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', str(command.operation_id))
            prior = await tx.fetchrow('SELECT * FROM quality_operations WHERE operation=$1', command.operation_id)
            if prior and decoded(prior['command']) != json.loads(raw):
                raise Refused('operation_conflict')
            work = await tx.fetchrow('''SELECT revision,paused FROM authorized_work_jobs
                WHERE subject=$1 AND organization=$2 FOR SHARE''', command.job_id, command.organization_id)
            if not work or work['paused']:
                raise Refused('work_paused_or_revised')
            if work['revision'] != command.work_revision:
                raise Refused('stale_revision')
            if current.repair_scope and not await repair_scope_current(
                    tx, command, current.source_revision, current.repair_scope, current.required_line_ids, lock=True):
                raise Refused('stale_repair_scope')
            if prior and decoded(prior['receipt'])['state'] != 'pending':
                evaluate(command, current, verify_observations=True)
                now = self.clock()
                authorize(command, current, now)
                await tx.execute('UPDATE quality_followups SET resolved_at=$2 WHERE operation=$1', command.operation_id, now)
                return acknowledgement(prior['command'], prior['receipt'])
            row = await tx.fetchrow('SELECT * FROM quality_records WHERE organization=$1 AND job=$2 FOR UPDATE',
                                    command.organization_id, command.job_id)
            revision = row['revision'] if row else 0
            if command.expected_revision != revision:
                raise Refused('stale_revision')
            if row and decoded(row['receipt'])['state'] == 'rework':
                previous = contract.Record.model_validate(decoded(row['command']))
                await require_rework_progress(tx, command, current, previous)
            state = evaluate(command, current, verify_observations=True)
            now = self.clock()
            authorize(command, current, now)
            result = {key: str(getattr(command, key)) for key in
                      ('operation_id', 'job_id', 'watch_id', 'actor_id', 'organization_id', 'quote_id')}
            result.update(schema_version='quality.v1', state=state, revision=revision + 1,
                          subject_id=str(command.job_id), expected_revision=command.expected_revision,
                          **{key: getattr(command, key) for key in ('quote_revision', 'policy_revision',
                             'scope_revision', 'work_revision', 'assignment_revision')},
                          pending_reason=None, next_actor='business', next_review_at=None,
                          recorded_at=now.isoformat(), lines=json.loads(raw)['lines'])
            verified = state == 'satisfactory' and all((current.source_revision,
                current.custody_receipt_id, current.custody_revision,
                current.custody_order_id, current.custody_received_at))
            if verified:
                result.update(custody_receipt_id=str(current.custody_receipt_id),
                              custody_revision=current.custody_revision,
                              custody_order_id=str(current.custody_order_id),
                              custody_received_at=current.custody_received_at.isoformat())
            encoded = json.dumps(result)
            await tx.execute('''INSERT INTO quality_records VALUES($1,$2,$3,$4::jsonb,$5::jsonb)
                ON CONFLICT(organization,job) DO UPDATE SET revision=excluded.revision,
                command=excluded.command,receipt=excluded.receipt''', command.organization_id, command.job_id,
                revision + 1, raw, encoded)
            if prior:
                await tx.execute('UPDATE quality_operations SET receipt=$2::jsonb WHERE operation=$1', command.operation_id, encoded)
            else:
                await tx.execute('INSERT INTO quality_operations VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
                    command.operation_id, command.organization_id, command.job_id, command.actor_id, raw, encoded)
            await tx.execute('UPDATE quality_followups SET resolved_at=$2 WHERE operation=$1', command.operation_id, now)
            event = {key: result[key] for key in ('schema_version', 'operation_id', 'job_id', 'revision', 'state')}
            await tx.execute('INSERT INTO quality_outbox(operation,payload) VALUES($1,$2::jsonb)', command.operation_id, json.dumps(event))
            if verified:
                await tx.execute('''INSERT INTO quality_verified_sources (
                        operation, source_revision, custody_receipt_id, custody_revision, checked_at,
                        custody_order_id, custody_received_at, acknowledgement_digest)
                    SELECT operation, $2, $3, $4, $5, $6, $7,
                           sha256(convert_to(receipt::text, 'UTF8'))
                    FROM quality_operations WHERE operation=$1''',
                    command.operation_id, current.source_revision, current.custody_receipt_id,
                    current.custody_revision, current.checked_at, current.custody_order_id,
                    current.custody_received_at)
                authority = current.model_dump(mode='json', exclude={
                    'completed_line_ids', 'required_line_ids', 'observation_digests',
                })
                authority['required_tests'] = {
                    str(line): sorted(keys) for line, keys in current.required_tests.items()
                }
                await tx.execute('INSERT INTO quality_reviewed_checks VALUES($1,$2::jsonb)',
                                 command.operation_id, json.dumps(authority))
            return result

    async def require_independent_reviewer(self, command):
        async with self.pool.acquire() as tx:
            await require_independent_reviewer(tx, command)

    async def pending(self, command, *, authority_deadline):
        async with unit_of_work(self.pool, lock_key=f'quality:{command.organization_id}:{command.job_id}') as tx:
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', str(command.operation_id))
            work = await tx.fetchrow('''SELECT revision,paused FROM authorized_work_jobs
                WHERE subject=$1 AND organization=$2 FOR SHARE''', command.job_id, command.organization_id)
            if not work or work['paused']:
                raise Refused('work_paused_or_revised')
            if work['revision'] != command.work_revision:
                raise Refused('stale_revision')
            await require_independent_reviewer(tx, command)
            row = await tx.fetchrow('SELECT command,receipt FROM quality_operations WHERE operation=$1', command.operation_id)
            now = self.clock()
            if now >= authority_deadline:
                raise Refused('stale_revision')
            result = dict(schema_version='quality.v1', operation_id=str(command.operation_id), job_id=str(command.job_id),
                          state='pending', pending_reason='source_unavailable', next_actor=str(command.actor_id),
                          next_action='retry_current_quality_sources', next_review_at=(now + timedelta(minutes=15)).isoformat(),
                          escalation_at=(now + timedelta(hours=24)).isoformat())
            if row:
                if decoded(row['command']) != command.model_dump(mode='json'):
                    raise Refused('operation_conflict')
                await tx.execute('''INSERT INTO quality_followups(operation,body) VALUES($1,$2::jsonb)
                    ON CONFLICT(operation) DO UPDATE SET body=excluded.body,resolved_at=NULL
                    WHERE quality_followups.resolved_at IS NOT NULL''', command.operation_id, json.dumps(result))
                return decoded(await tx.fetchval('SELECT body FROM quality_followups WHERE operation=$1', command.operation_id))
            await tx.execute('INSERT INTO quality_operations VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
                command.operation_id, command.organization_id, command.job_id, command.actor_id,
                command.model_dump_json(), json.dumps(result))
            await tx.execute('INSERT INTO quality_followups(operation,body) VALUES($1,$2::jsonb)', command.operation_id, json.dumps(result))
        return result

    async def current(self, job_id, organization_id, current, now, *, operation_id=None):
        async with self.pool.acquire() as tx, tx.transaction(isolation='repeatable_read', readonly=True):
            row = await tx.fetchrow('''SELECT r.command,r.receipt,s.source_revision,
                    s.custody_receipt_id,s.custody_revision,s.custody_order_id,s.custody_received_at,
                    EXISTS(SELECT 1 FROM public.quality_local_checks_v1(ARRAY[o.operation::text])
                           WHERE current_checks_preserved) AS local_checks_preserved,
                    NOT EXISTS (
                        SELECT 1 FROM quality_followups f
                        WHERE f.operation=o.operation AND f.resolved_at IS NULL
                    ) AS followup_clear
                FROM quality_records r
                JOIN quality_operations o ON o.operation=(r.receipt->>'operation_id')::uuid
                    AND o.organization=r.organization AND o.job=r.job
                    AND o.command=r.command AND o.receipt=r.receipt
                JOIN quality_outbox e ON e.operation=o.operation
                LEFT JOIN quality_verified_sources s ON s.operation=o.operation
                JOIN authorized_work_jobs w ON w.subject=r.job AND w.organization=r.organization
                    AND NOT w.paused AND w.revision=$3
                    AND to_jsonb(w.revision)=r.command->'work_revision'
                WHERE r.organization=$1 AND r.job=$2
                    AND ($4::uuid IS NULL OR o.operation=$4)''',
                organization_id, job_id, current.work_revision, operation_id)
            if row and current.repair_scope and not await repair_scope_current(
                    tx, current, current.source_revision, current.repair_scope, current.required_line_ids):
                raise Refused('stale_repair_scope')
        if not row:
            raise Refused('unavailable')
        saved = contract.Record.model_validate(decoded(row['command']))
        authorize(saved, current, max(now, self.clock()))
        satisfactory = evaluate(saved, current, verify_observations=True) == 'satisfactory' and decoded(row['receipt'])['state'] == 'satisfactory'
        source_preserved = row['source_revision'] is not None and row['source_revision'] == current.source_revision
        custody_preserved = (row['custody_receipt_id'] is not None
                             and row['custody_receipt_id'] == current.custody_receipt_id
                             and row['custody_revision'] == current.custody_revision
                             and row['custody_order_id'] == current.custody_order_id
                             and row['custody_received_at'] == current.custody_received_at)
        preserved = (satisfactory and row['local_checks_preserved'] and row['followup_clear']
                     and source_preserved and custody_preserved)
        return {**acknowledgement(row['command'], row['receipt']),
                'actual_receipt_preserved': preserved, 'current_checks_preserved': preserved,
                'custody_preserved': preserved}


async def require_independent_reviewer(tx, command):
    if await tx.fetchval("""
        SELECT EXISTS (
            SELECT 1 FROM authorized_work_operations
            WHERE subject=$1 AND organization=$2 AND actor=$3
                AND body->>'watch_id'=$4 AND body->>'kind'='progress'
                AND result->>'state'='recorded'
        )""", command.job_id, command.organization_id, command.actor_id, str(command.watch_id)):
        raise Refused('denied')


async def require_rework_progress(tx, command, current, previous):
    failed = {line.line_id for line in previous.lines
              if any(not check.satisfactory for check in
                     (*line.tests, line.condition, line.fit, line.returned_parts))}
    required = failed & {line.line_id for line in command.lines}
    if command.work_revision <= previous.work_revision:
        raise Refused('new_work_required')
    bindings = command.model_dump(mode='json', include={
        'watch_id', 'scope_revision', 'assignment_revision', 'quote_id',
        'quote_revision', 'policy_revision',
    })
    rows = await tx.fetch("""
        SELECT DISTINCT ON (line) line, (w.result->>'revision')::integer AS revision,
            w.body->'observations' AS observations,
            EXISTS (
                SELECT 1 FROM authorized_work_outbox e WHERE e.operation=w.operation
                    AND e.payload=jsonb_build_object('operation_id', w.operation, 'subject_id', w.subject,
                        'revision', w.result->'revision', 'state', 'recorded')
            ) AS retained
        FROM authorized_work_operations w
        CROSS JOIN LATERAL jsonb_array_elements_text(w.body->'line_ids') AS lines(line)
        WHERE w.subject=$1 AND w.organization=$2 AND w.result->>'state'='recorded'
            AND w.body @> $3::jsonb AND line=ANY($4::text[])
        ORDER BY line, revision DESC, w.operation DESC
        """, command.job_id, command.organization_id,
        json.dumps({**bindings, 'kind': 'progress', 'source_revision': current.source_revision}),
        sorted(map(str, required)))
    fresh = {UUID(row['line']) for row in rows
             if previous.work_revision < row['revision'] <= command.work_revision and row['retained']
             and any(item['line_id'] == row['line'] for item in decoded(row['observations']) or ())}
    if fresh != required:
        raise Refused('new_work_required')
