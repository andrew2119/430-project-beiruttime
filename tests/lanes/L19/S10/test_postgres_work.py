"""Native storage and receipt recovery for authorized observations."""
import asyncio
from pathlib import Path
import asyncpg
import pytest
from service_app.modules import discover
from bt_runtime.app.db import create_pool, migrate
from bt_contracts.service.authorized_work import v1, fixtures

MODULES = Path('/app/modules')
if not MODULES.is_dir():
    MODULES = Path(__file__).resolve().parents[4] / 'services/service-operations/modules'


@pytest.mark.asyncio
async def test_committed_retry_prevents_not_applied_confirmation(monkeypatch):
    import sys
    from contextlib import asynccontextmanager

    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    store_type = module.load('postgres.py:Store')
    rejected = module.load('store.py:Rejected')
    command = v1.Command(**fixtures.command())
    store = store_type(None, None)
    operation_locked = False

    async def reject(*args):
        raise rejected('stale', not_applied=True)

    class Transaction:
        async def execute(self, query, operation_id):
            nonlocal operation_locked
            assert 'pg_advisory_xact_lock' in query
            assert operation_id == str(command.operation_id)
            operation_locked = True

        async def fetchval(self, query, operation_id):
            assert operation_locked
            assert 'authorized_work_operations' in query
            assert operation_id == command.operation_id
            return True

    @asynccontextmanager
    async def transaction(pool, *, lock_key):
        yield Transaction()

    monkeypatch.setattr(store, '_execute', reject)
    monkeypatch.setattr(sys.modules[store_type.__module__], 'unit_of_work', transaction)
    with pytest.raises(rejected, match='duplicate_conflict') as failure:
        await store.execute(command, command.actor_id, command.organization_id, fixtures.NOW)
    assert failure.value.not_applied is False


@pytest.mark.asyncio
async def test_observation_receipt_outbox_and_scope_fence(database_url, database_owner_url):
    modules = MODULES
    await migrate(database_owner_url, modules)
    module = next(item for item in discover(modules) if item.id == 'L19.authorized-work')
    deliveries = []

    class Provider:
        async def authorize(self, *args):
            return fixtures.authority()

        context = authorize

        async def receipt_access(self, subject, actor, organization, watch):
            return (subject, actor, organization, watch) == tuple(
                fixtures.command()[field] for field in
                ('subject_id', 'actor_id', 'organization_id', 'watch_id'))

        async def history_watch(self, subject, actor, organization):
            watch = fixtures.command()['watch_id']
            if await self.receipt_access(subject, actor, organization, watch):
                return watch
            return None

        async def hold(self, command):
            deliveries.append(command)
            if len(deliveries) < 3:
                raise TimeoutError()
            fields = ('operation_id', 'subject_id', 'actor_id', 'organization_id', 'watch_id',
                      'scope_revision', 'assignment_revision', 'source_revision',
                      'quote_id', 'quote_revision', 'policy_revision')
            return {**{field: getattr(command, field) for field in fields},
                    'state': 'held', 'work_held': True, 'handover_held': True, 'payout_held': True,
                    'invalidates_quality': True, 'hold_revision': 2}

    pool = await create_pool(database_url)
    store = module.load('postgres.py:Store')(pool, Provider())
    command = v1.Command(**fixtures.command())
    try:
        receipt = await store.execute(command, command.actor_id, command.organization_id, fixtures.NOW)
        assert receipt['state'] == 'recorded'
        assert receipt['missing_observation_line_ids'] == list(map(str, command.line_ids))
        assert await store.execute(command, command.actor_id, command.organization_id, fixtures.NOW) == receipt
        current = await store.history(command.subject_id, command.actor_id, command.organization_id, fixtures.NOW)
        assert current['items'][0]['readings'][0]['seconds_per_day'] == 12
        assert current['release_eligible'] is False
        summary = await store.history(command.subject_id, command.actor_id, command.organization_id,
                                      fixtures.NOW, summary=True)
        assert summary['completed_line_ids'] == list(map(str, command.line_ids))
        assert summary['complete'] is False
        assert summary['observation_digests'] == {}
        assert summary['missing_observation_line_ids'] == list(map(str, command.line_ids))
        changed = command.model_copy(update={'assignment_revision':2})
        with pytest.raises(module.load('store.py:Rejected')):
            await store.execute(changed, command.actor_id, command.organization_id, fixtures.NOW)
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT count(*) FROM authorized_work_outbox') == 1
        incident = command.model_copy(update={'operation_id': fixtures.identity(99),
            'expected_revision': 1, 'kind': 'loss', 'line_ids': [], 'readings': [], 'parts': []})
        pending = await store.execute(incident, command.actor_id, command.organization_id, fixtures.NOW)
        assert pending['state'] == 'pending'
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT acknowledged_at FROM authorized_work_outbox WHERE operation=$1',
                                     incident.operation_id) is None
        store = module.load('postgres.py:Store')(pool, Provider())
        current = await store.history(command.subject_id, command.actor_id, command.organization_id,
                                      fixtures.NOW, summary=True)
        assert current['paused'] is True
        assert current['state'] == 'paused'
        assert current['complete'] is False
        assert current['completed_line_ids'] == list(map(str, command.line_ids))
        assert await store.execute(incident, command.actor_id, command.organization_id, fixtures.NOW) == pending
        confirmed = await store.execute(incident, command.actor_id, command.organization_id, fixtures.NOW)
        assert (confirmed['state'], confirmed['hold_revision']) == ('paused', 2)
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT acknowledged_at FROM authorized_work_outbox WHERE operation=$1',
                                     incident.operation_id) == fixtures.NOW
            retained = await tx.fetchval(
                'SELECT receipt FROM authorized_work_hold_receipts WHERE operation=$1',
                incident.operation_id)
            hold = v1.HoldReceipt.model_validate_json(retained)
            assert (hold.operation_id, hold.subject_id, hold.hold_revision) == (
                incident.operation_id, incident.subject_id, confirmed['hold_revision'])
            assert hold.handover_held and hold.payout_held and hold.invalidates_quality
        assert await store.execute(incident, command.actor_id, command.organization_id, fixtures.NOW) == confirmed
        assert deliveries == [incident] * 3
        assert await store.lookup(incident.operation_id, command.actor_id, command.organization_id,
                                  fixtures.NOW) == confirmed
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_observation_transport_forwards_and_bounds_offset(monkeypatch):
    from types import SimpleNamespace
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    import sys
    modules = MODULES
    module = next(item for item in discover(modules) if item.id == 'L19.authorized-work')
    router = module.load('transport.py:router')
    transport = sys.modules[module.load('transport.py:history').__module__]
    seen = []

    async def call(request, actor, method, *args, **kwargs):
        seen.append(kwargs['offset'])
        return {'items': [kwargs['offset']], 'next_offset': None}

    monkeypatch.setattr(transport, 'call', call)
    app = FastAPI()
    app.include_router(router)
    async def identity():
        return SimpleNamespace()

    app.dependency_overrides[transport.records_principal] = identity
    subject = fixtures.identity(2)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        path = f'/internal/v1/authorized-work/subjects/{subject}/observations'
        assert (await client.get(path + '?offset=50')).json()['items'] == [50]
        assert (await client.get(path + '?offset=10050')).json()['items'] == [10050]
        for offset in ('-1', 'invalid'):
            assert (await client.get(path + '?offset=' + offset)).status_code == 422
    assert seen == [50, 10050]


