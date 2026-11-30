"""Service-owned durable work observations with reconciled hold receipts."""
import asyncio
import json
from datetime import timedelta
from time import monotonic
from bt_contracts.service.authorized_work import v1 as contract
from bt_runtime.app.db import unit_of_work
from bt_contracts.service.quality.v1 import observation_digest
from .store import HOLD_KINDS, WAITING_KINDS, Store as Rules, Rejected


def decoded(raw):
    return json.loads(raw) if isinstance(raw, str) else raw


CONTEXT_TOKEN_START = 4294967296
# The largest valid stored command fits even with escaped control characters.
HISTORY_PAGE_BYTES = 40 * 1024 * 1024


def retained_body(raw):
    return contract.Command.model_validate(decoded(raw)).model_dump(mode='json')


class Store(Rules):
    def __init__(self, pool, provider):
        self.pool, self.provider, self.contract = pool, provider, contract

    async def facts(self, subject, actor, organization, now, *, incident=False, progress=False):
        read = self.provider.context
        if incident:
            read = getattr(self.provider, 'incident_scope', read)
        elif progress:
            read = getattr(self.provider, 'progress_context', read)
        try:
            facts = contract.Authority.model_validate(await asyncio.wait_for(
                read(subject, actor, organization, now), 1.2))
        except Exception:
            raise Rejected('unavailable') from None
        if (facts.subject_id, facts.actor_id, facts.organization_id) != (subject, actor, organization):
            raise Rejected('denied')
        if facts.valid_until <= now or facts.state == 'denied':
            raise Rejected('denied')
        return facts

    async def context(self, subject, actor, organization, now):
        try:
            facts = await self.facts(subject, actor, organization, now, progress=True)
            incident_only = facts.state == 'authorized' and facts.payment_state != 'paid_held'
        except Rejected as error:
            if str(error) != 'unavailable' or not hasattr(self.provider, 'incident_scope'):
                raise
            facts = await self.facts(subject, actor, organization, now, incident=True)
            incident_only = True
        if incident_only:
            current = facts.model_dump(mode='json', exclude={
                'payment_state', 'commitment_current', 'accepted_line_ids', 'required_line_ids',
            })
            current['state'] = 'incident_only'
            lines = ()
        else:
            current = facts.model_dump(mode='json')
            lines = facts.accepted_line_ids
        async with unit_of_work(self.pool, lock_key=f'work:{organization}:{subject}') as tx:
            revision = await tx.fetchval(
                'SELECT revision FROM authorized_work_jobs WHERE subject=$1 AND organization=$2',
                subject, organization) or 0
            bindings = (subject, actor, organization, revision, facts.scope_revision, facts.assignment_revision)
            token = await tx.fetchval("""SELECT token FROM authorized_work_contexts
                WHERE (subject,actor,organization,revision,scope_revision,assignment_revision)=($1,$2,$3,$4,$5,$6)
                """, *bindings)
            if token is None:
                token = await tx.fetchval("""INSERT INTO authorized_work_contexts
                    (subject,actor,organization,revision,scope_revision,assignment_revision)
                    VALUES($1,$2,$3,$4,$5,$6) RETURNING token""", *bindings)
        required = set(facts.required_line_ids)
        return {**current, 'expected_revision': token, 'server_now': now.isoformat(),
                'accepted_lines': [
                    {'id': str(line), 'label': str(line), 'quality_observation_required': line in required}
                    for line in lines
                ]}

    async def prepared(self, command, actor, organization):
        if (command.actor_id, command.organization_id) != (actor, organization):
            raise Rejected('denied')
        if command.expected_revision < CONTEXT_TOKEN_START:
            return command, command.expected_revision
        async with self.pool.acquire() as tx:
            context = await tx.fetchrow("""SELECT revision,scope_revision,assignment_revision
                FROM authorized_work_contexts WHERE token=$1 AND subject=$2 AND actor=$3 AND organization=$4""",
                command.expected_revision, command.subject_id, actor, organization)
        if not context:
            raise Rejected('stale', not_applied=True)
        bindings = {key: context[key] for key in ('scope_revision', 'assignment_revision')}
        if any(key in command.model_fields_set and getattr(command, key) != value
               for key, value in bindings.items()):
            raise Rejected('stale', not_applied=True)
        return command.model_copy(update=bindings), context['revision']

    async def execute(self, command, actor, organization, now):
        started = monotonic()
        command, expected_revision = await self.prepared(command, actor, organization)
        try:
            return await self._execute(command, actor, organization, now, expected_revision, started)
        except Rejected as error:
            retained_reasons = {'responsible_actor','stale','unaccepted_line','missing_line',
                                'unexpected_work','missing_action','future_observation','review_due','paused'}
            if str(error) not in retained_reasons:
                raise
            async with unit_of_work(self.pool, lock_key=f'work:{organization}:{command.subject_id}') as tx:
                await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', str(command.operation_id))
                if await tx.fetchval('SELECT EXISTS(SELECT 1 FROM authorized_work_operations WHERE operation=$1)', command.operation_id):
                    # A concurrent submission committed while the rejection was being retained.
                    raise Rejected('duplicate_conflict') from None
                rejected = await tx.fetchrow('SELECT body,reason FROM authorized_work_rejections WHERE operation=$1', command.operation_id)
                if rejected:
                    if retained_body(rejected['body']) != command.model_dump(mode='json'):
                        raise Rejected('duplicate_conflict') from None
                    reason = rejected['reason']
                else:
                    reason = str(error)
                    await tx.execute('INSERT INTO authorized_work_rejections VALUES($1,$2::jsonb,$3)',
                                     command.operation_id, command.model_dump_json(), reason)
            raise Rejected(reason, not_applied=True) from None

    async def _execute(self, command, actor, organization, now, expected_revision, started):
        hold = command.kind in HOLD_KINDS
        async with self.pool.acquire() as tx:
            retained = await tx.fetchrow('SELECT body,result FROM authorized_work_operations WHERE operation=$1', command.operation_id)
        authority = None
        if retained and hold:
            if hasattr(self.provider, 'receipt_access'):
                await self.require_record_access(command.subject_id, actor, organization, command.watch_id)
            else:
                authority = await self.facts(command.subject_id, actor, organization, now, incident=True)
                if authority.watch_id != command.watch_id:
                    raise Rejected('denied')
        else:
            authority = await self.authority(command, actor, organization, now)
        async with unit_of_work(self.pool, lock_key=f'work:{organization}:{command.subject_id}') as tx:
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', str(command.operation_id))
            rejected = await tx.fetchrow('SELECT body,reason FROM authorized_work_rejections WHERE operation=$1', command.operation_id)
            if rejected:
                if retained_body(rejected['body']) != command.model_dump(mode='json'):
                    raise Rejected('duplicate_conflict')
                raise Rejected(rejected['reason'], not_applied=True)
            prior = await tx.fetchrow('SELECT body,result FROM authorized_work_operations WHERE operation=$1', command.operation_id)
            if prior:
                if retained_body(prior['body']) != command.model_dump(mode='json'):
                    raise Rejected('duplicate_conflict')
                result = decoded(prior['result'])
            else:
                if not now < command.next_review_at <= now + timedelta(hours=24):
                    raise Rejected('review_due', not_applied=True)
                job = await tx.fetchrow('SELECT * FROM authorized_work_jobs WHERE subject=$1 AND organization=$2 FOR UPDATE', command.subject_id, organization)
                revision = job['revision'] if job else 0
                if revision != expected_revision:
                    raise Rejected('stale', not_applied=True)
                if job and job['paused'] and not hold:
                    waiting = await tx.fetchval("""SELECT body->>'kind'
                        FROM authorized_work_operations
                        WHERE subject=$1 AND organization=$2 AND result->'revision'=to_jsonb($3::integer)
                        """, command.subject_id, organization, revision)
                    if command.kind not in ('progress', *WAITING_KINDS) or waiting not in WAITING_KINDS:
                        raise Rejected('paused', not_applied=True)
                fence = getattr(self.provider, 'fence_repair_scope', None)
                if command.kind == 'progress' and fence is not None:
                    await fence(tx, command)
                # Use elapsed time so the request clock advances while waiting for locks.
                recorded_at = now + timedelta(seconds=monotonic() - started)
                if authority.valid_until <= recorded_at:
                    raise Rejected('stale', not_applied=True)
                result = {key: str(getattr(command, key)) for key in ('operation_id', 'subject_id', 'watch_id', 'actor_id', 'organization_id', 'quote_id', 'next_actor')}
                result.update(schema_version='authorized-work.v1', expected_revision=command.expected_revision,
                    source_revision=command.source_revision, quote_revision=command.quote_revision,
                    policy_revision=command.policy_revision, scope_revision=command.scope_revision,
                    assignment_revision=command.assignment_revision, revision=revision+1,
                    state='pending' if hold else ('recorded' if command.kind == 'progress' else 'paused'),
                    pending_reason='orders_hold' if hold else None, release_eligible=False,
                    next_action=command.next_action, next_review_at=command.next_review_at.isoformat(),
                    recorded_at=now.isoformat(), since=now.isoformat(), escalation_at=(now+timedelta(hours=48)).isoformat())
                if command.kind == 'progress':
                    observed = {item.line_id for item in command.observations}
                    result['missing_observation_line_ids'] = sorted(map(str, set(command.line_ids) - observed))
                await tx.execute('''INSERT INTO authorized_work_jobs VALUES($1,$2,$3,$4)
                    ON CONFLICT(subject,organization) DO UPDATE SET revision=excluded.revision,paused=excluded.paused''',
                    command.subject_id, organization, revision+1, command.kind != 'progress')
                await tx.execute('INSERT INTO authorized_work_operations VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)',
                    command.operation_id, command.subject_id, actor, organization, command.model_dump_json(), json.dumps(result))
                await tx.execute('INSERT INTO authorized_work_outbox(operation,payload) VALUES($1,$2::jsonb)', command.operation_id,
                    json.dumps({key: result[key] for key in ('operation_id','subject_id','revision','state')}))
        if hold and result['pending_reason'] == 'orders_hold':
            if authority is not None and authority.valid_until <= now + timedelta(seconds=monotonic() - started):
                return result
            try:
                receipt = None
                if prior:
                    lookup = getattr(self.provider, 'hold_receipt', None)
                    if lookup is not None:
                        receipt = await asyncio.wait_for(lookup(command.operation_id), 1.2)
                if receipt is None:
                    fresh_now = now + timedelta(seconds=monotonic() - started)
                    if prior:
                        authorization = await self.authority(command, actor, organization, fresh_now)
                        if authorization.valid_until <= now + timedelta(seconds=monotonic() - started):
                            return result
                    receipt = await asyncio.wait_for(self.provider.hold(command.model_copy(
                        update={'expected_revision': expected_revision})), 1.2)
                receipt = contract.HoldReceipt.model_validate(receipt)
                for key in ('operation_id','subject_id','watch_id','source_revision','actor_id','organization_id','quote_id','quote_revision','policy_revision','scope_revision','assignment_revision'):
                    if getattr(receipt, key) != getattr(command, key):
                        raise ValueError('scope')
            except Exception:
                # Another delivery may have confirmed the hold while this
                # request waited for a response. Return the retained outcome.
                async with self.pool.acquire() as tx:
                    return decoded(await tx.fetchval(
                        'SELECT result FROM authorized_work_operations WHERE operation=$1',
                        command.operation_id))
            async with unit_of_work(self.pool, lock_key=f'work:{organization}:{command.subject_id}') as tx:
                saved = decoded(await tx.fetchval('SELECT result FROM authorized_work_operations WHERE operation=$1 FOR UPDATE', command.operation_id))
                acknowledgement = receipt.model_dump(mode='json')
                retained = await tx.fetchval(
                    'SELECT receipt FROM authorized_work_hold_receipts WHERE operation=$1',
                    command.operation_id)
                if retained is not None:
                    if decoded(retained) != acknowledgement:
                        await tx.execute(
                            'INSERT INTO authorized_work_hold_conflicts(operation, conflicting_receipt) '
                            'VALUES($1,$2::jsonb) ON CONFLICT (operation) DO NOTHING',
                            command.operation_id, json.dumps(acknowledgement))
                        saved = {**saved, 'state': 'pending', 'pending_reason': 'hold_conflict'}
                        await tx.execute(
                            'UPDATE authorized_work_operations SET result=$2::jsonb WHERE operation=$1',
                            command.operation_id, json.dumps(saved))
                    return saved
                await tx.execute(
                    'INSERT INTO authorized_work_hold_receipts VALUES($1,$2::jsonb)',
                    command.operation_id, json.dumps(acknowledgement))
                result = {**saved, 'state': 'paused', 'pending_reason': None,
                          'hold_revision': receipt.hold_revision}
                await tx.execute('UPDATE authorized_work_operations SET result=$2::jsonb WHERE operation=$1',
                                 command.operation_id, json.dumps(result))
                await tx.execute('UPDATE authorized_work_outbox SET acknowledged_at=$2 WHERE operation=$1',
                                 command.operation_id, now)
        return result

    async def lookup(self, operation, actor, organization, now):
        async with self.pool.acquire() as tx:
            row = await tx.fetchrow('SELECT * FROM authorized_work_operations WHERE operation=$1 AND actor=$2 AND organization=$3', operation, actor, organization)
        if not row:
            raise Rejected('denied')
        command = contract.Command.model_validate(decoded(row['body']))
        await self.require_record_access(command.subject_id, actor, organization, command.watch_id)
        async with self.pool.acquire() as tx:
            return decoded(await tx.fetchval(
                'SELECT result FROM authorized_work_operations WHERE operation=$1', operation))

    async def require_record_access(self, subject, actor, organization, watch):
        try:
            permitted = await asyncio.wait_for(
                self.provider.receipt_access(subject, actor, organization, watch), 1.2)
        except (ConnectionError, TimeoutError):
            raise Rejected('unavailable') from None
        if permitted is not True:
            raise Rejected('denied')

    async def history(self, subject, actor, organization, now, offset=0, *, summary=False):
        if type(offset) is not int or offset < 0:
            raise Rejected('invalid_page')
        if summary:
            return await self.current_summary(subject, actor, organization, now)
        try:
            watch = await asyncio.wait_for(
                self.provider.history_watch(subject, actor, organization), 1.2)
        except (ConnectionError, TimeoutError):
            raise Rejected('unavailable') from None
        if watch is None:
            raise Rejected('denied')
        scope = (subject, organization, str(watch))
        async with self.pool.acquire() as tx, tx.transaction(isolation='repeatable_read', readonly=True):
            total = await tx.fetchval("""SELECT count(*) FROM authorized_work_operations
                WHERE subject=$1 AND organization=$2 AND body->>'watch_id'=$3""", *scope)
            rows = await tx.fetch("""WITH candidates AS MATERIALIZED (
                    SELECT operation, (result->>'revision')::integer AS revision
                    FROM authorized_work_operations
                    WHERE subject=$1 AND organization=$2 AND body->>'watch_id'=$3
                    ORDER BY revision, operation LIMIT 50 OFFSET $4
                ), sized AS MATERIALIZED (
                    SELECT c.operation, c.revision,
                        sum(octet_length(w.body::text) + 1) OVER (
                            ORDER BY c.revision, c.operation) AS page_bytes
                    FROM candidates c JOIN authorized_work_operations w USING (operation)
                )
                SELECT w.body FROM sized s JOIN authorized_work_operations w USING (operation)
                WHERE s.page_bytes <= $5 ORDER BY s.revision, s.operation""",
                *scope, min(offset, total), HISTORY_PAGE_BYTES)
            if offset < total and not rows:
                raise Rejected('unavailable')
        return {'items': [decoded(row['body']) for row in rows], 'total': total,
                'next_offset': offset + len(rows) if offset + len(rows) < total else None,
                'complete': False, 'release_eligible': False}

    async def current_summary(self, subject, actor, organization, now):
        facts = await self.facts(subject, actor, organization, now)
        current = facts.model_dump(mode='json')
        bindings = {key: current[key] for key in ('watch_id', 'source_revision', 'quote_id',
                    'quote_revision', 'policy_revision', 'scope_revision', 'assignment_revision')}
        async with self.pool.acquire() as tx, tx.transaction(isolation='repeatable_read', readonly=True):
            completed_rows = await line_progress(tx, subject, organization, bindings)
            performers = await progress_performers(tx, subject, organization, bindings['watch_id'], bindings=bindings)
            job = await tx.fetchrow('SELECT revision,paused FROM authorized_work_jobs WHERE subject=$1 AND organization=$2',
                                    subject, organization)
        completed = {row['line'] for row in completed_rows}
        digests = retained_digests(completed_rows)
        missing = sorted(set(map(str, facts.required_line_ids)) - digests.keys())
        paused = bool(job and job['paused'])
        authorized = facts.state == 'authorized' and facts.payment_state == 'paid_held'
        return {**current, 'state': 'paused' if paused else current['state'], 'paused': paused,
                'revision': job['revision'] if job else 0, 'completed_line_ids': sorted(completed),
                'complete': authorized and not paused and not missing,
                'missing_observation_line_ids': missing,
                'release_eligible': False, 'observation_digests': digests, 'performer_ids': performers}


