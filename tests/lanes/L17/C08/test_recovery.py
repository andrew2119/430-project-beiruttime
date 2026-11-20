"""Bounded recovery retains references and accepts only exact acknowledgements."""
import json
from contextlib import asynccontextmanager
from uuid import UUID
from datetime import datetime, timedelta, timezone
from pathlib import Path
from bt_contracts.catalog.request_drafts import v2 as request_contract
from types import SimpleNamespace
import pytest
from service_app.modules import discover

MODULES = Path('/app/modules')
if not MODULES.is_dir():
    MODULES = Path(__file__).resolve().parents[4] / 'services/service-operations/modules'


@pytest.mark.asyncio
async def test_mounted_correction_submits_then_recovers_original_operation(monkeypatch):
    import sys
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from bt_contracts.service.brand_assessment.v1 import Command

    module = next(item for item in discover(MODULES) if item.id == 'L17.brand-assessment')
    transport = sys.modules[module.load('transport.py:command').__module__]
    person, organization, subject, watch = (str(UUID(int=n)) for n in range(1, 5))
    body = Command(schema_version='brand-assessment.v1', kind='correct', operation_id='test-correction',
                   actor_id=person, organization_id=organization, subject_id=subject, watch_id=watch,
                   expected_revision=1, assignment_revision=1, capability_revision=1,
                   request_revision=1, reason='Review finish')
    receipt = dict(kind='correct', state='correction_pending', pending_reason='catalog_receipt',
                   operation_id=body.operation_id)
    committed = False
    attempts = []

    class Store:
        async def authority(self, actor, org, request_id, *, correction_operation):
            assert (actor, org, request_id, correction_operation) == (
                person, organization, subject, body.operation_id)
            return {'watch_id': watch}

        async def command(self, command):
            assert command == body
            return receipt

        async def lookup(self, actor, org, request_id, operation_id):
            assert (actor, org, request_id, operation_id) == (person, organization, subject, body.operation_id)
            return receipt

    @asynccontextmanager
    async def store_for(request):
        nonlocal committed
        committed = False
        yield Store()
        committed = True

    async def recover(store_for, actor, org, request_id, operation_id, send):
        assert committed
        attempts.append((actor, org, request_id, operation_id))
        if len(attempts) == 1:
            return receipt
        assert await send(actor, request_id, org, operation_id, {}) == {'watch_id': watch}
        return {**receipt, 'state': 'correction', 'pending_reason': None}

    async def send(self, actor, request_id, org, operation_id, payload, *, authority):
        assert operation_id == body.operation_id
        return await authority(actor, org, request_id)

    async def principal():
        return SimpleNamespace(actor=SimpleNamespace(subject_id=person, organization_id=organization))

    monkeypatch.setattr(transport, 'store_for', store_for)
    monkeypatch.setattr(transport, 'recover', recover)
    monkeypatch.setattr(transport.Provider, 'request_correction', send)
    app = FastAPI()
    app.include_router(transport.router)
    app.dependency_overrides[transport.principal] = principal
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        path = f'/v1/brand-assessments/{subject}'
        submitted = await client.post(f'{path}/commands', json=body.model_dump(mode='json'))
        assert submitted.json() == receipt
        polled = await client.get(f'{path}/operations/{body.operation_id}')
        assert polled.json()['state'] == 'correction'
        assert polled.json()['pending_reason'] is None
    assert attempts == [(person, organization, subject, body.operation_id)] * 2
    assert receipt['state'] == 'correction_pending'


@pytest.mark.asyncio
async def test_invalid_correction_key_cannot_create_pending_delivery():
    from bt_contracts.service.brand_assessment.v1 import Command

    module = next(item for item in discover(MODULES) if item.id == 'L17.brand-assessment')
    command = Command(schema_version='brand-assessment.v1', operation_id='test correction',
                      kind='correct', subject_id='test-request', watch_id='test-watch',
                      actor_id='test-assessor', organization_id='test-brand',
                      expected_revision=1, assignment_revision=1, capability_revision=1,
                      request_revision=1, reason='Revise finish')
    record = {**command.model_dump(), 'state': 'claimed', 'claimant': command.actor_id,
              'revision': 1, 'source_assignment_revision': 1}
    facts = {**record, 'assignment_revision': 1, 'request_state': 'submitted',
             'option_snapshots': [
                 dict(dimension=dimension, option_id='test-option', option_revision=1)
                 for dimension in module.load('postgres.py:CORRECTION_DIMENSIONS')
             ]}

    class Database:
        async def execute(self, query, values=()):
            if query.startswith('SELECT body FROM l17_records'):
                return SimpleNamespace(fetchone=lambda: [json.dumps(record)])
            if query.startswith('SELECT digest,body FROM l17_receipts'):
                return SimpleNamespace(fetchone=lambda: None)
            assert query in ('BEGIN IMMEDIATE', 'ROLLBACK')

    async def authority(*args, **kwargs):
        return facts

    store = module.load('postgres.py:Store')(Database(), None)
    store.authority = authority
    with pytest.raises(module.load('postgres.py:Rejected'), match='invalid_correction_key'):
        await store.command(command)


