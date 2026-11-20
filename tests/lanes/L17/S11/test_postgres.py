"""Transactional storage proofs require the isolated PostgreSQL fixture."""
from pathlib import Path
from datetime import timedelta
from uuid import UUID
import asyncio
import json
import pytest
from service_app.modules import discover
from bt_runtime.app.db import create_pool, migrate

MODULES = Path('/app/modules')
if not MODULES.is_dir():
    MODULES = Path(__file__).resolve().parents[4] / 'services/service-operations/modules'


def quality():
    return next(module for module in discover(MODULES) if module.id == 'L17.quality')


async def record_work(pool, command, line, now, *, monkeypatch=None):
    from bt_contracts.service.authorized_work import fixtures as work_fixtures
    from bt_contracts.service.authorized_work.v1 import Command
    work_module = next(item for item in discover(MODULES)
                       if item.id == 'L19.authorized-work')
    progress = Command(**{**work_fixtures.command(), 'subject_id': command.job_id,
        'watch_id': command.watch_id, 'organization_id': command.organization_id,
        'quote_id': command.quote_id, 'observations': [{
            'line_id': line['line_id'],
            'tests': {test['key']: test['actual'] for test in line['tests']},
            'fit': line['fit']['actual'], 'returned_parts': line['returned_parts']['actual'],
        }]})

    class WorkAuthority:
        async def authorize(self, *args):
            return {**work_fixtures.authority(), 'subject_id': command.job_id,
                    'watch_id': command.watch_id, 'organization_id': command.organization_id,
                    'quote_id': command.quote_id}

        context = authorize

        async def receipt_access(self, subject, actor, organization, watch):
            return (subject, actor, organization, watch) == (
                progress.subject_id, progress.actor_id, progress.organization_id, progress.watch_id)

    work = work_module.load('postgres.py:Store')(pool, WorkAuthority())
    if monkeypatch is None:
        await work.execute(progress, progress.actor_id, progress.organization_id, now)
    else:
        await submit_work_findings(pool, work_module, WorkAuthority, progress, now, monkeypatch)
    return work, progress


async def submit_work_findings(pool, module, authority, progress, now, monkeypatch):
    import sys
    from types import SimpleNamespace

    from bt_runtime.app.settings import Settings
    from httpx import ASGITransport, AsyncClient
    from service_app.main import create_app

    transport = sys.modules[module.load('transport.py:execute').__module__]
    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=MODULES))
    app.state.pool = pool

    async def principal():
        return SimpleNamespace(actor=SimpleNamespace(
            subject_id=progress.actor_id, organization_id=progress.organization_id))

    app.dependency_overrides[transport.principal] = principal
    app.dependency_overrides[transport.records_principal] = principal
    with monkeypatch.context() as patch:
        patch.setattr(transport, 'Provider', lambda request: authority())
        patch.setattr(transport, 'datetime', SimpleNamespace(now=lambda tz: now))
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            root = '/internal/v1/authorized-work'
            subject = f'{root}/subjects/{progress.subject_id}'
            context = await client.get(subject)
            assert context.status_code == 200
            prepared = context.json()
            assert prepared['accepted_lines'][0]['id'] == str(progress.line_ids[0])

            body = progress.model_dump(mode='json', exclude={'scope_revision', 'assignment_revision'})
            earlier = {**body, 'operation_id': str(UUID(int=800)),
                       'expected_revision': prepared['expected_revision'], 'observations': []}
            response = await client.post(f'{root}/commands', json=earlier)
            assert response.status_code == 200
            incomplete = response.json()
            assert incomplete['state'] == 'recorded'
            assert incomplete['missing_observation_line_ids'] == body['line_ids']
            current = await client.get(f'{subject}/current')
            assert current.status_code == 200
            assert current.json()['complete'] is False
            assert current.json()['missing_observation_line_ids'] == body['line_ids']

            context = await client.get(subject)
            assert context.status_code == 200
            prepared = context.json()
            body['expected_revision'] = prepared['expected_revision']
            response = await client.post(f'{root}/commands', json=body)
            assert response.status_code == 200
            receipt = response.json()
            assert receipt['state'] == 'recorded'
            assert receipt['missing_observation_line_ids'] == []
            assert receipt['operation_id'] == body['operation_id']
            assert (await client.post(f'{root}/commands', json=body)).json() == receipt
            recovered = await client.get(f'{root}/operations/{receipt["operation_id"]}')
            assert recovered.status_code == 200
            assert recovered.json() == receipt
            earlier_receipt = await client.get(f'{root}/operations/{earlier["operation_id"]}')
            assert earlier_receipt.status_code == 200
            assert earlier_receipt.json() == incomplete
            current = await client.get(f'{subject}/current')
            assert current.status_code == 200
            assert current.json()['complete'] is True
            assert current.json()['missing_observation_line_ids'] == []