async def line_progress(tx, subject, organization, bindings):
    return await tx.fetch("""WITH latest AS (
                    SELECT DISTINCT ON (line) line, operation
                    FROM authorized_work_operations
                    CROSS JOIN LATERAL jsonb_array_elements_text(body->'line_ids') AS lines(line)
                    WHERE subject=$1 AND organization=$2 AND body @> $3::jsonb
                        AND result->>'state'='recorded'
                    ORDER BY line, (result->>'revision')::integer DESC, operation DESC
                )
                SELECT latest.line, finding.observation, event.operation IS NOT NULL AS retained
                FROM latest
                JOIN authorized_work_operations work USING (operation)
                LEFT JOIN authorized_work_outbox event ON event.operation = work.operation
                    AND event.payload = jsonb_build_object(
                        'operation_id', work.operation, 'subject_id', work.subject,
                        'revision', work.result->'revision', 'state', 'recorded')
                LEFT JOIN LATERAL (
                    SELECT observation
                    FROM jsonb_array_elements(work.body->'observations') AS item(observation)
                    WHERE observation->>'line_id'=latest.line
                    LIMIT 1
                ) finding ON true""",
                subject, organization, json.dumps({**bindings, 'kind': 'progress'}))


async def progress_performers(tx, subject, organization, watch_id, *, bindings=None):
    rows = await tx.fetch("""
        SELECT DISTINCT actor FROM authorized_work_operations
        WHERE subject=$1 AND organization=$2 AND body->>'watch_id'=$3
            AND body->>'kind'='progress' AND result->>'state'='recorded'
            AND body @> $4::jsonb
        ORDER BY actor
        """, subject, organization, watch_id, json.dumps(bindings or {}))
    return [str(row['actor']) for row in rows]


def retained_digests(rows):
    digests = {}
    for row in rows:
        if not row['retained']:
            continue
        observation = decoded(row['observation'])
        if observation is not None:
            digests[row['line']] = observation_digest(
                observation['tests'], observation['fit'], observation['returned_parts'])
    return digests


async def review_evidence(pool, job_id, organization, bindings):
    """Read the retained work snapshot without resolving performer authority."""
    async with pool.acquire() as tx, tx.transaction(isolation='repeatable_read', readonly=True):
        job = await tx.fetchrow(
            'SELECT revision,paused FROM authorized_work_jobs WHERE subject=$1 AND organization=$2',
            job_id, organization)
        if not job or job['paused']:
            return None
        rows = await line_progress(tx, job_id, organization, bindings)
        performers = await progress_performers(tx, job_id, organization, bindings['watch_id'])
    return dict(revision=job['revision'], observation_digests=retained_digests(rows),
                completed_line_ids=[row['line'] for row in rows],
                performer_ids=performers)
