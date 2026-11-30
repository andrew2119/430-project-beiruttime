"""The authorized work store over real PostgreSQL, with a fixture provider standing in for Orders."""
import importlib.util
import json
from datetime import timedelta
from pathlib import Path
import pytest
import pytest_asyncio
from bt_runtime.app import db

ROOT = Path(__file__).resolve().parents[4]
MODULES = ROOT / 'services/service-operations/modules'


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


c = load('work_v1', 'packages/contracts-service/authorized-work/v1.py')
f = load('work_fixture', 'packages/contracts-service/authorized-work/fixtures.py')
s = load('work_store', 'services/service-operations/modules/authorized-work/store.py')
OPERATIONS, REJECTIONS = 'l19_authorized_work_operations', 'l19_authorized_work_rejections'
CHECKS = 'l19_authorized_work_checks'


class Provider:
    def __init__(self):
        self.auth = f.authority()
        self.timeout = False
        self.refusal = None
        self.holds = []

    async def authorize(self, *args):
        return self.auth

    async def context(self, *args):
        return self.auth

    async def inspect(self, *args):
        if self.refusal:
            raise s.Refused(self.refusal)
        return self.auth

    async def hold(self, body):
        self.holds.append(body.operation_id)
        if self.timeout:
            raise TimeoutError()
        return dict(operation_id=body.operation_id, subject_id=body.subject_id, watch_id=body.watch_id,
            source_revision=body.source_revision, actor_id=body.actor_id, organization_id=body.organization_id,
            quote_id=body.quote_id, quote_revision=body.quote_revision, policy_revision=body.policy_revision,
            state='held', work_held=True, handover_held=True, payout_held=True, invalidates_quality=True,
            hold_revision=2)


class Work:
    def __init__(self, url):
        self.url = url
        self.provider = Provider()
        self.body = c.Command(**f.command())

    async def open(self):
        self.pool = await db.create_pool(self.url)
        self.store = s.Store(self.pool, self.provider, c)

    async def restart(self):
        # A new pool and store: nothing survives but what PostgreSQL retained.
        await self.pool.close()
        await self.open()

    async def run_command(self, body=None, now=None):
        return await self.store.execute(body or self.body, f.identity(4), f.identity(5), now or f.NOW)

    def change(self, **changes):
        return c.Command(**{**f.command(), **changes})

    async def count(self, table):
        async with self.pool.acquire() as conn:
            return await conn.fetchval(f'SELECT count(*) FROM {table}')