@pytest.mark.asyncio
async def test_history_denial_does_not_query_private_observations():
    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    command = v1.Command(**fixtures.command())
    reader = fixtures.identity(303)

    class Pool:
        def acquire(self):
            pytest.fail('A denied history read must not query stored observations')

    class Provider:
        async def history_watch(self, subject, actor, organization):
            assert (subject, actor, organization) == (
                command.subject_id, reader, command.organization_id)
            return None

    store = module.load('postgres.py:Store')(Pool(), Provider())
    with pytest.raises(module.load('store.py:Rejected'), match='denied'):
        await store.history(command.subject_id, reader, command.organization_id, fixtures.NOW)


@pytest.mark.asyncio
async def test_history_pages_only_the_current_watch(database_url, database_owner_url, monkeypatch):
    import sys
    from uuid import UUID

    modules = MODULES
    await migrate(database_owner_url, modules)
    module = next(item for item in discover(modules) if item.id == 'L19.authorized-work')
    command = v1.Command(**fixtures.command())
    current = fixtures.authority()
    access_unavailable = False
    reader = fixtures.identity(301)
    denied_reader = fixtures.identity(303)

    class Provider:
        async def context(self, *args):
            raise ConnectionError('test-payment-unavailable')

        async def history_watch(self, subject, actor, organization):
            assert (subject, organization) == (command.subject_id, command.organization_id)
            if access_unavailable:
                raise TimeoutError('test-assignment-unavailable')
            return current['watch_id'] if actor == reader else None

    pool = await create_pool(database_url)
    store = module.load('postgres.py:Store')(pool, Provider())
    args = (command.subject_id, reader, command.organization_id, fixtures.NOW)
    denied_args = (command.subject_id, denied_reader, command.organization_id, fixtures.NOW)
    rejected = module.load('store.py:Rejected')
    try:
        with pytest.raises(rejected, match='denied'):
            await store.history(*denied_args)
        empty = await store.history(*args)
        assert empty == {'items': [], 'total': 0, 'next_offset': None,
                         'complete': False, 'release_eligible': False}
        access_unavailable = True
        with pytest.raises(rejected, match='unavailable'):
            await store.history(*args)
        access_unavailable = False
        async with pool.acquire() as tx:
            await tx.execute("""INSERT INTO authorized_work_operations
                SELECT gen_random_uuid(), $1, $2, $3, $4::jsonb, jsonb_build_object('revision', n)
                FROM generate_series(1, 1001) AS n""", command.subject_id, command.actor_id,
                command.organization_id, command.model_dump_json())
            await tx.execute("""INSERT INTO authorized_work_operations
                VALUES(gen_random_uuid(), $1, $2, $3, $4::jsonb, '{"revision":0}')""",
                command.subject_id, command.actor_id, command.organization_id,
                command.model_copy(update={'watch_id': fixtures.identity(302)}).model_dump_json())
        with pytest.raises(rejected, match='denied'):
            await store.history(*denied_args)
        page = await store.history(*args, offset=950)
        assert (page['total'], len(page['items']), page['next_offset']) == (1001, 50, 1000)
        last = await store.history(*args, offset=1000)
        assert len(last['items']) == 1 and last['next_offset'] is None and not last['complete']
        async with pool.acquire() as tx:
            body_bytes = await tx.fetchval(
                'SELECT octet_length(body::text) + 1 FROM authorized_work_operations LIMIT 1')
        monkeypatch.setattr(sys.modules[type(store).__module__], 'HISTORY_PAGE_BYTES', 2 * body_bytes)
        limited = await store.history(*args, offset=950)
        assert (limited['total'], len(limited['items']), limited['next_offset']) == (1001, 2, 952)
        continued = await store.history(*args, offset=limited['next_offset'])
        assert len(continued['items']) == 2 and continued['next_offset'] == 954
        with pytest.raises(rejected, match='unavailable'):
            await store.history(*args, summary=True)
        current['watch_id'] = UUID(int=300)
        assert await store.history(*args) == empty
        access_unavailable = True
        with pytest.raises(rejected, match='unavailable'):
            await store.history(*args)
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_prepared_revisions_bind_existing_clients(database_url, database_owner_url):
    modules = MODULES
    await migrate(database_owner_url, modules)
    module = next(item for item in discover(modules) if item.id == 'L19.authorized-work')
    authority = {**fixtures.authority(), 'scope_revision': 2, 'assignment_revision': 3}

    class Provider:
        async def context(self, *args):
            return authority

        authorize = context

    pool = await create_pool(database_url)
    store = module.load('postgres.py:Store')(pool, Provider())
    base = fixtures.command()
    args = (base['subject_id'], base['actor_id'], base['organization_id'], fixtures.NOW)
    try:
        initial = await store.context(*args)
        assert (await store.context(*args))['expected_revision'] == initial['expected_revision']
        authority['assignment_revision'] = 4
        changed = await store.context(*args)
        assert initial['expected_revision'] != changed['expected_revision']
        with pytest.raises(module.load('store.py:Rejected'), match='stale'):
            await store.execute(v1.Command(**{**base, 'expected_revision': initial['expected_revision']}), *args[1:])
        legacy = v1.Command(**{**base, 'operation_id': fixtures.identity(98),
                               'expected_revision': changed['expected_revision']})
        assert (await store.execute(legacy, *args[1:]))['state'] == 'recorded'
        assert not (await store.history(*args, summary=True))['complete']
        changed = await store.context(*args)
        observations = [{'line_id': base['line_ids'][0], 'tests': {'timing': '12 seconds per day'},
                         'fit': '175 mm', 'returned_parts': 'No parts removed'}]
        command = v1.Command(**{**base, 'operation_id': fixtures.identity(99), 'observations': observations,
                                'expected_revision': changed['expected_revision']})
        result = await store.execute(command, *args[1:])
        assert (result['scope_revision'], result['assignment_revision']) == (2, 4)
        assert result['missing_observation_line_ids'] == []
        assert await store.execute(command, *args[1:]) == result
        summary = await store.history(*args, summary=True)
        assert summary['complete'] is True
        assert summary['missing_observation_line_ids'] == []
        assert set(summary['observation_digests']) == {str(base['line_ids'][0])}
        assert 'items' not in summary
        for state, payment in (('declined', 'paid_held'), ('authorized', 'pending')):
            authority.update(state=state, payment_state=payment)
            summary = await store.history(*args, summary=True)
            assert summary['state'] == state
            assert summary['complete'] is False
            assert summary['completed_line_ids'] == list(map(str, base['line_ids']))
        authority.update(state='authorized', payment_state='paid_held')
        async with pool.acquire() as tx:
            await tx.execute('DELETE FROM authorized_work_outbox WHERE operation=$1', command.operation_id)
        summary = await store.history(*args, summary=True)
        assert summary['complete'] is False
        assert summary['observation_digests'] == {}
        assert summary['missing_observation_line_ids'] == list(map(str, command.line_ids))
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('retry_times_out', [False, True])
async def test_concurrent_hold_conflict_and_private_receipt_recovery(database_url, database_owner_url, retry_times_out):
    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    progress = v1.Command(**fixtures.command())
    incident = progress.model_copy(update=dict(operation_id=fixtures.identity(99),
        expected_revision=1, kind='loss', line_ids=(), readings=()))
    first_sent = asyncio.Event()
    both_sent = asyncio.Event()
    first_saved = asyncio.Event()
    calls = 0

    class Provider:
        allowed = True

        async def context(self, *args):
            return fixtures.authority()

        authorize = context

        async def receipt_access(self, subject, actor, organization, watch):
            assert (subject, actor, organization, watch) == (
                incident.subject_id, incident.actor_id, incident.organization_id, incident.watch_id)
            return self.allowed

        async def hold(self, command):
            nonlocal calls
            calls += 1
            revision = calls
            if revision == 1:
                first_sent.set()
                await both_sent.wait()
            else:
                both_sent.set()
                await first_saved.wait()
                if retry_times_out:
                    raise TimeoutError()
            fields = ('operation_id', 'subject_id', 'actor_id', 'organization_id', 'watch_id',
                      'scope_revision', 'assignment_revision', 'source_revision',
                      'quote_id', 'quote_revision', 'policy_revision')
            return {**{field: getattr(command, field) for field in fields},
                    'state': 'held', 'work_held': True, 'handover_held': True, 'payout_held': True,
                    'invalidates_quality': True, 'hold_revision': revision}

    pool = await create_pool(database_url)
    provider = Provider()
    store = module.load('postgres.py:Store')(pool, provider)
    args = (incident.actor_id, incident.organization_id, fixtures.NOW)

    async def first():
        try:
            return await store.execute(incident, *args)
        finally:
            first_saved.set()

    async def retry():
        await first_sent.wait()
        return await store.execute(incident, *args)

    try:
        recorded = await store.execute(progress, *args)
        confirmed, outcome = await asyncio.wait_for(asyncio.gather(first(), retry()), timeout=5)
        assert (confirmed['state'], confirmed['hold_revision']) == ('paused', 1)
        expected = confirmed if retry_times_out else {
            **confirmed, 'state': 'pending', 'pending_reason': 'hold_conflict',
        }
        assert outcome == expected
        assert await store.execute(incident, *args) == expected
        assert await store.lookup(incident.operation_id, *args) == expected
        assert calls == 2
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT paused FROM authorized_work_jobs')
            assert await tx.fetchval(
                'SELECT acknowledged_at FROM authorized_work_outbox WHERE operation=$1',
                incident.operation_id) == fixtures.NOW
            assert await tx.fetchval(
                "SELECT receipt->>'hold_revision' FROM authorized_work_hold_receipts WHERE operation=$1",
                incident.operation_id) == '1'
            assert await tx.fetchval(
                "SELECT conflicting_receipt->>'hold_revision' FROM authorized_work_hold_conflicts WHERE operation=$1",
                incident.operation_id) == (None if retry_times_out else '2')

        if not retry_times_out:
            # Recreate the acknowledged projection from before the repair.
            migrations = {path.name: path for path in module.migrations}
            previous = migrations['L19_0007_preserve_hold_acknowledgement.sql']
            repair = migrations['L19_0009_project_hold_conflicts.sql']
            owner = await asyncpg.connect(database_owner_url)
            try:
                await owner.execute(previous.read_text())
                await owner.execute('DELETE FROM migration_ledger WHERE step_id=$1',
                                    f'{module.id}/{repair.name}')
            finally:
                await owner.close()
            assert await store.lookup(incident.operation_id, *args) == confirmed
            await migrate(database_owner_url, MODULES)
            assert await store.lookup(incident.operation_id, *args) == expected
            assert await store.execute(incident, *args) == expected
            assert calls == 2

        async def unavailable(*args):
            raise ConnectionError('test-execution-unavailable')

        provider.context = unavailable
        assert await store.lookup(progress.operation_id, *args) == recorded
        assert await store.lookup(incident.operation_id, *args) == expected
        provider.allowed = False
        with pytest.raises(module.load('store.py:Rejected'), match='denied'):
            await store.lookup(incident.operation_id, *args)
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_receipt_provider_requires_exact_private_read_scope(monkeypatch):
    import sys

    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    provider_type = module.load('provider.py:Provider')
    command = v1.Command(**fixtures.command())
    args = (command.subject_id, command.actor_id, command.organization_id, command.watch_id)
    decision = dict(zip(('job_id', 'actor_id', 'organization_id', 'watch_id'), args, strict=True))
    decision['allowed'] = True

    async def read(request, operation, *scope):
        assert operation == 'work_receipt_access'
        assert scope in (args, (*args[:3], None))
        return decision

    monkeypatch.setattr(sys.modules[provider_type.__module__], 'prerequisite', read)
    provider = provider_type(None)
    assert await provider.receipt_access(*args)
    assert await provider.history_watch(*args[:3]) == command.watch_id
    decision['watch_id'] = fixtures.identity(99)
    assert not await provider.receipt_access(*args)
    assert await provider.history_watch(*args[:3]) == decision['watch_id']
    decision['actor_id'] = fixtures.identity(100)
    assert await provider.history_watch(*args[:3]) is None
    decision.update(actor_id=command.actor_id, watch_id=None)
    with pytest.raises(ConnectionError):
        await provider.history_watch(*args[:3])
    decision['allowed'] = False
    assert await provider.history_watch(*args[:3]) is None
    assert not await provider.receipt_access(*args)
    decision['allowed'] = 'true'
    with pytest.raises(ConnectionError):
        await provider.receipt_access(*args)


