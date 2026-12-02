"""Durable private operation store on PostgreSQL with a reconciled incident pause."""
import asyncio
import json
from datetime import datetime, timedelta
from uuid import UUID
from bt_runtime.app.db import unit_of_work

HOLDS = ('loss', 'damage', 'material_change')
# Pre-write refusals that keep an immutable rejection receipt, so a reviewed fresh command can follow.
DEFINITIVE = ('responsible_actor', 'stale', 'unaccepted_line', 'missing_line', 'unexpected_work', 'missing_action',
              'future_observation', 'paused', 'unpaid',
              'expired', 'custody_not_current', 'commitment_not_current')
# Typed refusals a current Orders answer may carry; anything else from a provider is an outage.
CURRENT = ('denied', 'stale', 'expired', 'unpaid', 'custody_not_current', 'commitment_not_current', 'paused',
           'invalid_cursor')
PAYMENT = ('paid_held', 'pending', 'unpaid', 'expired', 'expired_review')
SCOPE = ('actor_id', 'organization_id', 'subject_id', 'watch_id', 'source_revision', 'quote_id', 'quote_revision',
         'policy_revision')
# The lines recorded as done for the current price, counting only work recorded after the latest failed check.
COMPLETED = '''SELECT coalesce(array_agg(DISTINCT line),'{}') FROM
    l19_authorized_work_operations, unnest(line_ids) AS line
    WHERE subject_id=$1 AND organization_id=$2 AND watch_id=$3 AND kind='progress'
    AND source_revision=$4 AND quote_id=$5 AND quote_revision=$6 AND policy_revision=$7
    AND seq > coalesce((SELECT max(after_seq) FROM l19_authorized_work_checks
        WHERE subject_id=$1 AND organization_id=$2 AND watch_id=$3 AND NOT passed),0)'''
PRICE = ('source_revision', 'quote_id', 'quote_revision', 'policy_revision')
FINDINGS = ('condition', 'fit', 'returned_parts')


class Rejected(Exception):
    def __init__(self, code, not_applied=False):
        super().__init__(code)
        self.not_applied = not_applied