@pytest_asyncio.fixture
async def work(database_url, database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    value = Work(database_url)
    await value.open()
    yield value
    await value.pool.close()


@pytest.mark.asyncio
async def test_actual_work_readings_parts_and_duplicate(work):
    body = work.change(parts=[dict(line_id=f.identity(7), reference='Synthetic part', quantity=1, disposition='installed')])
    result = await work.run_command(body)
    assert result['state'] == 'recorded'
    assert result == await work.run_command(body)
    history = await work.store.observations(body, f.identity(4), f.identity(5), f.NOW)
    assert history['total'] == 1
    assert history['complete']
    assert not history['release_eligible']
    assert history['items'][0]['readings'][0]['seconds_per_day'] == 12


@pytest.mark.asyncio
async def test_current_denied_duplicate_and_read(work):
    await work.run_command()
    work.provider.auth['state'] = 'denied'
    with pytest.raises(s.Rejected, match='denied'):
        await work.run_command()
    with pytest.raises(s.Rejected, match='denied'):
        await work.store.lookup(work.body.operation_id, f.identity(4), f.identity(5), f.NOW)


@pytest.mark.asyncio
async def test_wrong_organization_actor_and_source(work):
    for field in ('organization_id', 'actor_id', 'source_revision', 'watch_id', 'quote_revision', 'policy_revision', 'next_actor'):
        value = 2 if field.endswith('revision') else f.identity(99)
        with pytest.raises(s.Rejected):
            await work.run_command(work.change(**{field: value}))
    assert await work.count(OPERATIONS) == 0


@pytest.mark.asyncio
async def test_stale_and_conflicting_duplicate(work):
    await work.run_command()
    with pytest.raises(s.Rejected, match='duplicate_conflict'):
        await work.run_command(work.change(note='Changed'))
    with pytest.raises(s.Rejected, match='stale'):
        await work.run_command(work.change(operation_id=f.identity(88)))


@pytest.mark.asyncio
async def test_incident_after_work_pending_restart_and_hold(work):
    await work.run_command()
    incident = work.change(operation_id=f.identity(8), expected_revision=1, kind='damage', line_ids=[], readings=[])
    work.provider.timeout = True
    result = await work.run_command(incident)
    assert result['state'] == 'pending'
    await work.restart()
    assert (await work.store.lookup(incident.operation_id, f.identity(4), f.identity(5), f.NOW))['state'] == 'pending'
    with pytest.raises(s.Rejected, match='paused'):
        await work.run_command(work.change(operation_id=f.identity(9), expected_revision=2))
    work.provider.timeout = False
    result = await work.run_command(incident)
    assert result['state'] == 'paused'
    assert result['hold_revision'] == 2
    assert not result['release_eligible']
    assert work.provider.holds == [incident.operation_id, incident.operation_id]
    assert (await work.store.observations(incident, f.identity(4), f.identity(5), f.NOW))['total'] == 2


@pytest.mark.asyncio
async def test_unaccepted_line_unpaid_and_declined_return(work):
    with pytest.raises(s.Rejected, match='unaccepted_line'):
        await work.run_command(work.change(line_ids=[f.identity(99)]))
    work.provider.auth['payment_state'] = 'unpaid'
    with pytest.raises(s.Rejected, match='^unpaid$'):
        await work.run_command()
    work.provider.auth['state'] = 'declined'
    result = await work.run_command(work.change(operation_id=f.identity(40), kind='declined_return', line_ids=[], readings=[]))
    assert result['state'] == 'paused'


@pytest.mark.asyncio
async def test_authority_before_equal_after(work):
    deadline = work.provider.auth['valid_until']
    for delta, allowed in [(-1, True), (0, False), (1, False)]:
        now = deadline + timedelta(seconds=delta)
        if allowed:
            await work.store.authority(work.body, f.identity(4), f.identity(5), now)
        else:
            with pytest.raises(s.Rejected, match='expired'):
                await work.store.authority(work.body, f.identity(4), f.identity(5), now)


@pytest.mark.asyncio
async def test_followup_boundary_and_future(work):
    for delta, allowed in [(-1, False), (0, False), (1, True)]:
        body = work.change(operation_id=f.identity(30 + delta), next_review_at=f.NOW + timedelta(seconds=delta))
        if allowed:
            await work.run_command(body)
        else:
            with pytest.raises(s.Rejected, match='review_due'):
                await work.run_command(body)
    with pytest.raises(s.Rejected, match='future_observation'):
        await work.run_command(work.change(observed_at=f.NOW + timedelta(seconds=1)))


@pytest.mark.asyncio
async def test_malformed_hold_never_confirms(work):
    async def wrong(body):
        return {'state': 'held'}
    work.provider.hold = wrong
    result = await work.run_command(work.change(kind='loss', line_ids=[], readings=[]))
    assert result['state'] == 'pending'


def test_command_bounds():
    for changes in [dict(note='x' * 2001), dict(parts=[dict(line_id=f.identity(7), reference='x', quantity=True, disposition='installed')]),
                    dict(expected_revision=True)]:
        with pytest.raises(ValueError):
            c.Command(**{**f.command(), **changes})


@pytest.mark.asyncio
async def test_waiting_and_current_scope_completeness(work):
    waiting = work.change(kind='waiting_parts', line_ids=[], readings=[])
    await work.run_command(waiting)
    await work.run_command(work.change(operation_id=f.identity(21), expected_revision=1))
    work.provider.auth['source_revision'] = 2
    body = work.change(source_revision=2)
    history = await work.store.observations(body, f.identity(4), f.identity(5), f.NOW)
    assert not history['complete']
    assert history['total'] == 2


@pytest.mark.asyncio
async def test_history_uses_current_watch_partition(work):
    await work.run_command()
    work.provider.auth['watch_id'] = f.identity(90)
    with pytest.raises(s.Rejected, match='denied'):
        await work.store.lookup(work.body.operation_id, f.identity(4), f.identity(5), f.NOW)
    history = await work.store.history(work.body.subject_id, f.identity(4), f.identity(5), f.NOW)
    assert history['items'] == []
    assert history['total'] == 0
    assert history['next_offset'] is None
    assert not history['complete']
    current = work.change(operation_id=f.identity(91), watch_id=f.identity(90), expected_revision=1)
    await work.run_command(current)
    history = await work.store.history(work.body.subject_id, f.identity(4), f.identity(5), f.NOW)
    assert history['total'] == 1
    assert [row['operation_id'] for row in history['items']] == [str(current.operation_id)]
    assert history['complete']
    assert history['next_offset'] is None


@pytest.mark.asyncio
async def test_real_pagination_thousand_rows(work):
    for n in range(1000):
        await work.run_command(work.change(operation_id=f.identity(100 + n), expected_revision=n))
    history = await work.store.history(work.body.subject_id, f.identity(4), f.identity(5), f.NOW, 950)
    assert history['total'] == 1000
    assert len(history['items']) == 50
    assert history['next_offset'] is None
    assert len({row['operation_id'] for row in history['items']}) == 50


@pytest.mark.asyncio
async def test_history_pages_past_ten_thousand(work):
    # Synthetic retained rows exercise pagination, not connected execution.
    rows = []
    for n in range(10051):
        body = work.change(operation_id=f.identity(100 + n), expected_revision=n)
        rows.append((body.operation_id, body.subject_id, body.actor_id, body.organization_id, body.watch_id, body.kind,
                     list(body.line_ids), body.source_revision, body.quote_id, body.quote_revision, body.policy_revision,
                     body.model_dump_json(), '{}'))
    async with work.pool.acquire() as conn:
        await conn.executemany(f'''INSERT INTO {OPERATIONS}(operation_id,subject_id,actor_id,organization_id,watch_id,kind,
            line_ids,source_revision,quote_id,quote_revision,policy_revision,body,result)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)''', rows)
    page = await work.store.history(work.body.subject_id, f.identity(4), f.identity(5), f.NOW, 10000)
    assert page['total'] == 10051
    assert len(page['items']) == 50
    assert page['next_offset'] == 10050
    last = await work.store.history(work.body.subject_id, f.identity(4), f.identity(5), f.NOW, page['next_offset'])
    assert last['total'] == 10051
    assert [row['operation_id'] for row in last['items']] == [str(f.identity(10150))]
    assert last['next_offset'] is None
    beyond = await work.store.history(work.body.subject_id, f.identity(4), f.identity(5), f.NOW, 10**100)
    assert beyond['items'] == []
    assert beyond['next_offset'] is None
    for offset in (-1, True, 1.5):
        with pytest.raises(s.Rejected, match='invalid_page'):
            await work.store.history(work.body.subject_id, f.identity(4), f.identity(5), f.NOW, offset)


def test_strict_producer_boolean():
    with pytest.raises(ValueError):
        c.Authority(**{**f.authority(), 'custody_current': 1})


@pytest.mark.asyncio
async def test_responsible_person_rejection_is_durable_and_correctable(work):
    wrong = work.change(next_actor=f.identity(99))
    for restart in (False, True):
        if restart:
            await work.restart()
        with pytest.raises(s.Rejected) as failure:
            await work.run_command(wrong)
        assert str(failure.value) == 'responsible_actor'
        assert failure.value.not_applied
    assert await work.count(OPERATIONS) == 0
    assert await work.count(REJECTIONS) == 1
    with pytest.raises(s.Rejected, match='duplicate_conflict'):
        await work.run_command()
    corrected = work.change(operation_id=f.identity(91))
    assert (await work.run_command(corrected))['state'] == 'recorded'


@pytest.mark.asyncio
async def test_declined_custodian_incidents_use_current_read_permission(work):
    work.provider.auth.update(state='declined', payment_state='unpaid')
    async def execution_denied(*args):
        raise PermissionError()
    work.provider.authorize = execution_denied
    for index, kind in enumerate(('loss', 'damage')):
        body = work.change(operation_id=f.identity(3000 + index), expected_revision=index, kind=kind, line_ids=[], readings=[])
        result = await work.run_command(body)
        assert result['state'] == 'paused'
        assert result['hold_revision'] == 2
        assert not result['release_eligible']
    assert len(work.provider.holds) == 2
    with pytest.raises(s.Rejected, match='unavailable'):
        await work.run_command(work.change(operation_id=f.identity(3010), expected_revision=2))


@pytest.mark.asyncio
async def test_pending_payment_incidents_reconcile_after_restart(work):
    work.provider.auth['payment_state'] = 'pending'
    with pytest.raises(s.Rejected, match='^unpaid$'):
        await work.run_command()
    for index, kind in enumerate(('loss', 'damage')):
        body = work.change(operation_id=f.identity(4000 + index), expected_revision=index, kind=kind, line_ids=[], readings=[])
        work.provider.timeout = True
        result = await work.run_command(body)
        assert result['state'] == 'pending'
        await work.restart()
        assert await work.store.lookup(body.operation_id, f.identity(4), f.identity(5), f.NOW) == result
        work.provider.timeout = False
        held = await work.run_command(body)
        assert held['state'] == 'paused'
        assert held['hold_revision'] == 2
        assert not held['release_eligible']
        assert await work.run_command(body) == held
    assert work.provider.holds == [f.identity(4000), f.identity(4000), f.identity(4001), f.identity(4001)]
    with pytest.raises(s.Rejected, match='^unpaid$'):
        await work.run_command(work.change(operation_id=f.identity(4010), expected_revision=2))
    assert await work.count(OPERATIONS) == 2


@pytest.mark.asyncio
async def test_custody_incidents_fail_closed_on_current_scope(work):
    for changes in ({'state': 'denied'}, {'custody_current': False}, {'organization_id': f.identity(99)},
                    {'watch_id': f.identity(99)}, {'valid_until': f.NOW}):
        work.provider.auth = {**f.authority(), **changes}
        with pytest.raises(s.Rejected):
            await work.run_command(work.change(kind='loss', line_ids=[], readings=[]))
    assert work.provider.holds == []
    assert await work.count(OPERATIONS) == 0


@pytest.mark.asyncio
async def test_retained_incident_reconciles_after_revision_changes(work):
    for index, kind in enumerate(('loss', 'damage', 'material_change')):
        work.provider.auth = f.authority()
        body = work.change(operation_id=f.identity(5000 + index), expected_revision=index, kind=kind, line_ids=[], readings=[])
        work.provider.timeout = True
        pending = await work.run_command(body)
        await work.restart()
        work.provider.auth.update(source_revision=2, quote_id=f.identity(90), quote_revision=3, policy_revision=4)
        work.provider.timeout = False
        work.provider.auth['state'] = 'denied'
        with pytest.raises(s.Rejected, match='denied'):
            await work.run_command(body)
        assert len(work.provider.holds) == index * 2 + 1
        work.provider.auth['state'] = 'authorized'
        with pytest.raises(s.Rejected, match='duplicate_conflict'):
            await work.run_command(c.Command(**{**body.model_dump(), 'note': 'Changed'}))
        held = await work.run_command(body)
        assert held['state'] == 'paused'
        assert held['revision'] == pending['revision']
        assert held['source_revision'] == 1
        assert held['quote_id'] == str(body.quote_id)
        assert await work.run_command(body) == held
        assert work.provider.holds[-2:] == [body.operation_id] * 2


@pytest.mark.asyncio
async def test_lost_progress_response_lookup_after_source_changes(work):
    recorded = await work.run_command()
    work.provider.auth['source_revision'] = 2
    await work.restart()
    with pytest.raises(s.Rejected) as failure:
        await work.run_command()
    assert str(failure.value) == 'stale'
    assert not failure.value.not_applied
    recovered = await work.store.lookup(work.body.operation_id, f.identity(4), f.identity(5), f.NOW)
    assert recovered == recorded
    assert await work.count(OPERATIONS) == 1


@pytest.mark.asyncio
async def test_paused_progress_rejection_survives_restart_and_allows_incident(work):
    damage = work.change(kind='damage', line_ids=[], readings=[])
    await work.run_command(damage)
    progress = work.change(operation_id=f.identity(6000), expected_revision=1)
    for restart in (False, True):
        if restart:
            await work.restart()
        with pytest.raises(s.Rejected) as failure:
            await work.run_command(progress)
        assert str(failure.value) == 'paused'
        assert failure.value.not_applied
    with pytest.raises(s.Rejected, match='duplicate_conflict'):
        await work.run_command(c.Command(**{**progress.model_dump(), 'kind': 'loss', 'line_ids': [], 'readings': []}))
    incident = work.change(operation_id=f.identity(6001), expected_revision=1, kind='loss', line_ids=[], readings=[])
    assert (await work.run_command(incident))['state'] == 'paused'
    assert await work.count(REJECTIONS) == 1
    assert await work.count(OPERATIONS) == 2


@pytest.mark.asyncio
async def test_orders_work_held_is_a_durable_paused_rejection(work):
    async def held(*args):
        raise s.Refused('paused')
    work.provider.authorize = held
    for restart in (False, True):
        if restart:
            await work.restart()
            work.provider.authorize = held
        with pytest.raises(s.Rejected) as failure:
            await work.run_command()
        assert str(failure.value) == 'paused'
        assert failure.value.not_applied
    assert await work.count(OPERATIONS) == 0
    assert await work.count(REJECTIONS) == 1


@pytest.mark.asyncio
async def test_delayed_preparation_preserves_actual_reading_times_and_retry(work):
    loaded = await work.store.context(work.body.subject_id, f.identity(4), f.identity(5), f.NOW)
    now = f.NOW + timedelta(minutes=70)
    fresh = await work.store.context(work.body.subject_id, f.identity(4), f.identity(5), now)
    assert loaded['server_now'] != fresh['server_now']
    body = work.change(observed_at=now, next_review_at=now + timedelta(hours=1), readings=[
        dict(phase='before', observed_at=f.NOW + timedelta(minutes=30), seconds_per_day=12, method='Synthetic timing instrument'),
        dict(phase='after', observed_at=f.NOW + timedelta(minutes=65), seconds_per_day=2, method='Synthetic timing instrument')])
    result = await work.run_command(body, now)
    assert result['state'] == 'recorded'
    await work.restart()
    assert await work.run_command(body, now + timedelta(minutes=5)) == result
    history = await work.store.history(body.subject_id, f.identity(4), f.identity(5), now)
    assert history['items'][0] == json.loads(body.model_dump_json())
    assert result['next_review_at'] == (now + timedelta(hours=1)).isoformat()


WORKER, CHECKER = f.identity(4), f.identity(8001)


def finding(passed=True, note='Synthetic finding'):
    return dict(note=note, passed=passed)


def quality_check(number, revision, **changes):
    return c.QualityCheck(**dict(schema_version='authorized-work.v1', operation_id=f.identity(number),
        expected_revision=revision, tests=[dict(name='Synthetic test', result='Synthetic result', passed=True)],
        condition=finding(), fit=finding(), returned_parts=finding()) | changes)


async def recorded(work, number, revision, line=7, parts=()):
    work.provider.auth['actor_id'] = WORKER
    await work.run_command(work.change(operation_id=f.identity(number), expected_revision=revision,
        line_ids=[f.identity(line)], parts=[dict(line_id=f.identity(line), reference=name, quantity=1,
        disposition=disposition) for name, disposition in parts], readings=[]))


async def standing(work, actor=CHECKER, may_record=True):
    work.provider.auth['actor_id'] = actor
    return await work.store.quality(f.identity(2), actor, f.identity(5), f.NOW, may_record)


async def checked(work, entry, actor=CHECKER):
    work.provider.auth['actor_id'] = actor
    return await work.store.check(f.identity(2), entry, actor, f.identity(5), f.NOW)


async def refused(work, entry, code, actor=CHECKER):
    before = await work.count(CHECKS)
    with pytest.raises(s.Rejected, match=code) as error:
        await checked(work, entry, actor)
    assert await work.count(CHECKS) == before
    return error.value


@pytest.mark.asyncio
async def test_a_failed_check_reopens_the_job_until_the_work_is_recorded_again(work):
    work.provider.auth.update(accepted_line_ids=[f.identity(7), f.identity(70)],
                              required_line_ids=[f.identity(7), f.identity(70)])
    assert (await standing(work))['status'] == 'work_open'
    await recorded(work, 11, 0, parts=[('Old gasket', 'removed_return'), ('New gasket', 'installed')])
    assert (await standing(work))['blocked'] == 'work_not_complete'
    assert (await refused(work, quality_check(20, 1), 'work_not_complete')).not_applied
    await recorded(work, 12, 1, line=70, parts=[('Spare spring', 'unused_return')])
    ready = await standing(work)
    assert (ready['status'], ready['blocked'], ready['revision']) == ('awaiting_check', None, 2)
    assert [part['reference'] for part in ready['return_parts']] == ['Old gasket', 'Spare spring']
    assert (await standing(work, WORKER))['blocked'] == 'own_work'
    assert (await standing(work, may_record=False))['blocked'] == 'read_only'
    await refused(work, quality_check(20, 2), 'own_work', actor=WORKER)
    await refused(work, quality_check(20, 1), 'stale')

    failure = quality_check(21, 2, fit=finding(False, 'Crown sits proud'))
    failed = await checked(work, failure)
    assert (failed['status'], failed['revision']) == ('reopened', 3)
    assert failed['checks'][0]['passed'] is False and failed['checks'][0]['by_you'] is True
    assert failed['checks'][0]['fit'] == finding(False, 'Crown sits proud')
    assert (await standing(work, WORKER))['checks'][0]['by_you'] is False
    work.provider.auth['actor_id'] = WORKER
    history = await work.store.history(f.identity(2), WORKER, f.identity(5), f.NOW)
    assert history['total'] == 2 and history['complete'] is False
    await refused(work, quality_check(22, 3), 'work_not_complete')

    await recorded(work, 13, 3)
    assert (await standing(work))['status'] == 'reopened'
    await recorded(work, 14, 4, line=70)
    assert (await standing(work))['status'] == 'awaiting_check'
    passing = quality_check(23, 5)
    passed = await checked(work, passing)
    assert (passed['status'], passed['revision']) == ('passed', 6)
    assert [row['passed'] for row in passed['checks']] == [True, False]

    # A resend answers with the job as it stands, even once Orders would refuse new work.
    work.provider.refusal = 'paused'
    assert await checked(work, passing) == passed
    await refused(work, quality_check(24, 6), 'paused')
    work.provider.refusal = None
    await refused(work, quality_check(23, 5, condition=finding(note='Changed')), 'duplicate_conflict')
    await refused(work, passing, 'duplicate_conflict', actor=f.identity(8002))
    assert await work.count(CHECKS) == 2
    await recorded(work, 15, 6)
    assert (await standing(work))['status'] == 'awaiting_check'


@pytest.mark.asyncio
async def test_a_check_waits_for_held_payment_and_for_a_job_that_is_not_paused(work):
    await recorded(work, 11, 0)
    work.provider.auth['payment_state'] = 'pending'
    assert (await standing(work))['blocked'] == 'unpaid'
    await refused(work, quality_check(20, 1), 'unpaid')
    work.provider.auth['payment_state'] = 'paid_held'
    work.provider.auth['actor_id'] = WORKER
    await work.run_command(work.change(operation_id=f.identity(12), expected_revision=1, kind='damage', line_ids=[],
                                       readings=[]))
    paused = await standing(work)
    assert (paused['status'], paused['blocked']) == ('paused', 'paused')
    await refused(work, quality_check(20, 2), 'paused')