@pytest.mark.asyncio
@pytest.mark.parametrize(('assigned', 'is_reviewer'), [
    (False, False), ('true', False), (None, False), (True, True), (True, False),
])
async def test_work_progress_requires_explicit_performer_assignment(monkeypatch, assigned, is_reviewer):
    import sys

    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    provider_type = module.load('provider.py:Provider')
    command = v1.Command(**fixtures.command())

    reviewer = command.actor_id if is_reviewer else fixtures.identity(90)

    async def read(*args):
        return {**v1.Authority.model_validate(fixtures.authority()).model_dump(mode='json'),
                'order_id': str(fixtures.identity(91)),
                'custody_receipt_id': str(fixtures.identity(92)), 'custody_revision': 1,
                'custody_receipt': dict(id=str(fixtures.identity(92)), order_id=str(fixtures.identity(91)),
                    organization_id=str(command.organization_id), revision=1,
                    received_at=fixtures.NOW.isoformat(), valid=True),
                'capability': 'servicing', 'performer_assigned': assigned,
                'quality_reviewer_id': str(reviewer)}

    monkeypatch.setattr(sys.modules[provider_type.__module__], 'prerequisite', read)
    provider = provider_type(None)
    args = (command.subject_id, command.actor_id, command.organization_id, fixtures.NOW)
    if assigned is True and not is_reviewer:
        assert (await provider.scoped(*args, progress=True))[0].actor_id == command.actor_id
    else:
        with pytest.raises(ConnectionError, match='performer_assignment_unavailable'):
            await provider.scoped(*args, progress=True)