@pytest.mark.asyncio
async def test_quality_postgres_retry_rework_pending_and_restart(database_url, database_owner_url, monkeypatch):
    import sys
    from types import SimpleNamespace
    module = quality()
    await migrate(database_owner_url, MODULES)
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Record, Current, observation_digest
    raw, source, now = fixture()
    line = raw['lines'][0]
    source['observation_digests'] = {line['line_id']: observation_digest(
        {test['key']: test['actual'] for test in line['tests']},
        line['fit']['actual'], line['returned_parts']['actual'])}
    raw['work_revision'] = 2
    source.update(source_revision=1, work_revision=2, custody_receipt_id=UUID(int=20), custody_revision=1,
                  custody_order_id=UUID(int=21), custody_received_at=now)
    command, facts = Record(**raw), Current(**source)
    pool = await create_pool(database_url)
    store = module.load('postgres.py:Store')(pool, clock=lambda: now)
    try:
        work, progress = await record_work(pool, command, line, now, monkeypatch=monkeypatch)
        work_module = next(item for item in discover(MODULES)
                           if item.id == 'L19.authorized-work')
        read_evidence = work_module.load('postgres.py:review_evidence')
        bindings = progress.model_dump(mode='json', include={
            'watch_id', 'quote_id', 'source_revision', 'scope_revision',
            'assignment_revision', 'policy_revision', 'quote_revision',
        })
        work_evidence = await read_evidence(pool, command.job_id, command.organization_id, bindings)
        assert work_evidence['performer_ids'] == [str(progress.actor_id)]
        assert work_evidence['observation_digests'] == {
            str(key): value for key, value in source['observation_digests'].items()}
        stale_work = await read_evidence(pool, command.job_id, command.organization_id,
                                         {**bindings, 'assignment_revision': 2})
        assert stale_work['observation_digests'] == {}
        assert stale_work['performer_ids'] == [str(progress.actor_id)]
        from bt_contracts.service.quality.v1 import reviewer_permitted
        reassigned = facts.model_copy(update={
            'actor_id': progress.actor_id, 'quality_reviewer_id': progress.actor_id,
            'assignment_revision': 2, 'performer_ids': frozenset(map(UUID, stale_work['performer_ids'])),
        })
        assert not reviewer_permitted(progress.actor_id, reassigned)
        other_watch = await read_evidence(pool, command.job_id, command.organization_id,
                                          {**bindings, 'watch_id': str(UUID(int=900))})
        assert other_watch['performer_ids'] == []
        with pytest.raises(module.load('core.py:Refused'), match='denied'):
            await store.pending(command.model_copy(update={
                'actor_id': progress.actor_id, 'assignment_revision': 2,
            }), authority_deadline=facts.valid_until)
        pending = await store.pending(command, authority_deadline=facts.valid_until)
        assert pending['next_actor'] == str(command.actor_id)
        assert pending['next_action'] and pending['next_review_at']
        assert await store.pending(command, authority_deadline=facts.valid_until) == pending
        missing = facts.model_copy(update={'observation_digests': {}})
        with pytest.raises(module.load('core.py:Refused'), match='work_observation_mismatch'):
            await store.record(command, missing, now)
        receipt = await store.record(command, facts, now)
        assert receipt['state'] == 'satisfactory'
        assert receipt['next_actor'] == 'business' and receipt['next_review_at'] is None
        assert 'next_action' not in receipt
        for field, value in command.model_dump(mode='json').items():
            assert receipt[field] == value
        assert await store.record(command, facts, now) == receipt
        outage = await store.pending(command, authority_deadline=facts.valid_until)
        assert outage['state'] == 'pending' and outage['next_action']

        operation = module.load('routes.py:operation')
        routes = sys.modules[operation.__module__]

        async def authorize_lookup(request, actor, retained, *, historical):
            assert retained == command and historical

        monkeypatch.setattr(routes, 'job_authority', authorize_lookup)
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
        reviewer = SimpleNamespace(actor=SimpleNamespace(
            subject_id=command.actor_id, organization_id=command.organization_id))
        lookup = (command.operation_id, request, command.job_id, reviewer)
        assert await operation(*lookup) == outage
        flags = ('actual_receipt_preserved', 'current_checks_preserved', 'custody_preserved')
        evidence = await store.current(command.job_id, command.organization_id, facts, now,
                                       operation_id=command.operation_id)
        assert evidence == {**receipt, **dict.fromkeys(flags, False)}
        assert await store.record(command, facts, now) == receipt
        assert await operation(*lookup) == receipt
        evidence = await store.current(command.job_id, command.organization_id, facts, now,
                                       operation_id=command.operation_id)
        assert evidence == {**receipt, **dict.fromkeys(flags, True)}
        later = now + timedelta(days=2)
        store.clock = lambda: later
        later_deadline = later + timedelta(minutes=10)
        reopened = await store.pending(command, authority_deadline=later_deadline)
        assert reopened['operation_id'] == pending['operation_id']
        assert reopened['next_review_at'] == (later + timedelta(minutes=15)).isoformat()
        assert reopened['escalation_at'] == (later + timedelta(hours=24)).isoformat()
        store.clock = lambda: later + timedelta(minutes=5)
        assert await store.pending(command, authority_deadline=later_deadline) == reopened
        store.clock = lambda: later
        refreshed = facts.model_copy(update={'checked_at': later, 'valid_until': later + timedelta(minutes=1)})
        assert await store.record(command, refreshed, later) == receipt
        store.clock = lambda: now
        evidence = await store.current(command.job_id, command.organization_id, facts, now)
        assert all(evidence[key] is True for key in ('actual_receipt_preserved','current_checks_preserved','custody_preserved'))
        store.clock = lambda: facts.valid_until
        with pytest.raises(module.load('core.py:Refused'), match='stale_revision'):
            await store.current(command.job_id, command.organization_id, facts, now)
        store.clock = lambda: now
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT count(*) FROM quality_outbox') == 1
            public_query = 'SELECT * FROM public.quality_preservation_v1($1::text[])'
            async with tx.transaction(readonly=True):
                public_result = await tx.fetchrow(public_query, [str(command.operation_id)])
            assert dict(public_result) == dict(operation_id=str(command.operation_id),
                passed=False, actual_receipt_preserved=True, current_checks_preserved=True,
                custody_preserved=False)
            query = 'SELECT * FROM public.quality_acknowledgement_preservation_v1($1::text[])'
            rows = await tx.fetch(query, [str(command.operation_id), str(UUID(int=500))])
            assert [dict(row) for row in rows] == [dict(operation_id=str(command.operation_id),
                passed=True, actual_receipt_preserved=True, current_checks_preserved=True,
                custody_preserved=True)]
            with pytest.raises(ValueError, match='rollback'):
                async with tx.transaction():
                    await tx.execute(
                        'UPDATE authorized_work_operations SET actor=$2 WHERE operation=$1',
                        progress.operation_id, command.actor_id)
                    row = await tx.fetchrow(public_query, [str(command.operation_id)])
                    assert row['actual_receipt_preserved'] and not row['current_checks_preserved']
                    raise ValueError('rollback')
            assert json.loads(await tx.fetchval(
                'SELECT receipt FROM quality_operations WHERE operation=$1', command.operation_id)) == receipt
            for statement in (
                """UPDATE quality_operations
                   SET command = jsonb_set(command, '{lines,0,condition,actual}', '"Changed condition"')
                   WHERE operation=$1""",
                """UPDATE quality_operations
                   SET receipt = jsonb_set(receipt, '{lines,0,condition,actual}', '"Changed condition"')
                   WHERE operation=$1""",
                "UPDATE quality_operations SET receipt = receipt - 'lines' WHERE operation=$1",
            ):
                with pytest.raises(ValueError, match='rollback'):
                    async with tx.transaction():
                        await tx.execute(statement, command.operation_id)
                        assert await tx.fetch(public_query, [str(command.operation_id)]) == []
                        assert await tx.fetch(query, [str(command.operation_id)]) == []
                        raise ValueError('rollback')
            for field in ('actor_id', 'organization_id', 'watch_id', 'quote_id',
                          'expected_revision', 'quote_revision', 'policy_revision',
                          'scope_revision', 'work_revision', 'assignment_revision'):
                wrong_value = str(UUID(int=500)) if field.endswith('_id') else getattr(command, field) + 1
                with pytest.raises(ValueError, match='rollback'):
                    async with tx.transaction():
                        await tx.execute("""
                            UPDATE quality_operations
                            SET receipt = jsonb_set(receipt, ARRAY[$2::text], $3::jsonb)
                            WHERE operation=$1
                            """, command.operation_id, field, json.dumps(wrong_value))
                        assert await tx.fetch(public_query, [str(command.operation_id)]) == []
                        assert await tx.fetch(query, [str(command.operation_id)]) == []
                        raise ValueError('rollback')
            line_progress = work_module.load('postgres.py:line_progress')
            for field, value in (('subject_id', str(UUID(int=500))),
                                 ('revision', command.work_revision + 1), ('state', 'paused')):
                transaction = tx.transaction()
                await transaction.start()
                try:
                    await tx.execute("""
                        UPDATE authorized_work_outbox
                        SET payload = jsonb_set(payload, ARRAY[$2::text], $3::jsonb)
                        WHERE operation=$1
                        """, progress.operation_id, field, json.dumps(value))
                    assert not (await line_progress(
                        tx, command.job_id, command.organization_id, bindings))[0]['retained']
                    assert await tx.fetch(query, [str(command.operation_id)]) == []
                    damaged = await tx.fetchrow(public_query, [str(command.operation_id)])
                    assert damaged['actual_receipt_preserved'] and not damaged['passed']
                    assert not damaged['current_checks_preserved'] and not damaged['custody_preserved']
                finally:
                    await transaction.rollback()
        from contextlib import asynccontextmanager
        from service_app.restore import QUALITY_SQL, quality_preservation, quality_sql_snapshot

        @asynccontextmanager
        async def orders_transaction(*, isolation, readonly):
            assert isolation == 'repeatable_read' and readonly
            yield

        orders = SimpleNamespace(transaction=orders_transaction)

        async def current_custody(connection, receipt_ids):
            assert connection is orders and receipt_ids == [facts.custody_receipt_id]
            return [dict(id=facts.custody_receipt_id, order_id=facts.custody_order_id,
                         organization_id=command.organization_id, watch_id=command.watch_id,
                         revision=facts.custody_revision, occurred_at=facts.custody_received_at,
                         buyer_id=UUID(int=501), total_minor=500, order_kind='customization_job',
                         quote_id=command.quote_id, quote_revision=command.quote_revision,
                         order_ready=True)]

        async def current_authority(connection, retained, row, buyer_id, **kwargs):
            assert connection is orders and retained == command and buyer_id == UUID(int=501)
            assert row['source_revision'] == facts.source_revision
            return True, True

        verify = module.load('restore.py:verify_authority')
        restore = sys.modules[verify.__module__]
        monkeypatch.setattr(restore, 'current_job_custody', current_custody)
        monkeypatch.setattr(restore, 'authority_preserved', current_authority)
        ids = [str(command.operation_id)]
        async with pool.acquire() as tx:
            assert not await tx.fetchval("SELECT has_database_privilege(current_database(), 'TEMP')")
            databases = {'service-operations': tx, 'orders': orders}

            async def evidence():
                async with quality_sql_snapshot(MODULES, databases, ids) as (connection, bindings):
                    assert await connection.fetchval('SHOW transaction_read_only') == 'on'
                    async with connection.transaction(readonly=True):
                        return [dict(row) for row in await connection.fetch(QUALITY_SQL, ids, bindings)]

            assert await evidence() == [dict(operation_id=ids[0], passed=True,
                actual_receipt_preserved=True, current_checks_preserved=True, custody_preserved=True)]

            async with quality_sql_snapshot(MODULES, databases, ids) as (_, original_bindings):
                pass

            transaction = tx.transaction(isolation='repeatable_read')
            await transaction.start()
            try:
                recorded_at = json.dumps((now + timedelta(seconds=1)).isoformat())
                await tx.execute("""
                    UPDATE quality_operations SET receipt = jsonb_set(receipt, '{recorded_at}', $2::jsonb)
                    WHERE operation=$1
                    """, command.operation_id, recorded_at)
                await tx.execute("""
                    UPDATE quality_records SET receipt = jsonb_set(receipt, '{recorded_at}', $3::jsonb)
                    WHERE organization=$1 AND job=$2
                    """, command.organization_id, command.job_id, recorded_at)
                assert await tx.fetch(QUALITY_SQL, ids, original_bindings) == []
                assert await quality_preservation(MODULES, databases, ids) == [
                    dict(operation_id=ids[0], passed=False, actual_receipt_preserved=False,
                         current_checks_preserved=False, custody_preserved=False)
                ]
            finally:
                await transaction.rollback()

            async def superseded_custody(connection, receipt_ids):
                return [{**row, 'revision': row['revision'] + 1}
                        for row in await current_custody(connection, receipt_ids)]

            monkeypatch.setattr(restore, 'current_job_custody', superseded_custody)
            assert await evidence() == [dict(operation_id=ids[0], passed=False,
                actual_receipt_preserved=True, current_checks_preserved=False, custody_preserved=False)]
        store = module.load('postgres.py:Store')(pool, clock=lambda: now)
        with pytest.raises(module.load('core.py:Refused'), match='unavailable'):
            await store.current(command.job_id, command.organization_id, facts, now,
                                operation_id=UUID(int=500))
        revoked = Current.model_validate({**facts.model_dump(), 'custody_current':False})
        with pytest.raises(module.load('core.py:Refused')):
            await store.current(command.job_id, command.organization_id, revoked, now)
        async with pool.acquire() as tx:
            offline = await tx.fetchrow(query, [str(command.operation_id)])
            assert offline['actual_receipt_preserved'] and offline['current_checks_preserved']
            assert offline['passed'] and offline['custody_preserved']
            async with tx.transaction():
                authority = await tx.fetchval(
                    'DELETE FROM quality_reviewed_checks WHERE operation=$1 RETURNING authority', command.operation_id)
                unverified = await tx.fetchrow(public_query, [str(command.operation_id)])
                assert unverified['actual_receipt_preserved'] and not unverified['passed']
                assert not unverified['current_checks_preserved'] and not unverified['custody_preserved']
                source_row = await tx.fetchrow(
                    'DELETE FROM quality_verified_sources WHERE operation=$1 RETURNING *', command.operation_id)
                assert source_row and await tx.fetch(query, [str(command.operation_id)]) == []
                await tx.execute('INSERT INTO quality_verified_sources VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                                 *source_row.values())
                await tx.execute('INSERT INTO quality_reviewed_checks VALUES($1,$2)', command.operation_id, authority)
            for receipt_id, revision in ((UUID(int=501), facts.custody_revision),
                                         (facts.custody_receipt_id, facts.custody_revision + 1)):
                transaction = tx.transaction()
                await transaction.start()
                try:
                    await tx.execute('''UPDATE quality_verified_sources
                        SET custody_receipt_id=$2,custody_revision=$3 WHERE operation=$1''',
                        command.operation_id, receipt_id, revision)
                    assert await tx.fetch(query, [str(command.operation_id)]) == []
                finally:
                    await transaction.rollback()
        incident = progress.model_copy(update=dict(operation_id=UUID(int=50), expected_revision=command.work_revision,
            kind='loss', line_ids=(), readings=(), observations=()))
        await work.execute(incident, progress.actor_id, progress.organization_id, now)
        assert await read_evidence(pool, command.job_id, command.organization_id, bindings) is None
        lookup = module.load('routes.py:operation')
        routes = sys.modules[lookup.__module__]
        actor = SimpleNamespace(actor=SimpleNamespace(
            subject_id=command.actor_id, organization_id=command.organization_id))
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))

        async def permitted(request, actor, retained, *, historical):
            assert historical and retained == command

        monkeypatch.setattr(routes, 'job_authority', permitted)
        assert await lookup(command.operation_id, request, command.job_id, actor) == receipt
        with pytest.raises(module.load('core.py:Refused'), match='unavailable'):
            await store.current(command.job_id, command.organization_id, facts, now)
        stale = command.model_copy(update={'operation_id': UUID(int=51), 'expected_revision': 1})
        with pytest.raises(module.load('core.py:Refused'), match='work_paused_or_revised'):
            await store.record(stale, facts, now)
        async with pool.acquire() as tx:
            paused = await tx.fetchrow(public_query, [str(command.operation_id)])
            assert paused['actual_receipt_preserved'] and not paused['passed']
            assert not paused['current_checks_preserved'] and not paused['custody_preserved']
            assert await tx.fetchval('SELECT count(*) FROM quality_outbox') == 1
            assert await tx.fetchval('SELECT count(*) FROM quality_operations') == 1
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_quality_postgres_racing_revision_and_conflicting_operation(database_url, database_owner_url):
    module = quality()
    await migrate(database_owner_url, MODULES)
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Record, Current, observation_digest
    raw, source, now = fixture()
    line = raw['lines'][0]
    source['observation_digests'] = {line['line_id']: observation_digest(
        {test['key']: test['actual'] for test in line['tests']},
        line['fit']['actual'], line['returned_parts']['actual'])}
    command, facts = Record(**raw), Current(**source)
    pool = await create_pool(database_url)
    store = module.load('postgres.py:Store')(pool, clock=lambda: now)
    other = Record.model_validate({**command.model_dump(), 'operation_id':UUID(int=998)})
    try:
        await record_work(pool, command, line, now)
        results = await asyncio.gather(store.record(command, facts, now), store.record(other, facts, now), return_exceptions=True)
        assert sum(isinstance(result, dict) for result in results) == 1
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT count(*) FROM quality_operations') == 1
            assert await tx.fetchval('SELECT count(*) FROM quality_outbox') == 1
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('waiting_kind', ['waiting_parts', 'waiting_customer'])
async def test_rework_requires_new_acknowledged_observations_for_failed_lines(database_url, waiting_kind):
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current, Record, observation_digest

    raw, source, now = fixture()
    line = raw['lines'][0]
    source.update(source_revision=1, custody_receipt_id=UUID(int=20), custody_revision=1,
                  custody_order_id=UUID(int=21), custody_received_at=now,
                  observation_digests={line['line_id']: observation_digest(
        {test['key']: test['actual'] for test in line['tests']},
        line['fit']['actual'], line['returned_parts']['actual'])})
    passing = Record.model_validate(raw)
    line['condition'] = {**line['condition'], 'satisfactory': False}
    failed = Record.model_validate(raw)
    pool = await create_pool(database_url)
    module = quality()
    store = module.load('postgres.py:Store')(pool, clock=lambda: now)
    try:
        work, progress = await record_work(pool, failed, line, now)
        receipt = await store.record(failed, Current(**source), now)
        assert receipt['state'] == 'rework'
        assert receipt['next_actor'] == 'business' and receipt['next_review_at'] is None
        assert 'next_action' not in receipt
        waiting = progress.model_copy(update=dict(operation_id=UUID(int=60),
            expected_revision=1, kind=waiting_kind, line_ids=(), readings=(), observations=()))
        scope = (progress.subject_id, progress.actor_id, progress.organization_id, now)
        assert (await work.current_summary(*scope))['complete']
        assert (await work.execute(waiting, *scope[1:]))['state'] == 'paused'
        summary = await work.current_summary(*scope)
        assert summary['paused'] and not summary['complete']
        assert summary['completed_line_ids'] == [str(progress.line_ids[0])]
        retry = passing.model_copy(update=dict(operation_id=UUID(int=61),
                                              expected_revision=1, work_revision=2))
        with pytest.raises(module.load('core.py:Refused'), match='work_paused_or_revised'):
            await store.record(retry, Current(**{**source, 'work_revision': 2}), now)
        fresh = progress.model_copy(update=dict(operation_id=UUID(int=62), expected_revision=2))
        await work.execute(fresh, *scope[1:])
        assert (await work.current_summary(*scope))['complete']
        retry = retry.model_copy(update={'work_revision': 3})
        current = Current(**{**source, 'work_revision': 3})
        assert (await store.record(retry, current, now))['state'] == 'satisfactory'
        assert (await store.current(retry.job_id, retry.organization_id, current, now))['actual_receipt_preserved']
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_quality_rechecks_expiry_at_acknowledgement(database_url):
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current, Record, observation_digest

    raw, source, now = fixture()
    line = raw['lines'][0]
    source.update(source_revision=1, custody_receipt_id=UUID(int=20), custody_revision=1,
                  custody_order_id=UUID(int=21), custody_received_at=now,
                  observation_digests={line['line_id']: observation_digest(
                      {test['key']: test['actual'] for test in line['tests']},
                      line['fit']['actual'], line['returned_parts']['actual'])})
    command, facts = Record(**raw), Current(**source)
    pool = await create_pool(database_url)
    module = quality()
    acknowledgement_at = facts.valid_until
    store = module.load('postgres.py:Store')(pool, clock=lambda: acknowledgement_at)
    try:
        await record_work(pool, command, line, now)
        with pytest.raises(module.load('core.py:Refused'), match='stale_revision'):
            await store.record(command, facts, now)
        async with pool.acquire() as tx:
            for table in ('quality_records', 'quality_operations', 'quality_outbox', 'quality_verified_sources'):
                assert await tx.fetchval(f'SELECT count(*) FROM {table}') == 0
        refreshed = facts.model_copy(update={
            'valid_until': acknowledgement_at + timedelta(minutes=1),
        })
        receipt = await store.record(command, refreshed, now)
        assert receipt['recorded_at'] == acknowledgement_at.isoformat()
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('change', [
    None, 'missing', 'revision', 'order_id', 'organization_id', 'watch_id', 'occurred_at',
    'payment_or_commitment', 'missing_payment_group', 'accepted_payable', 'quote_revision', 'hold', 'reviewer', 'performer',
    'missing_authority', 'missing_authority_function', 'missing_reviewed_checks', 'authority_timeout', 'assigned_custody', 'missing_custody_projection', 'stale_custody', 'other_custody', 'followup', 'mandatory_line', 'selected_optional_line', 'repair_current', 'repair_stale', 'repair_missing_link', 'repair_missing_submission',
])
async def test_restore_requires_current_orders_and_independent_authority(change):
    from contextlib import asynccontextmanager
    from datetime import datetime, timezone
    from asyncpg import UndefinedFunctionError
    from service_app.restore import quality_preservation
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current, Record

    raw, source, _ = fixture()
    command = Record.model_validate(raw)
    receipt, order = UUID(int=30), UUID(int=31)
    received = datetime.now(timezone.utc)
    binding = dict(operation_id=str(command.operation_id), organization=command.organization_id,
                   watch_id=command.watch_id, command=command.model_dump(mode='json'), source_revision=1,
                   acknowledgement_checks=change not in ('missing_reviewed_checks', 'followup', 'performer'),
                   custody_order_id=order, custody_receipt_id=receipt, custody_revision=3,
                   custody_received_at=received)
    buyer = UUID(int=32)
    case, assessment = UUID(int=33), UUID(int=34)
    is_repair = bool(change and change.startswith('repair_'))
    fact = dict(buyer_id=buyer, id=receipt, order_id=order, organization_id=command.organization_id,
                watch_id=command.watch_id, revision=3, occurred_at=received, order_ready=True,
                quote_id=command.quote_id, quote_revision=command.quote_revision, total_minor=500,
                order_kind='service_job' if is_repair else 'customization_job')
    if change in ('revision', 'quote_revision'):
        fact[change] += 1
    elif change == 'occurred_at':
        fact[change] += timedelta(seconds=1)
    elif change in ('order_id', 'organization_id', 'watch_id'):
        fact[change] = UUID(int=100)
    elif change == 'payment_or_commitment':
        fact['order_ready'] = False

    class Snapshot:
        def __init__(self, rows, expected_ids):
            self.rows = rows
            self.expected_ids = expected_ids
            self.active = False

        @asynccontextmanager
        async def transaction(self, *, isolation=None, readonly=False):
            if isolation is None:
                assert self is orders and self.active
                yield  # Authority read uses a savepoint within the Orders snapshot.
                return
            assert isolation == 'repeatable_read' and readonly
            self.active = True
            try:
                yield
            finally:
                self.active = False

        async def fetch(self, query, ids):
            assert self.active and ids == self.expected_ids
            if self is orders:
                assert 'FROM public.l08_intake i' in query
                assert 'ORDER BY latest.revision DESC LIMIT 1' in query
                assert 'FROM public.l13_journal_groups j' in query
                assert 'WHERE j.order_id = o.id' in query
                if change == 'missing_payment_group':
                    return [{**row, 'order_ready': False} for row in self.rows]
            else:
                assert 'FROM public.quality_local_checks_v1' in query
                assert 'p.current_checks_preserved AS acknowledgement_checks' in query
            return self.rows

    orders = Snapshot([] if change == 'missing' else [fact], [receipt])
    service_snapshot = Snapshot([binding], [str(command.operation_id), str(UUID(int=200))])

    async def scope_current(query, *args):
        assert service_snapshot.active and is_repair
        assert 'service_case_scope_operations' in query and 'technical_intakes' in query
        assert args[:6] == (case, command.organization_id, buyer, command.watch_id,
                            command.scope_revision, 1)
        assert args[7] == assessment
        return change != 'repair_stale'

    async def retained_submission(query, *args):
        assert service_snapshot.active and is_repair and 'FOR SHARE' not in query
        request = UUID(int=35)
        if 'FROM maintenance_received_cases' in query:
            assert args == (case,)
            if change != 'repair_missing_link':
                return dict(request_id=request, buyer_id=buyer, organization_id=command.organization_id,
                            watch_id=command.watch_id, scope_request_revision='1')
        else:
            assert 'JOIN maintenance_request_operations' in query
            assert args == (request, command.organization_id, command.watch_id)
            if change != 'repair_missing_submission':
                return dict(actor_id=buyer, revision=1)

    service_snapshot.fetchval = scope_current
    service_snapshot.fetchrow = retained_submission

    async def authority(query, *bindings):
        assert orders.active
        assert query == 'SELECT public.service_quality_authority_v1($1::uuid,$2::uuid,$3::uuid)'
        assert bindings == (command.job_id, command.actor_id, command.organization_id)
        if change == 'authority_timeout':
            raise TimeoutError()
        if change == 'missing_authority':
            return None
        if change == 'missing_authority_function':
            raise UndefinedFunctionError()
        facts = Current.model_validate({
            **source, 'checked_at': received, 'valid_until': received + timedelta(minutes=1),
            'incident_open': change == 'hold',
            'custody_current': change != 'stale_custody',
        }).model_dump(mode='json')
        facts.update(order_id=str(order), custody_receipt_id=str(receipt), custody_revision=3,
                     source_revision=1, work_state='authorized')
        facts['custody_receipt'] = dict(id=str(receipt), order_id=str(order),
            organization_id=str(command.organization_id), revision=3, received_at=received,
            valid=change != 'assigned_custody')
        if change == 'missing_custody_projection':
            del facts['custody_receipt']
        if change == 'other_custody':
            facts['custody_receipt_id'] = facts['custody_receipt']['id'] = str(UUID(int=99))
        selected = list(facts['required_line_ids'])
        if change in ('mandatory_line', 'selected_optional_line'):
            selected.append(str(UUID(int=105)))
        facts['accepted_quote'] = dict(
            id=facts['quote_id'], organization_id=facts['organization_id'], revision=facts['quote_revision'],
            source_id=str(case), assessment_id=str(assessment),
            source_revision=1, policy={'revision': facts['policy_revision']}, currency='USD',
            state='accepted', buyer_id=str(buyer),
            lines=[{'id': line, 'mandatory': line in facts['required_line_ids'] or change == 'mandatory_line'}
                   for line in selected],
            decision={'state': 'accepted', 'actor_id': str(buyer), 'selected_line_ids': selected,
                      'amounts': {'payable_minor': 501 if change == 'accepted_payable' else 500}},
        )
        if change == 'reviewer':
            facts['approver_id'] = facts['quality_reviewer_id']
        return facts

    orders.fetchval = authority
    operation_ids = [str(command.operation_id), str(UUID(int=200))]
    result = await quality_preservation(MODULES, {
        'service-operations': service_snapshot, 'orders': orders,
    }, operation_ids)
    absent = result.pop()
    assert absent == dict(operation_id=operation_ids[1], passed=False,
                          actual_receipt_preserved=False, current_checks_preserved=False,
                          custody_preserved=False)
    custody_preserved = change not in {
        'missing', 'revision', 'order_id', 'organization_id', 'watch_id', 'occurred_at',
        'missing_authority', 'authority_timeout', 'assigned_custody', 'missing_custody_projection', 'stale_custody', 'other_custody',
    }
    preserved = change in (None, 'repair_current')
    assert result == [dict(operation_id=str(command.operation_id), passed=preserved,
                           actual_receipt_preserved=True, current_checks_preserved=preserved,
                           custody_preserved=custody_preserved)]