@pytest.mark.asyncio
@pytest.mark.parametrize('conflict', [None, 'revision', 'operation', 'watch', 'lost_final_receipt'])
async def test_recovery_outage_conflict_acknowledgement_and_duplicate(conflict):
    succeeds = conflict is None
    module = next(item for item in discover(MODULES)
                  if item.id == 'L17.brand-assessment')
    recover = module.load('recovery.py:recover')
    request = json.loads((Path(request_contract.__file__).with_name('fixtures') / 'request.v2.json').read_text())['request']
    configuration = request['configuration']
    dimensions = module.load('postgres.py:CORRECTION_DIMENSIONS')
    snapshots = [
        {'dimension': dimension, 'option_id': configuration['selections'][key]['option_id'],
         'option_revision': configuration['selections'][key]['option_revision']}
        for dimension, key in dimensions.items()
    ]
    command = dict(actor_id='test-person', organization_id=request['brand_id'], subject_id=request['id'],
                   operation_id='test-operation', request_revision=1, watch_id='test-watch',
                   assignment_revision=1, reason='test-reason')
    row = [json.dumps(command), 0, 0, '']
    facts = dict(request_state='submitted', request_revision=1, buyer_id=request['buyer_id'],
                 base_id=configuration['base_model'], caliber_id=configuration['caliber'], option_snapshots=snapshots)
    record = {**command, **facts, 'state': 'correction_pending', 'claimant': command['actor_id'],
              'responsible_operator_id': 'test-responsible'}
    acknowledged = []

    class Database:
        async def execute(self, query, values):
            if 'SELECT body,delivered' in query:
                return SimpleNamespace(fetchone=lambda: row)
            if 'SELECT body FROM l17_records' in query:
                return SimpleNamespace(fetchone=lambda: [json.dumps(record)])
            if 'UPDATE l17_records' in query:
                record.update(json.loads(values[0]))
            else:
                row[2] += 1
                row[3] = values[0]

    class Store:
        db = Database()

        async def authority(self, *args, correction_operation):
            assert correction_operation == command['operation_id']
            return facts

        async def read(self, *args):
            return record.copy()

        _read = read

        def source_changed(self, *args):
            return False

        async def catalog_receipt(self, *args):
            acknowledged.append(args)
            row[1] = 1
            record['state'] = 'correction'

    sent = []

    async def send(actor, subject, organization, operation, body):
        assert actor == command['actor_id']
        sent.append((subject, organization, operation, body))
        if len(sent) == 5:
            assert record['next_actor'] == 'test-responsible'
        if conflict == 'lost_final_receipt' and len(sent) <= 5:
            if len(sent) == 5:
                facts['request_revision'] = 2
            raise TimeoutError('test-lost-receipt')
        if len(sent) == 1:
            raise ConnectionError('test-outage')
        revision = 3 if conflict == 'revision' or len(sent) == 2 else 2
        return dict(operation_id='test-other-operation' if conflict == 'operation' else operation,
                    watch_id='test-other-watch' if conflict == 'watch' else command['watch_id'],
                    acknowledgement=dict(id=str(UUID(int=42)), status='succeeded', resource_id=subject,
                                         request={**request, 'revision': revision}))

    @asynccontextmanager
    async def store_for():
        yield Store()

    now = datetime.now(timezone.utc)
    args = (store_for, command['actor_id'], request['brand_id'], request['id'], command['operation_id'], send)
    for seconds, expected_attempts in (
        (0, 1), (29, 1), (30, 2), (89, 2), (90, 3), (179, 3),
        (180, 3 if succeeds else 4), (299, 3 if succeeds else 4),
        (300, 3 if succeeds else 5),
        (900, 3 if succeeds else 6 if conflict == 'lost_final_receipt' else 5),
    ):
        result = await recover(*args, now + timedelta(seconds=seconds))
        assert len(sent) == expected_attempts
    assert all(attempt == sent[0] for attempt in sent)
    if succeeds or conflict == 'lost_final_receipt':
        assert result['state'] == 'correction'
        assert acknowledged == [('test-operation', request['id'], 1, 2)]
        assert row[2] == (3 if succeeds else 5)
        await recover(*args, now + timedelta(seconds=901))
        assert len(acknowledged) == 1
    else:
        assert result['state'] == 'correction_pending'
        assert result['pending_reason'] == 'catalog_unavailable'
        assert not acknowledged