@pytest.mark.asyncio
@pytest.mark.parametrize('source_failure', [None, 'payment_unavailable', 'quote_scope_unavailable'])
async def test_context_only_exposes_verified_progress_scope(monkeypatch, source_failure):
    import sys
    from contextlib import asynccontextmanager

    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    store_type = module.load('postgres.py:Store')
    provider_type = module.load('provider.py:Provider')
    authority = v1.Authority.model_validate(fixtures.authority())

    async def current(*args, progress=False):
        assert progress is True
        if source_failure:
            raise ConnectionError(source_failure)
        return authority

    async def incident_scope(*args):
        assert source_failure
        return authority

    class Transaction:
        async def fetchval(self, query, *args):
            return 4294967296 if 'SELECT token' in query else 0

    @asynccontextmanager
    async def transaction(pool, *, lock_key):
        yield Transaction()

    provider = provider_type(None)
    monkeypatch.setattr(provider, 'context', current)
    monkeypatch.setattr(provider, 'incident_scope', incident_scope)
    monkeypatch.setattr(sys.modules[store_type.__module__], 'unit_of_work', transaction)
    response = await store_type(None, provider).context(
        authority.subject_id, authority.actor_id, authority.organization_id, fixtures.NOW)
    assert response['expected_revision'] == 4294967296
    if source_failure:
        assert response['state'] == 'incident_only'
        assert response['accepted_lines'] == []
    else:
        assert response['state'] == 'authorized'
        assert [line['id'] for line in response['accepted_lines']] == list(map(str, authority.accepted_line_ids))
        assert {line['id'] for line in response['accepted_lines'] if line['quality_observation_required']} == {
            str(line) for line in authority.required_line_ids
        }


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['loss', 'damage', 'material_change'])
@pytest.mark.parametrize('financial_unavailable', [False, True])
async def test_custody_preparation_survives_payment_hold(database_url, kind, financial_unavailable):
    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    rejected = module.load('store.py:Rejected')
    progress = v1.Command(**fixtures.command())
    authority = {**fixtures.authority(), 'payment_state': 'pending'}
    deliveries = []

    class Provider:
        async def incident_scope(self, *args):
            return authority

        async def context(self, *args):
            if financial_unavailable:
                raise ConnectionError('financial_unavailable')
            return authority

        async def authorize(self, command, *args):
            return await self.context(*args)

        async def hold(self, command):
            deliveries.append(command.operation_id)
            raise TimeoutError()

    pool = await create_pool(database_url)
    store = module.load('postgres.py:Store')(pool, Provider())
    scope = (progress.actor_id, progress.organization_id, fixtures.NOW)
    try:
        context = await store.context(progress.subject_id, *scope)
        prepared = await store.context(progress.subject_id, *scope)
        assert context['expected_revision'] == prepared['expected_revision']
        assert prepared['state'] == 'incident_only'
        assert prepared['accepted_lines'] == []
        assert {'accepted_line_ids', 'payment_state', 'commitment_current'}.isdisjoint(prepared)
        progress = progress.model_copy(update={'expected_revision': prepared['expected_revision']})
        with pytest.raises(rejected, match='unavailable' if financial_unavailable else 'denied'):
            await store.execute(progress, *scope)
        incident = progress.model_copy(update=dict(operation_id=fixtures.identity(99),
            kind=kind, line_ids=(), readings=()))
        if kind == 'material_change':
            with pytest.raises(rejected, match='unavailable' if financial_unavailable else 'denied'):
                await store.execute(incident, *scope)
            assert deliveries == []
            async with pool.acquire() as tx:
                for table in ('authorized_work_jobs', 'authorized_work_operations', 'authorized_work_outbox'):
                    assert await tx.fetchval(f'SELECT count(*) FROM {table}') == 0
            financial_unavailable = False
            authority['payment_state'] = 'paid_held'
        pending = await store.execute(incident, *scope)
        assert pending['state'] == 'pending' and pending['operation_id'] == str(incident.operation_id)
        authority['payment_state'] = 'pending'
        financial_unavailable = True
        assert await store.execute(incident, *scope) == pending
        assert deliveries == [incident.operation_id, incident.operation_id]
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT paused FROM authorized_work_jobs')
            assert await tx.fetchval('SELECT count(*) FROM authorized_work_outbox') == 1
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('payable', [300, 299, None, '300', 300.0])
async def test_customization_work_binds_accepted_payable(payable):
    from types import SimpleNamespace

    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    provider_type = module.load('provider.py:Provider')
    authority = v1.Authority.model_validate(fixtures.authority())
    buyer, operation = (str(fixtures.identity(n)) for n in (80, 81))
    quote = dict(id=str(authority.quote_id), organization_id=str(authority.organization_id),
                 buyer_id=buyer, revision=1, source_revision=1, currency='USD', state='accepted',
                 policy={'revision': 1})
    selected = list(map(str, authority.accepted_line_ids))
    quote['lines'] = [{'id': line, 'mandatory': True} for line in selected]
    quote['decision'] = dict(actor_id=buyer, state='accepted', selected_line_ids=selected,
                             amounts={} if payable is None else {'payable_minor': payable})

    receipt = dict(schema_version='orders.brand-jobs.v1', operation_id=operation,
                    state='authorized', kind='customization', job_id=str(authority.subject_id),
                    subject_id=buyer, assignee_id=str(authority.actor_id),
                    watch_id=str(authority.watch_id), organization_id=quote['organization_id'],
                    quote_id=quote['id'], expected_revision=1, revision=1, quote_revision=1,
                    policy_revision=1, permitted_start_state='requires_current_start_check')

    verify = provider_type(None).verify_authorized_scope
    paid = SimpleNamespace(buyer_id=buyer, total_minor=300)
    if type(payable) is int and payable == paid.total_minor:
        await verify(authority, paid, 'customization', operation, receipt, quote)
    else:
        with pytest.raises(ConnectionError, match='payment_unavailable'):
            await verify(authority, paid, 'customization', operation, receipt, quote)