@pytest.mark.asyncio
async def test_missing_restored_authority_keeps_orders_snapshot_readable(database_url):
    from datetime import datetime, timezone
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Record

    command = Record.model_validate(fixture()[0])
    verify = quality().load('restore.py:verify_authority')
    received = datetime.now(timezone.utc)
    receipt, order = UUID(int=30), UUID(int=31)
    binding = dict(custody_receipt_id=receipt, custody_order_id=order,
                   organization=command.organization_id, watch_id=command.watch_id,
                   custody_revision=3, custody_received_at=received)
    custody = dict(id=receipt, order_id=order, organization_id=command.organization_id,
                   watch_id=command.watch_id, revision=3, occurred_at=received,
                   buyer_id=UUID(int=32), total_minor=500, order_kind='customization_job')
    pool = await create_pool(database_url)
    try:
        async with pool.acquire() as orders, orders.transaction(isolation='repeatable_read', readonly=True):
            assert await verify(binding, custody, orders, None, command=command) == (True, False)
            assert await verify(binding, {**custody, 'id': UUID(int=99)}, orders, None,
                                command=command) == (False, False)
            assert await orders.fetchval('SHOW transaction_read_only') == 'on'
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('acknowledged', [False, True])
async def test_pending_cannot_write_after_review_authority_expires_under_lock(
        database_url, monkeypatch, acknowledged):
    import sys
    from contextlib import asynccontextmanager

    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current, Record, observation_digest
    from bt_runtime.app.db import unit_of_work

    raw, source, now = fixture()
    line = raw['lines'][0]
    source.update(source_revision=1, custody_receipt_id=UUID(int=20), custody_revision=1,
                  custody_order_id=UUID(int=21), custody_received_at=now,
                  observation_digests={line['line_id']: observation_digest(
                      {test['key']: test['actual'] for test in line['tests']},
                      line['fit']['actual'], line['returned_parts']['actual'])})
    command, facts = Record(**raw), Current(**source)
    module = quality()
    store_type = module.load('postgres.py:Store')
    pool = await create_pool(database_url)
    clock = now
    store = store_type(pool, clock=lambda: clock)
    waiting = asyncio.Event()

    @asynccontextmanager
    async def observed_lock(*args, **kwargs):
        waiting.set()
        async with unit_of_work(*args, **kwargs) as tx:
            yield tx

    try:
        await record_work(pool, command, line, now)
        if acknowledged:
            await store.pending(command, authority_deadline=facts.valid_until)
            await store.record(command, facts, now)
        monkeypatch.setattr(sys.modules[store_type.__module__], 'unit_of_work', observed_lock)
        async with unit_of_work(pool, lock_key=f'quality:{command.organization_id}:{command.job_id}'):
            retry = asyncio.create_task(store.pending(command, authority_deadline=facts.valid_until))
            await asyncio.wait_for(waiting.wait(), timeout=2)
            clock = facts.valid_until
        with pytest.raises(module.load('core.py:Refused'), match='stale_revision'):
            await retry
        async with pool.acquire() as tx:
            assert await tx.fetchval('SELECT count(*) FROM quality_operations') == int(acknowledged)
            assert not await tx.fetchval(
                'SELECT EXISTS(SELECT FROM quality_followups WHERE resolved_at IS NULL)')
        if acknowledged:
            fresh_facts = Current(**{
                **source,
                'checked_at': clock,
                'valid_until': clock + (facts.valid_until - facts.checked_at),
            })
            result = await store.current(command.job_id, command.organization_id, fresh_facts, clock)
            assert result['actual_receipt_preserved']
    finally:
        await pool.close()