@pytest.mark.asyncio
async def test_watch_revision_invalidates_retained_assessment():
    module = next(item for item in discover(MODULES)
                  if item.id == 'L17.brand-assessment')
    saved = dict(schema_version='brand-assessment.v1', subject_id='test-request',
        organization_id='test-brand', watch_id='test-watch', watch_revision=1,
        claimant='test-person', state='assessed', request_revision=1,
        capability_revision=1, assignment_revision=1, revision=2,
        assessment_id='test-assessment', lines=[{'id':'test-line'}])
    facts = dict(watch_id='test-watch', watch_revision=2, request_revision=1,
        capability_revision=1, base_id='test-base', caliber_id='test-caliber', option_snapshots=[])

    class Database:
        async def execute(self, *args):
            return SimpleNamespace(fetchone=lambda: [json.dumps(saved)])

    store = module.load('postgres.py:Store')(Database(), None)
    current = await store._read('test-person', 'test-brand', 'test-request', facts)
    assert current['state'] == 'revised'
    assert current['watch_revision'] == 1
    assert current['current_watch_revision'] == 2
    assert 'assessment_id' not in current
    assert store.recover(saved, facts, saved)['state'] == 'revised'


@pytest.mark.asyncio
async def test_correction_uses_published_route_and_both_authorizations(monkeypatch):
    from httpx import Response
    from service_app import sources

    module = next(item for item in discover(MODULES)
                  if item.id == 'L17.brand-assessment')
    provider = module.load('provider.py:Provider')
    subject, organization, operation = (str(UUID(int=n)) for n in range(1, 4))
    command = {'expected_revision': 3, 'reason': 'test-correction', 'selections': {}}

    class Client:
        async def request(self, method, path, *, json, headers):
            assert method == 'POST'
            assert path == f'/v2/customization-requests/{subject}/corrections?organization_id={organization}'
            assert json == command
            assert headers['Authorization'] == 'Bearer test-human'
            assert headers['X-Service-Authorization'] == 'Bearer test-service'
            assert headers['Idempotency-Key'] == operation
            return Response(200, json={'status': 'succeeded'})

    def client(request, destination):
        assert destination == 'catalog'
        return Client()

    monkeypatch.setattr(sources, 'client', client)
    monkeypatch.setattr(sources, 'service_headers', lambda *args: {'Authorization': 'Bearer test-service'})
    request = SimpleNamespace(headers={'Authorization': 'Bearer test-human'})
    actor, watch = (str(UUID(int=n)) for n in (4, 5))

    async def authority(person, brand, request_id):
        assert (person, brand, request_id) == (actor, organization, subject)
        return {'request_revision': 4, 'watch_id': watch}

    assert await provider(request).request_correction(
        actor, subject, organization, operation, command, authority=authority,
    ) == {
        'operation_id': operation, 'watch_id': watch, 'acknowledgement': {'status': 'succeeded'},
    }


@pytest.mark.asyncio
async def test_correction_checks_claimant_deadline_after_followup(monkeypatch):
    import sys
    from bt_contracts.service.brand_assessment.v1 import Command

    module = next(item for item in discover(MODULES) if item.id == 'L17.brand-assessment')
    store_type = module.load('postgres.py:Store')
    request = json.loads((Path(request_contract.__file__).with_name('fixtures') / 'request.v2.json').read_text())['request']
    configuration = request['configuration']
    snapshots = [
        dict(dimension=dimension, **configuration['selections'][key])
        for dimension, key in module.load('postgres.py:CORRECTION_DIMENSIONS').items()
    ]
    now = datetime.now(timezone.utc)
    deadline = now + timedelta(seconds=1)

    class Clock(datetime):
        @classmethod
        def now(cls, tz):
            return now

    monkeypatch.setattr(sys.modules[store_type.__module__], 'datetime', Clock)
    command = Command(schema_version='brand-assessment.v1', kind='correct',
                      operation_id='test-correction', subject_id=request['id'],
                      actor_id='test-assessor', organization_id=request['brand_id'],
                      watch_id='test-watch', expected_revision=1, assignment_revision=1,
                      request_revision=1, capability_revision=1, reason='Revise finish')
    record = dict(claimant=command.actor_id, state='claimed', revision=1,
                  organization_id=command.organization_id, watch_id=command.watch_id,
                  watch_revision=1, assignment_revision=1, source_assignment_revision=1)
    facts = dict(watch_id=command.watch_id, watch_revision=1, request_state='submitted',
                 request_revision=1, capability_revision=1, assignment_revision=1,
                 base_id=configuration['base_model'], caliber_id=configuration['caliber'],
                 option_snapshots=snapshots, valid_until=deadline.isoformat())
    statements = []

    class Database:
        async def execute(self, query, values=()):
            statements.append(query)
            if query.startswith('SELECT digest'):
                return SimpleNamespace(fetchone=lambda: None)
            if query.startswith('SELECT body'):
                return SimpleNamespace(fetchone=lambda: [json.dumps(record)])

    async def authority(*_, **kwargs):
        return facts

    async def followup(*_):
        nonlocal now
        now = deadline
        return 'test-followup'

    store = store_type(Database(), None, followup)
    store.authority = authority
    with pytest.raises(module.load('postgres.py:Rejected'), match='stale'):
        await store.command(command)
    assert statements[-1] == 'ROLLBACK'
    assert all(statement.startswith(('SELECT', 'BEGIN', 'ROLLBACK')) for statement in statements)