@pytest.mark.asyncio
@pytest.mark.parametrize('mismatch', ['missing_receipt', 'operation_id', 'job_id', 'revision', 'selected_line_ids', 'mandatory_line', 'selected_optional_line', 'acceptance', 'payable', 'fee_consent', 'intake_revised', 'consent_revoked', 'watch_revised', 'fee_binding', 'missing_link', 'missing_submission', None])
@pytest.mark.parametrize('reassigned', [False, True])
async def test_paid_work_requires_exact_job_and_repair_scope(monkeypatch, mismatch, reassigned):
    import sys
    from contextlib import asynccontextmanager
    from types import SimpleNamespace

    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    provider_type = module.load('provider.py:Provider')
    provider_module = sys.modules[provider_type.__module__]
    authority = v1.Authority.model_validate(fixtures.authority())
    buyer, order, case, operation, acceptance = [fixtures.identity(n) for n in range(80, 85)]
    selected = list(map(str, authority.accepted_line_ids))
    paid = SimpleNamespace(buyer_id=buyer, total_minor=300, order_id=order)
    receipt = dict(schema_version='orders.brand-jobs.v1', operation_id=str(operation),
                   state='authorized', kind='repair', job_id=str(authority.subject_id),
                   subject_id=str(buyer), assignee_id=str(authority.actor_id),
                   watch_id=str(authority.watch_id), organization_id=str(authority.organization_id),
                   quote_id=str(authority.quote_id), expected_revision=1, revision=1,
                   quote_revision=1, policy_revision=1, service_acceptance_id=str(acceptance),
                   service_total_minor=300, service_order_id=str(order),
                   permitted_start_state='requires_current_start_check')
    assessment = str(fixtures.identity(85))
    quote = dict(id=str(authority.quote_id), organization_id=str(authority.organization_id),
                 buyer_id=str(buyer), revision=1, source_revision=1, currency='USD', state='accepted',
                 policy={'revision': 1}, decision={'actor_id': str(buyer), 'state': 'accepted',
                                                   'selected_line_ids': selected},
                 source_id=str(case), assessment_id=assessment, assessment_fee_minor=50)
    if reassigned:
        authority = authority.model_copy(update={
            'actor_id': fixtures.identity(97), 'assignment_revision': 2,
        })
    quote['lines'] = [{'id': selected[0], 'mandatory': True}]
    if mismatch in ('mandatory_line', 'selected_optional_line'):
        extra = str(fixtures.identity(96))
        selected.append(extra)
        authority = authority.model_copy(update={'accepted_line_ids': (*authority.accepted_line_ids, fixtures.identity(96))})
        quote['lines'].append({'id': extra, 'mandatory': mismatch == 'mandatory_line'})
    quote['decision'].update(amounts={'assessment_fee_minor': 50,
                                      'payable_minor': 250 if mismatch == 'payable' else 300},
                             accepted_fee_lines={'assessment': mismatch != 'fee_consent'})
    accepted = dict(state='accepted', watch_id=str(authority.watch_id), quote_id=str(authority.quote_id),
                    quote_revision=1, policy_revision=1, total_minor=250, payable_minor=300, assessment_id=assessment,
                    assessment_revision=1, accepted_line_ids=selected)
    if mismatch in ('job_id', 'operation_id', 'revision'):
        receipt[mismatch] = 2 if mismatch == 'revision' else str(case)
    if mismatch == 'missing_receipt':
        receipt = None
    if mismatch == 'selected_line_ids':
        quote['decision'][mismatch] = [str(case)]

    assessment_order = fixtures.identity(93)
    saved_diagnosis = {key: str(value) for key, value in dict(
        case_id=case, request_id=fixtures.identity(86), organization_id=authority.organization_id,
        watch_id=authority.watch_id, buyer_id=buyer, order_id=assessment_order,
        actor_id=fixtures.identity(87), receipt_id=fixtures.identity(88),
        fee_quote_id=fixtures.identity(89)).items()}
    saved_diagnosis.update(intake_revision=1, assignment_revision=1, receipt_revision=1,
                           watch_revision=1, consent_revision=1, accepted_terms_revision=1,
                           fee_quote_revision=0 if mismatch == 'fee_binding' else 1,
                           status='diagnosed', currency='USD')
    if mismatch == 'watch_revised':
        saved_diagnosis['watch_id'] = str(fixtures.identity(94))
    intake = dict(state='received', revision=2 if mismatch == 'intake_revised' else 1,
                  order_id=assessment_order, organization_id=authority.organization_id,
                  custody_receipt_id=fixtures.identity(88), custody_revision=1,
                  private_record=dict(diagnostic_opening_permission=mismatch != 'consent_revoked',
                                      fee_acknowledged=True, no_polish_acknowledged=True,
                                      currency='USD', fee_minor=50))

    async def prerequisite(*args):
        pytest.fail('Paid work must not require the assessment order to remain current')

    class Transaction:
        def transaction(self, **kwargs):
            return acquire()

        async def fetchrow(self, query, *bindings):
            if 'technical_intakes' in query:
                assert bindings == (case,)
                return intake
            if 'FROM maintenance_received_cases' in query:
                assert bindings == (case,)
                if mismatch != 'missing_link':
                    return dict(request_id=fixtures.identity(86), buyer_id=buyer,
                                organization_id=authority.organization_id, watch_id=authority.watch_id,
                                scope_request_revision='1')
                return None
            if 'JOIN maintenance_request_operations' in query:
                assert bindings == (fixtures.identity(86), authority.organization_id, authority.watch_id)
                return None if mismatch == 'missing_submission' else dict(actor_id=buyer, revision=1)
            assert bindings == (acceptance, case, authority.organization_id, buyer, 1)
            if mismatch != 'acceptance':
                return dict(scope=accepted, diagnosis=saved_diagnosis)

    @asynccontextmanager
    async def acquire(**kwargs):
        yield Transaction()

    monkeypatch.setattr(provider_module, 'prerequisite', prerequisite)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        pool=SimpleNamespace(acquire=acquire))))
    verify = provider_type(request).verify_authorized_scope
    if mismatch:
        with pytest.raises(ConnectionError):
            await verify(authority, paid, 'servicing', str(operation), receipt, quote)
    else:
        await verify(authority, paid, 'servicing', str(operation), receipt, quote)