class Refused(Exception):
    """A provider's definitive current answer, already in this module's refusal codes."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code if code in CURRENT else 'denied'


async def lock(conn, operation, subject=None):
    # One order everywhere (operation, then subject) so concurrent writers never deadlock.
    await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'l19-work-operation:' + operation)
    if subject is not None:
        await conn.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'l19-work-subject:' + subject)


class Store:
    def __init__(self, pool, provider, contract):
        self.pool, self.provider, self.contract = pool, provider, contract

    async def read(self, method, sql, *args):
        async with self.pool.acquire(timeout=2) as conn:
            return await getattr(conn, method)(sql, *args)

    async def current(self, call):
        try:
            return self.contract.Authority.model_validate(await asyncio.wait_for(call, 2))
        except Refused as refusal:
            raise Rejected(refusal.code) from None
        except Exception:
            raise Rejected('unavailable') from None

    async def authority(self, command, actor, organization, now):
        if now.tzinfo is None or now.utcoffset() != timedelta(0):
            raise Rejected('invalid_time')
        if (command.actor_id, command.organization_id) != (actor, organization):
            raise Rejected('denied')
        if command.kind in ('loss', 'damage'):
            auth = await self.current(self.provider.context(command.subject_id, actor, organization, now))
        else:
            auth = await self.current(self.provider.authorize(command, actor, organization, now))
        for name in SCOPE:
            if getattr(auth, name) != getattr(command, name):
                raise Rejected('stale')
        if auth.state == 'denied':
            raise Rejected('denied')
        if auth.valid_until <= now:
            raise Rejected('expired')
        if command.kind in ('loss', 'damage'):
            pass
        elif command.kind == 'declined_return':
            if auth.state != 'declined':
                raise Rejected('denied')
        elif auth.state != 'authorized':
            raise Rejected('denied')
        elif auth.payment_state != 'paid_held':
            raise Rejected('unpaid')
        if command.next_actor != auth.responsible_actor_id:
            raise Rejected('responsible_actor')
        accepted = set(auth.accepted_line_ids)
        if not set(command.line_ids) <= accepted or any(p.line_id not in accepted for p in command.parts):
            raise Rejected('unaccepted_line')
        if command.kind == 'progress' and not command.line_ids:
            raise Rejected('missing_line')
        if command.kind != 'progress' and (command.parts or command.readings or command.line_ids):
            raise Rejected('unexpected_work')
        if not command.note.strip() or not command.next_action.strip():
            raise Rejected('missing_action')
        if command.observed_at > now or any(r.observed_at > now for r in command.readings):
            raise Rejected('future_observation')
        return auth

    async def scoped(self, subject, actor, organization, now):
        auth = await self.current(self.provider.context(subject, actor, organization, now))
        if (auth.subject_id, auth.actor_id, auth.organization_id) != (subject, actor, organization):
            raise Rejected('denied')
        if auth.state == 'denied':
            raise Rejected('denied')
        if auth.valid_until <= now:
            raise Rejected('expired')
        return auth

    async def context(self, subject, actor, organization, now):
        auth = await self.scoped(subject, actor, organization, now)
        revision = await self.read('fetchval', 'SELECT revision FROM l19_authorized_work_jobs WHERE subject_id=$1', subject)
        fields = ('subject_id', 'watch_id', 'actor_id', 'organization_id', 'source_revision',
                  'quote_id', 'quote_revision', 'policy_revision')
        return {**{name: str(getattr(auth, name)) if name.endswith('_id') else getattr(auth, name) for name in fields},
                'responsible_actor_id': str(auth.responsible_actor_id), 'expected_revision': revision or 0,
                'server_now': now.isoformat(),
                'accepted_lines': [{'id': str(line), 'label': str(line)} for line in auth.accepted_line_ids]}

    async def retain_rejection(self, op, encoded, reason):
        """Keep the first definitive pre-write refusal for this reference; a repeat answers not_applied."""
        async with unit_of_work(self.pool) as conn:
            await lock(conn, op)
            existing = await conn.fetchval('SELECT 1 FROM l19_authorized_work_operations WHERE operation_id=$1', op)
            rejected = await conn.fetchrow('SELECT body,reason FROM l19_authorized_work_rejections WHERE operation_id=$1', op)
            if not existing and not rejected:
                await conn.execute('INSERT INTO l19_authorized_work_rejections(operation_id,body,reason) VALUES($1,$2,$3)',
                                   op, encoded, reason)
                return reason
            if rejected and rejected['body'] == encoded:
                return rejected['reason']
        return None

    async def execute(self, command, actor, organization, now):
        encoded = command.model_dump_json()
        op, subject = str(command.operation_id), str(command.subject_id)
        retained = await self.read('fetchrow', 'SELECT body FROM l19_authorized_work_operations WHERE operation_id=$1', op)
        reconcile = retained is not None and command.kind in HOLDS
        try:
            if reconcile:
                if (command.actor_id, command.organization_id) != (actor, organization):
                    raise Rejected('denied')
                current = await self.context(command.subject_id, actor, organization, now)
                if current['watch_id'] != str(command.watch_id):
                    raise Rejected('denied')
                if retained['body'] != encoded:
                    raise Rejected('duplicate_conflict')
            else:
                await self.authority(command, actor, organization, now)
        except Rejected as error:
            if str(error) in DEFINITIVE:
                reason = await self.retain_rejection(op, encoded, str(error))
                if reason is not None:
                    raise Rejected(reason, not_applied=True) from None
            raise
        hold = command.kind in HOLDS
        refusal = None
        async with unit_of_work(self.pool) as conn:
            await lock(conn, op, subject)
            previous = await conn.fetchrow('SELECT body,result FROM l19_authorized_work_operations WHERE operation_id=$1', op)
            if previous:
                if previous['body'] != encoded:
                    raise Rejected('duplicate_conflict')
                result = json.loads(previous['result'])
            else:
                rejected = await conn.fetchrow('SELECT body,reason FROM l19_authorized_work_rejections WHERE operation_id=$1', op)
                if rejected:
                    if rejected['body'] != encoded:
                        raise Rejected('duplicate_conflict')
                    raise Rejected(rejected['reason'], not_applied=True)
                job = await conn.fetchrow('SELECT revision,paused FROM l19_authorized_work_jobs WHERE subject_id=$1', command.subject_id)
                revision = job['revision'] if job else 0
                if not now < command.next_review_at <= now + timedelta(hours=24):
                    refusal = 'review_due'
                elif command.expected_revision != revision:
                    refusal = 'stale'
                elif job and job['paused'] and not hold:
                    refusal = 'paused'
                if refusal:
                    await conn.execute('INSERT INTO l19_authorized_work_rejections(operation_id,body,reason) VALUES($1,$2,$3)',
                                       op, encoded, refusal)
                else:
                    revision += 1
                    state = 'pending' if hold else ('recorded' if command.kind == 'progress' else 'paused')
                    result = dict(schema_version='authorized-work.v1', operation_id=op, subject_id=subject,
                        watch_id=str(command.watch_id), actor_id=str(actor), organization_id=str(organization),
                        expected_revision=command.expected_revision, state=state, revision=revision,
                        pending_reason='orders_hold' if hold else None, next_actor=str(command.next_actor),
                        next_review_at=command.next_review_at.isoformat(), release_eligible=False,
                        recorded_at=now.isoformat(), since=now.isoformat(),
                        escalation_at=(now + timedelta(hours=48)).isoformat(),
                        source_revision=command.source_revision, quote_id=str(command.quote_id),
                        quote_revision=command.quote_revision, policy_revision=command.policy_revision)
                    await conn.execute('''INSERT INTO l19_authorized_work_jobs(subject_id,organization_id,revision,paused)
                        VALUES($1,$2,$3,$4) ON CONFLICT(subject_id) DO UPDATE
                        SET revision=EXCLUDED.revision,paused=EXCLUDED.paused,updated_at=clock_timestamp()''',
                        command.subject_id, organization, revision, hold or command.kind == 'declined_return')
                    await conn.execute('''INSERT INTO l19_authorized_work_operations(operation_id,subject_id,actor_id,
                        organization_id,watch_id,kind,line_ids,source_revision,quote_id,quote_revision,policy_revision,
                        body,result) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)''',
                        command.operation_id, command.subject_id, actor, organization, command.watch_id, command.kind,
                        list(command.line_ids), command.source_revision, command.quote_id, command.quote_revision,
                        command.policy_revision, encoded, json.dumps(result))
        if refusal:
            raise Rejected(refusal, not_applied=True)
        if hold and result['state'] == 'pending' and result['pending_reason'] != 'hold_conflict':
            try:
                raw = await asyncio.wait_for(self.provider.hold(command), 2)
                receipt = self.contract.HoldReceipt.model_validate(raw)
                for name in ('operation_id', 'subject_id', 'watch_id', 'source_revision', 'actor_id', 'organization_id',
                             'quote_id', 'quote_revision', 'policy_revision'):
                    if getattr(receipt, name) != getattr(command, name):
                        raise ValueError('scope')
            except Exception:
                # No answer, a refusal or a malformed receipt never confirms the hold: the job stays pending.
                return result
            result = {**result, 'state': 'paused', 'pending_reason': None, 'hold_revision': receipt.hold_revision}
            async with unit_of_work(self.pool) as conn:
                await lock(conn, op, subject)
                retained = json.loads(await conn.fetchval(
                    'SELECT result FROM l19_authorized_work_operations WHERE operation_id=$1', op))
                if retained['state'] == 'paused':
                    if retained.get('hold_revision') == receipt.hold_revision:
                        return retained
                    result = {**retained, 'state': 'pending', 'pending_reason': 'hold_conflict'}
                elif retained.get('pending_reason') == 'hold_conflict':
                    return retained
                await conn.execute('UPDATE l19_authorized_work_operations SET result=$2::jsonb WHERE operation_id=$1',
                                   op, json.dumps(result))
        return result

    async def lookup(self, operation, actor, organization, now):
        row = await self.read('fetchrow', '''SELECT body,result FROM l19_authorized_work_operations
            WHERE operation_id=$1 AND actor_id=$2 AND organization_id=$3''', operation, actor, organization)
        if not row:
            raise Rejected('denied')
        command = self.contract.Command.model_validate_json(row['body'])
        context = await self.context(command.subject_id, actor, organization, now)
        if context['watch_id'] != str(command.watch_id):
            raise Rejected('denied')
        return json.loads(row['result'])

    async def observations(self, command, actor, organization, now, offset=0):
        auth = await self.authority(command, actor, organization, now)
        return await self._observations(auth, organization, offset)

    async def history(self, subject, actor, organization, now, offset=0):
        auth = await self.scoped(subject, actor, organization, now)
        return await self._observations(auth, organization, offset)

    async def jobs(self, organization, limit, cursor, actor, now):
        """Orders' page of this business's accepted jobs, passed on only when every item has the expected shape.

        A job paused here reads as held, including while Orders has not yet confirmed its hold.
        A job whose work passed its quality check, by the same reading as its quality page, says so."""
        try:
            page = await asyncio.wait_for(self.provider.jobs(organization, limit, cursor), 2)
            items = [{'id': str(UUID(item['id'])), 'watch_id': str(UUID(item['watch_id'])),
                      'order_kind': item['order_kind'], 'payment_state': item['payment_state'], 'custody': item['custody'], 'held': item['held'],
                      'hold_kind': item.get('hold_kind'), 'held_since': item.get('held_since'),
                      'created_at': datetime.fromisoformat(item['created_at']).isoformat(),
                      **{name: str(UUID(item[name])) for name in ('request_id', 'custody_receipt_id') if item.get(name)}} for item in page['items']]
            following = page['next_cursor']
            if (len(items) > limit or not (following is None or isinstance(following, str))
                    or any(type(item['order_kind']) is not str or item['payment_state'] not in PAYMENT or type(item['custody']) is not bool
                           or type(item['held']) is not bool
                           or item['hold_kind'] not in (None, 'consent_withdrawn', 'loss', 'damage', 'material_change')
                           or (item['held_since'] is not None and datetime.fromisoformat(item['held_since']) is None)
                           for item in items)):
                raise ValueError('shape')
            rows = await self.read('fetch', '''SELECT subject_id FROM l19_authorized_work_jobs
                WHERE organization_id=$1 AND paused AND subject_id=ANY($2::uuid[])''', organization, [item['id'] for item in items])
            # Only a job whose latest check passed can stand as passed; its full standing then decides.
            latest = await self.read('fetch', '''SELECT DISTINCT ON (subject_id) subject_id, passed FROM l19_authorized_work_checks
                WHERE organization_id=$1 AND subject_id=ANY($2::uuid[]) ORDER BY subject_id, seq DESC''',
                organization, [item['id'] for item in items])
        except Refused as refusal:
            raise Rejected(refusal.code) from None
        except Exception:
            raise Rejected('unavailable') from None
        paused = {str(row['subject_id']) for row in rows}
        candidates = [str(row['subject_id']) for row in latest if row['passed'] and str(row['subject_id']) not in paused]
        standings = await asyncio.gather(*(self._passed(UUID(subject), actor, organization, now) for subject in candidates))
        passed = {subject for subject, done in zip(candidates, standings) if done}
        return {'items': [{**item, 'held': item['held'] or item['id'] in paused, **({'quality_passed': True} if item['id'] in passed else {})}
                          for item in items], 'next_cursor': following}

    async def _passed(self, subject, actor, organization, now):
        """Whether a job's work stands passed; a job Orders cannot answer for in time is not marked."""
        try:
            return (await self.quality(subject, actor, organization, now, False))['status'] == 'passed'
        except Exception:
            return False

    async def steps(self, subject):
        """What a job's customer sees: each recorded step and when it was noted, never the business's notes."""
        rows = await self.read('fetch', '''SELECT body FROM l19_authorized_work_operations
            WHERE subject_id=$1 ORDER BY seq DESC LIMIT 50''', subject)
        paused = await self.read('fetchval', 'SELECT paused FROM l19_authorized_work_jobs WHERE subject_id=$1', subject)
        commands = [self.contract.Command.model_validate_json(row['body']) for row in reversed(rows)]
        return {'subject_id': str(subject), 'paused': bool(paused),
                'items': [{'kind': command.kind, 'noted_at': command.observed_at.isoformat()} for command in commands]}

    async def _observations(self, command, organization, offset):
        if type(offset) is not int or offset < 0:
            raise Rejected('invalid_page')
        values = (command.subject_id, organization, command.watch_id)
        async with self.pool.acquire(timeout=2) as conn:
            total = await conn.fetchval('''SELECT count(*) FROM l19_authorized_work_operations
                WHERE subject_id=$1 AND organization_id=$2 AND watch_id=$3''', *values)
            offset = min(offset, total)
            rows = await conn.fetch('''SELECT body FROM l19_authorized_work_operations
                WHERE subject_id=$1 AND organization_id=$2 AND watch_id=$3 ORDER BY seq LIMIT 50 OFFSET $4''',
                *values, offset)
            completed = await conn.fetchval(COMPLETED, *values, *(getattr(command, name) for name in PRICE))
        bodies = [json.loads(row['body']) for row in rows]
        return dict(items=bodies, total=total, next_offset=offset + 50 if offset + 50 < total else None,
                    complete=set(command.required_line_ids) <= set(completed), release_eligible=False)

    async def quality(self, subject, actor, organization, now, may_record):
        """Where a job stands on its quality check, as the signed-in member may see and change it."""
        auth = await self.scoped(subject, actor, organization, now)
        async with self.pool.acquire(timeout=2) as conn:
            return await self._standing(conn, auth, actor, organization, may_record)

    async def check(self, subject, body, actor, organization, now):
        """Record one check by a member who did none of the work. A failed finding reopens the job.

        A refused check writes nothing. The answer to an already stored check is its job's current standing."""
        encoded, entry = body.model_dump_json(), (subject, actor, organization)
        stored = '''SELECT subject_id,actor_id,organization_id,body FROM l19_authorized_work_checks
            WHERE operation_id=$1'''
        previous = await self.read('fetchrow', stored, body.operation_id)
        if previous:
            if tuple(previous.values()) != (*entry, encoded):
                raise Rejected('duplicate_conflict')
            return await self.quality(subject, actor, organization, now, True)
        # Orders judges it as work, so its incident holds and the permission to work on jobs both apply.
        auth = await self.current(self.provider.inspect(subject, actor, organization, now))
        if (auth.subject_id, auth.actor_id, auth.organization_id) != entry or auth.state == 'denied':
            raise Rejected('denied')
        if auth.valid_until <= now:
            raise Rejected('expired')
        async with unit_of_work(self.pool) as conn:
            await lock(conn, str(body.operation_id), str(subject))
            previous = await conn.fetchrow(stored, body.operation_id)
            if previous:
                if tuple(previous.values()) != (*entry, encoded):
                    raise Rejected('duplicate_conflict')
            else:
                standing = await self._standing(conn, auth, actor, organization, True)
                refusal = standing['blocked'] or ('stale' if body.expected_revision != standing['revision'] else None)
                if refusal:
                    raise Rejected(refusal, not_applied=True)
                passed = all(test.passed for test in body.tests) and all(getattr(body, name).passed for name in FINDINGS)
                await conn.execute('''INSERT INTO l19_authorized_work_checks(operation_id,subject_id,actor_id,
                    organization_id,watch_id,after_seq,source_revision,quote_id,quote_revision,policy_revision,passed,body)
                    SELECT $1,$2,$3,$4,$5,max(seq),$6,$7,$8,$9,$10,$11 FROM l19_authorized_work_operations
                    WHERE subject_id=$2''', body.operation_id, *entry, auth.watch_id,
                    *(getattr(auth, name) for name in PRICE), passed, encoded)
                await conn.execute('''UPDATE l19_authorized_work_jobs SET revision=revision+1,
                    updated_at=clock_timestamp() WHERE subject_id=$1''', subject)
            return await self._standing(conn, auth, actor, organization, True)

    async def _standing(self, conn, auth, actor, organization, may_record):
        values = (auth.subject_id, organization, auth.watch_id)
        # The revision is read first: anything recorded after it makes a check built on this answer stale.
        job = await conn.fetchrow('SELECT revision,paused FROM l19_authorized_work_jobs WHERE subject_id=$1',
                                  auth.subject_id)
        checks = await conn.fetch('''SELECT actor_id,after_seq,source_revision,quote_id,quote_revision,
            policy_revision,passed,body,created_at FROM l19_authorized_work_checks
            WHERE subject_id=$1 AND organization_id=$2 AND watch_id=$3 ORDER BY seq DESC LIMIT 20''', *values)
        work = await conn.fetch('''SELECT seq,actor_id,body FROM l19_authorized_work_operations
            WHERE subject_id=$1 AND organization_id=$2 AND watch_id=$3 AND kind='progress' ORDER BY seq''', *values)
        completed = await conn.fetchval(COMPLETED, *values, *(getattr(auth, name) for name in PRICE))
        complete = bool(work) and set(auth.required_line_ids) <= set(completed)
        paused = bool(job and job['paused'])
        latest = checks[0] if checks else None
        if paused:
            status = 'paused'
        elif not complete:
            status = 'reopened' if latest and not latest['passed'] else 'work_open'
        elif (latest and latest['passed'] and work[-1]['seq'] <= latest['after_seq']
              and all(latest[name] == getattr(auth, name) for name in PRICE)):
            status = 'passed'
        else:
            status = 'awaiting_check'
        blocked = ('read_only' if not may_record else 'paused' if paused else
                   'unpaid' if auth.state != 'authorized' or auth.payment_state != 'paid_held' else
                   'work_not_complete' if not complete else
                   'already_passed' if status == 'passed' else
                   'own_work' if any(row['actor_id'] == actor for row in work) else None)
        returned = [part for row in work for part in json.loads(row['body'])['parts']
                    if part['disposition'] in ('removed_return', 'unused_return')]
        records = []
        for row in checks:
            entry = json.loads(row['body'])
            records.append({'checked_at': row['created_at'].isoformat(), 'by_you': row['actor_id'] == actor,
                            'passed': row['passed'], **{name: entry[name] for name in ('tests', *FINDINGS)}})
        return {'subject_id': str(auth.subject_id), 'status': status, 'blocked': blocked,
                'revision': job['revision'] if job else 0,
                'return_parts': [{name: part[name] for name in ('reference', 'quantity', 'disposition')}
                                 for part in returned],
                'checks': records}