@pytest.mark.asyncio
@pytest.mark.parametrize('superseded', [
    'diagnosis', 'acceptance', 'intake', 'consent', 'custody', 'submission', 'case_link', None,
])
async def test_work_write_fences_verified_repair_scope(database_url, superseded):
    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    provider_type = module.load('provider.py:Provider')
    rejected = module.load('store.py:Rejected')
    progress = v1.Command(**fixtures.command())
    buyer, case, assessment, acceptance, request = (fixtures.identity(n) for n in range(80, 85))
    fee_quote = fixtures.identity(87)
    pool = await create_pool(database_url)

    class Provider(provider_type):
        async def authorize(self, *args):
            async with pool.acquire() as tx:
                intake = await tx.fetchrow('SELECT * FROM technical_intakes WHERE id=$1', case)
                self.repair_scope = case, assessment, acceptance, intake
                if superseded == 'diagnosis':
                    await tx.execute('UPDATE service_diagnoses SET revision=2 WHERE case_id=$1', case)
                elif superseded == 'acceptance':
                    await tx.execute('UPDATE service_case_scopes SET revision=2 WHERE case_id=$1', case)
                elif superseded == 'intake':
                    await tx.execute('UPDATE technical_intakes SET revision=2 WHERE id=$1', case)
                elif superseded == 'custody':
                    await tx.execute('UPDATE technical_intakes SET custody_revision=2 WHERE id=$1', case)
                elif superseded == 'submission':
                    await tx.execute('DELETE FROM maintenance_request_operations WHERE operation_id=$1', request)
                elif superseded == 'case_link':
                    await tx.execute('DELETE FROM maintenance_received_cases WHERE case_id=$1', case)
                elif superseded == 'consent':
                    await tx.execute('''UPDATE technical_intakes
                        SET private_record='{"diagnostic_opening_permission":false}' WHERE id=$1''', case)
            return fixtures.authority()

    store = module.load('postgres.py:Store')(pool, Provider(None))
    try:
        async with pool.acquire() as tx:
            await tx.execute("""INSERT INTO maintenance_requests
                (id,operation_id,actor_id,organization_id,watch_id,private_request)
                VALUES($1,$1,$2,$3,$4,'{"watch_revision":1}')""",
                request, buyer, progress.organization_id, progress.watch_id)
            await tx.execute("""INSERT INTO maintenance_request_operations
                VALUES($1,$2,$3,'test-submission',jsonb_build_object(
                    'state','submitted','request_id',$1::uuid,'operation_id',$1::uuid,
                    'actor_id',$2::uuid,'subject_id',$2::uuid,'organization_id',$3::uuid,
                    'watch_id',$4::uuid,'revision',1,'watch_revision',1))""",
                request, buyer, progress.organization_id, progress.watch_id)
            await tx.execute("""INSERT INTO technical_intakes
                (id,organization_id,order_id,author_id,state,custody_receipt_id,custody_revision,received_at,private_record)
                VALUES($1,$2,$3,$4,'received',$5,1,now(),'{"diagnostic_opening_permission":true}')""",
                case, progress.organization_id, fixtures.identity(85), progress.actor_id, fixtures.identity(86))
            await tx.execute('INSERT INTO maintenance_received_cases VALUES($1,$2,$3,1)',
                             case, request, fee_quote)
            await tx.execute("""INSERT INTO service_diagnoses
                VALUES($1,$2,$3,$4,1,$5,jsonb_build_object(
                    'case_id',$1::uuid,'request_id',$2::uuid,'watch_id',$4::uuid,
                    'buyer_id',$6::uuid,'fee_quote_id',$7::uuid,'fee_quote_revision',1))""",
                case, request, progress.organization_id, progress.watch_id, assessment, buyer, fee_quote)
            await tx.execute("""INSERT INTO service_case_scopes
                VALUES($1,$2,$3,$4,1,jsonb_build_object('operation_id',$5::text,'request_revision',1))""",
                case, request, progress.organization_id, buyer, str(acceptance))
        args = (progress, progress.actor_id, progress.organization_id, fixtures.NOW)
        if superseded:
            with pytest.raises(rejected, match='stale') as failure:
                await store.execute(*args)
            assert failure.value.not_applied
        else:
            assert (await store.execute(*args))['state'] == 'recorded'
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT count(*) FROM authorized_work_operations') == int(not superseded)
            assert await tx.fetchval('SELECT count(*) FROM authorized_work_outbox') == int(not superseded)
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['progress', 'loss', 'damage', 'material_change',
                                  'waiting_parts', 'waiting_customer', 'declined_return'])
async def test_authority_expires_while_waiting_for_job_lock(database_url, monkeypatch, kind):
    import sys
    from datetime import timedelta
    from bt_runtime.app.db import unit_of_work

    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    store_type = module.load('postgres.py:Store')
    command = v1.Command(**fixtures.command())
    if kind != 'progress':
        command = command.model_copy(update=dict(kind=kind, line_ids=(), readings=()))
    checked = asyncio.Event()
    elapsed = 0

    class Provider:
        async def authorize(self, *args):
            checked.set()
            return {**fixtures.authority(), 'valid_until': fixtures.NOW + timedelta(seconds=1),
                    'state': 'declined' if kind == 'declined_return' else 'authorized'}

        context = authorize

        async def hold(self, command):
            pytest.fail('Expired authority must not dispatch a hold')

    monkeypatch.setattr(sys.modules[store_type.__module__], 'monotonic', lambda: elapsed)
    pool = await create_pool(database_url)
    store = store_type(pool, Provider())
    try:
        async with unit_of_work(pool, lock_key=f'work:{command.organization_id}:{command.subject_id}'):
            submission = asyncio.create_task(store.execute(
                command, command.actor_id, command.organization_id, fixtures.NOW))
            await asyncio.wait_for(checked.wait(), timeout=2)
            elapsed = 1
        with pytest.raises(module.load('store.py:Rejected'), match='stale') as failure:
            await submission
        assert failure.value.not_applied
        async with pool.acquire() as tx:
            for table in ('authorized_work_jobs', 'authorized_work_operations', 'authorized_work_outbox'):
                assert await tx.fetchval(f'SELECT count(*) FROM {table}') == 0
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_pending_hold_waits_for_fresh_authority_after_lock(database_url, monkeypatch):
    import sys
    from datetime import timedelta
    from bt_runtime.app.db import unit_of_work

    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    store_type = module.load('postgres.py:Store')
    incident = v1.Command(**{**fixtures.command(), 'kind': 'loss', 'line_ids': [], 'readings': []})
    checked = asyncio.Event()
    elapsed = 0
    deliveries = []

    class Provider:
        async def context(self, *args):
            checked.set()
            return {**fixtures.authority(), 'valid_until': fixtures.NOW + timedelta(seconds=1)}

        async def hold(self, command):
            deliveries.append(command.operation_id)
            raise TimeoutError()

    monkeypatch.setattr(sys.modules[store_type.__module__], 'monotonic', lambda: elapsed)
    pool = await create_pool(database_url)
    store = store_type(pool, Provider())
    args = (incident, incident.actor_id, incident.organization_id, fixtures.NOW)
    try:
        pending = await store.execute(*args)
        assert pending['state'] == 'pending'
        checked.clear()
        async with unit_of_work(pool, lock_key=f'work:{incident.organization_id}:{incident.subject_id}'):
            retry = asyncio.create_task(store.execute(*args))
            await asyncio.wait_for(checked.wait(), timeout=2)
            elapsed = 1
        assert await retry == pending
        assert deliveries == [incident.operation_id]
        elapsed = 0
        assert await store.execute(*args) == pending
        assert deliveries == [incident.operation_id] * 2
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('source_change', ['scope_revision', 'assignment_revision', 'unavailable'])
async def test_pending_hold_reconciles_without_redelivery_when_authority_changes(database_url, source_change):
    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    incident = v1.Command(**{**fixtures.command(), 'kind': 'loss', 'line_ids': [], 'readings': []})
    authority = fixtures.authority()
    deliveries = []
    remote_receipt = None
    authority_available = True
    receipt_permitted = True

    class Provider:
        async def context(self, *args):
            if not authority_available:
                raise ConnectionError()
            return authority

        async def receipt_access(self, subject, actor, organization, watch):
            assert (subject, actor, organization, watch) == (
                incident.subject_id, incident.actor_id, incident.organization_id, incident.watch_id)
            return receipt_permitted

        async def hold(self, command):
            deliveries.append(command.operation_id)
            raise TimeoutError()

        async def hold_receipt(self, operation_id):
            assert operation_id == incident.operation_id
            return remote_receipt

    pool = await create_pool(database_url)
    try:
        store = module.load('postgres.py:Store')(pool, Provider())
        args = (incident, incident.actor_id, incident.organization_id, fixtures.NOW)
        pending = await store.execute(*args)
        assert pending['state'] == 'pending'
        if source_change == 'unavailable':
            authority_available = False
        else:
            authority[source_change] = getattr(incident, source_change) + 1
        assert await store.execute(*args) == pending
        assert deliveries == [incident.operation_id]

        remote_receipt = {
            **incident.model_dump(include={
                'operation_id', 'subject_id', 'watch_id', 'actor_id', 'organization_id', 'source_revision',
                'quote_id', 'quote_revision', 'policy_revision', 'scope_revision', 'assignment_revision',
            }),
            'state': 'held', 'work_held': True, 'handover_held': True, 'payout_held': True,
            'invalidates_quality': True, 'hold_revision': 1,
        }
        receipt_permitted = False
        with pytest.raises(module.load('store.py:Rejected'), match='denied'):
            await store.execute(*args)
        receipt_permitted = True
        confirmed = await store.execute(*args)
        assert confirmed['state'] == 'paused'
        assert confirmed['operation_id'] == str(incident.operation_id)
        assert deliveries == [incident.operation_id]
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_mounted_command_accepts_full_multibyte_findings(monkeypatch):
    import json
    import sys
    from types import SimpleNamespace

    from fastapi import HTTPException, Request
    from httpx import ASGITransport, AsyncClient
    from bt_runtime.app.settings import Settings
    from service_app.main import create_app

    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    transport = sys.modules[module.load('transport.py:execute').__module__]
    routes = sys.modules[transport.read_command_body.__module__]
    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=MODULES))
    line_ids = [fixtures.identity(index) for index in range(100, 200)]
    actual = '𐐀' * 2000
    findings = {f'check-{index}': actual for index in range(30)}
    command = v1.Command(**{**fixtures.command(), 'line_ids': line_ids, 'observations': [
        dict(line_id=line, tests=findings, fit=actual, returned_parts=actual) for line in line_ids
    ]})
    payload = json.dumps(command.model_dump(mode='json'), ensure_ascii=True).encode()
    assert 1024 * 1024 < len(payload) <= routes.MAX_COMMAND_BYTES

    async def identity(request: Request):
        if request.headers.get('Authorization') != 'Bearer test-worker':
            raise HTTPException(401)
        return SimpleNamespace()

    async def call(request, actor, method, body):
        assert method == 'execute' and body == command
        return {'operation_id': str(body.operation_id)}

    app.dependency_overrides[transport.principal] = identity
    monkeypatch.setattr(transport, 'call', call)
    async def unread_body():
        pytest.fail('The body was read before authentication')
        yield b''

    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        path = '/internal/v1/authorized-work/commands'
        assert (await client.post(path, content=unread_body())).status_code == 401
        client.headers['Authorization'] = 'Bearer test-worker'
        response = await client.post(path, content=payload)
        assert response.status_code == 200
        assert response.json()['operation_id'] == str(command.operation_id)
        monkeypatch.setattr(routes, 'MAX_COMMAND_BYTES', 1024)
        assert (await client.post(path, content=payload[:1025])).status_code == 413
        assert (await client.post(path, content=b'{')).status_code == 422
