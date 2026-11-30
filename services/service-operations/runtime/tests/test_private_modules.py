"""Production module discovery and private transport boundaries."""
from pathlib import Path
from httpx import ASGITransport, AsyncClient
import pytest
from service_app.main import create_app
from bt_runtime.app.settings import Settings

RUNTIME = Path(__file__).resolve().parents[1]
MODULES = RUNTIME / 'modules'
if not MODULES.is_dir():
    MODULES = RUNTIME.parent / 'modules'


@pytest.mark.asyncio
async def test_private_routes_are_mounted_and_require_authentication():
    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=MODULES))
    paths = {route.path for route in app.routes}
    for path in ('/internal/v1/quality/records', '/internal/v1/authorized-work/commands',
                 '/internal/v1/brand-assessments/{assessment_id}/current',
                 '/internal/v1/service-cases/{case_id}/diagnosis', '/v1/maintenance/requests',
                 '/v1/case-lines/{request_id}/acceptance'):
        assert path in paths
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        for path in ('/internal/v1/quality/jobs/00000000-0000-0000-0000-000000000001/current',
                     '/internal/v1/authorized-work/subjects/00000000-0000-0000-0000-000000000001',
                     '/v1/maintenance/context/00000000-0000-0000-0000-000000000001'):
            assert (await client.get(path)).status_code == 401


@pytest.mark.asyncio
async def test_work_rejection_preserves_confirmation_in_production_envelope(monkeypatch):
    from types import SimpleNamespace
    from bt_contracts.service.authorized_work import fixtures, v1
    from service_app.modules import discover
    from service_app.sources import principal

    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=MODULES))
    module = next(item for item in discover(MODULES) if item.id == 'L19.authorized-work')
    store = module.load('postgres.py:Store')
    rejected = module.load('store.py:Rejected')
    command = v1.Command.model_validate(fixtures.command())
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=command.actor_id,
                                                   organization_id=command.organization_id))

    async def current_actor():
        return actor

    async def execute(self, body, *scope, **kwargs):
        assert body.operation_id == command.operation_id
        raise rejected('paused', not_applied=True)

    app.state.pool = None
    app.dependency_overrides[principal] = current_actor
    monkeypatch.setattr(store, 'execute', execute)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        response = await client.post('/internal/v1/authorized-work/commands',
                                     json=command.model_dump(mode='json'))
    assert response.status_code == 409
    error = response.json()['error']
    assert error['code'] == 'paused'
    assert error['details'] == {'not_applied': True}
    assert error['request_id'] == response.headers['x-request-id']


@pytest.mark.asyncio
async def test_implicit_work_business_and_explicit_record_business(monkeypatch):
    from uuid import UUID
    from fastapi import HTTPException
    from types import SimpleNamespace
    from bt_runtime.principal import CurrentPrincipal
    from service_app import sources

    org = UUID(int=5)
    person = CurrentPrincipal.model_validate(dict(
        actor=dict(subject_id=UUID(int=1), session_id='test-session'),
        organizations=[org], organization_grants=[dict(organization_id=org, permissions=['business.jobs.write'])]))
    request = SimpleNamespace(query_params={}, headers={'Authorization': 'Bearer test-person'},
                              state=SimpleNamespace(request_id='test-request'))

    async def personal(*args):
        return person

    monkeypatch.setattr(sources, 'current_principal', personal)
    monkeypatch.setattr(sources, 'client', lambda *args: None)
    assert (await sources.identity(request)).actor.organization_id is None
    assert (await sources.principal(request)).actor.organization_id == org
    other = UUID(int=6)
    person.organizations.append(other)
    person.organization_grants.append(person.organization_grants[0].model_copy(update={'organization_id': other}))
    with pytest.raises(HTTPException) as denied:
        await sources.principal(request)
    assert denied.value.status_code == 403

    async def selected(request, service, path):
        assert path == f'/internal/v1/principal?organization_id={other}'
        return {**person.model_dump(), 'actor': {**person.actor.model_dump(), 'organization_id': other}}

    monkeypatch.setattr(sources, 'read', selected)
    request.query_params['organization_id'] = str(other)
    assert (await sources.identity(request)).actor.organization_id == other


def test_service_auth_accepts_shared_signing_configuration(monkeypatch):
    from datetime import datetime, timezone
    from types import SimpleNamespace

    import jwt
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from fastapi import HTTPException
    from service_app import sources

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption()).decode())
    settings = Settings(database_url='postgresql://unused/unused', service_auth_public_key='')
    now = int(datetime.now(timezone.utc).timestamp())
    claims = dict(sub='pricing', type='service', iss=settings.auth_issuer,
                  aud='service-operations', iat=now, exp=now + 60)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(settings=settings)), headers={})
    sources.service_verification_key.cache_clear()
    try:
        request.headers['Authorization'] = 'Bearer ' + jwt.encode(claims, key, algorithm='RS256')
        assert sources.service(request, {'pricing'}) == 'pricing'
        with pytest.raises(HTTPException) as denied:
            sources.service(request, {'orders'})
        assert denied.value.status_code == 403
        wrong_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        request.headers['Authorization'] = 'Bearer ' + jwt.encode(claims, wrong_key, algorithm='RS256')
        with pytest.raises(HTTPException) as invalid:
            sources.service(request, {'pricing'})
        assert invalid.value.status_code == 401
    finally:
        sources.service_verification_key.cache_clear()


@pytest.mark.asyncio
@pytest.mark.parametrize('hold_status', [404, 503])
async def test_private_sources_use_bound_reads_and_original_hold_reference(monkeypatch, hold_status):
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from uuid import UUID

    from httpx import Response
    from bt_contracts.service.authorized_work import fixtures, v1
    from service_app import sources

    seen = []

    async def internal_read(request, destination, path, *, boundary, preserve_denial):
        seen.append((destination, path, boundary, preserve_denial))
        return {'test_authority': True}

    class Orders:
        async def request(self, method, path, *, headers, json):
            seen.append((method, path, headers, json))
            return Response(hold_status)

    monkeypatch.setattr(sources, 'internal_read', internal_read)
    def hold_client(request, destination, *, boundary):
        assert (destination, boundary) == ('orders', 'work_hold')
        return Orders()

    monkeypatch.setattr(sources, 'client', hold_client)
    monkeypatch.setattr(sources, 'service_headers', lambda request, destination: {'Authorization': 'Bearer test-service'})
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
    job, actor, organization = (UUID(int=index) for index in range(1, 4))
    await sources.prerequisite(request, 'work_authority', job, actor, organization, datetime.now(timezone.utc))
    assert seen == [
        ('orders', f'/internal/v1/service-work-authority?job_id={job}&actor_id={actor}&organization_id={organization}',
         'work_authority', False),
    ]
    command = v1.Command.model_validate(fixtures.command())
    for _ in range(2):
        with pytest.raises(ConnectionError):
            await sources.prerequisite(request, 'work_hold', command)
    assert seen[1] == seen[2]
    method, path, headers, body = seen[1]
    assert (method, path) == ('POST', '/internal/v1/service-work-holds')
    assert headers['Idempotency-Key'] == body['operation_id'] == str(command.operation_id)


@pytest.mark.asyncio
@pytest.mark.parametrize(('status', 'body', 'unknown'), [
    (200, {'state': 'held'}, False),
    (404, {'error': {'code': 'operation_unknown'}}, True),
    (404, {'error': {'code': 'not_found'}}, False),
    (503, {}, False),
])
async def test_hold_receipt_read_distinguishes_unknown_operation_from_outage(monkeypatch, status, body, unknown):
    from types import SimpleNamespace
    from uuid import UUID

    from httpx import Response
    from service_app import sources

    operation_id = UUID(int=1)

    class Orders:
        async def request(self, method, path, *, headers):
            assert (method, path) == ('GET', f'/internal/v1/service-work-holds/operations/{operation_id}')
            assert headers['Authorization'] == 'Bearer test-service'
            return Response(status, json=body)

    monkeypatch.setattr(sources, 'client', lambda request, destination, *, boundary: Orders())
    monkeypatch.setattr(sources, 'service_headers', lambda request, destination: {'Authorization': 'Bearer test-service'})
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
    if status == 200 or unknown:
        assert await sources.prerequisite(request, 'work_hold_receipt', operation_id) == (None if unknown else body)
    else:
        with pytest.raises(ConnectionError):
            await sources.prerequisite(request, 'work_hold_receipt', operation_id)


@pytest.mark.asyncio
async def test_diagnosis_receipt_lookup_scopes_the_acknowledged_case(monkeypatch):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from uuid import UUID

    from service_app.modules import discover
    from service_app.sources import principal

    person, organization, case, operation, order, other = (UUID(int=i) for i in range(1, 7))
    retained = {'operation_id': str(operation), 'case_id': str(case), 'order_id': str(order),
                'diagnosis': 'Inspection found worn parts', 'status': 'diagnosed'}
    scope = SimpleNamespace(subject_id=person, organization_id=organization)
    allowed = True
    recorded = False

    class Transaction:
        async def fetchval(self, query, *bindings):
            assert "command->>'case_id'=$4" in query
            if recorded and bindings == (operation, person, organization, str(case)):
                return {**retained, 'current': True, 'diagnosis_allowed': True}

    @asynccontextmanager
    async def acquire():
        yield Transaction()

    async def current_actor():
        return SimpleNamespace(actor=scope)

    async def assigned(request, name, *bindings):
        assert name == 'intake_record_access'
        assert bindings == (person, organization, order, 'write')
        return dict(actor_id=person, organization_id=organization, order_id=order,
                    permission='write', allowed=allowed, assignment_revision=1)

    import sys

    module = next(item for item in discover(MODULES) if item.id == 'L17.maintenance-requests')
    lookup = module.load('diagnosis.py:operation')
    monkeypatch.setattr(sys.modules[lookup.__module__], 'prerequisite', assigned)
    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=MODULES))
    app.state.pool = SimpleNamespace(acquire=acquire)
    app.dependency_overrides[principal] = current_actor
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        path = f'/internal/v1/service-cases/{case}/diagnosis/operations/{operation}'
        assert (await client.get(path)).status_code == 404
        recorded = True
        assert (await client.get(path)).json() == {**retained, 'state': 'assessed'}
        assert (await client.get(path.replace(str(case), str(other)))).status_code == 404
        scope.subject_id = other
        assert (await client.get(path)).status_code == 404
        scope.subject_id = person
        allowed = False
        assert (await client.get(path)).status_code == 403


@pytest.mark.asyncio
async def test_quality_reviewer_read_uses_separate_dependency_boundary(monkeypatch):
    from types import SimpleNamespace
    from uuid import UUID

    from service_app import sources

    job, reviewer, organization = (UUID(int=index) for index in range(1, 4))

    async def read(request, destination, path, *, boundary, preserve_denial):
        assert not preserve_denial
        assert destination == 'orders'
        assert boundary == 'quality_reviewer_authority'
        assert path == (f'/internal/v1/service-quality-reviewer-authority?job_id={job}'
                        f'&actor_id={reviewer}&organization_id={organization}')
        return {}

    monkeypatch.setattr(sources, 'internal_read', read)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
    assert await sources.prerequisite(request, 'quality_reviewer_authority', job, reviewer, organization) == {}


@pytest.mark.asyncio
@pytest.mark.parametrize('pin_watch', [False, True])
async def test_work_record_access_uses_separate_dependency_boundary(monkeypatch, pin_watch):
    from types import SimpleNamespace
    from uuid import UUID

    from service_app import sources

    job, reader, organization, watch = (UUID(int=index) for index in range(1, 5))

    async def read(request, destination, path, *, boundary, preserve_denial):
        assert not preserve_denial
        assert destination == 'orders'
        assert boundary == 'work_receipt_access'
        expected = (f'/internal/v1/service-work-receipt-access?job_id={job}'
                    f'&actor_id={reader}&organization_id={organization}')
        assert path == (f'{expected}&watch_id={watch}' if pin_watch else expected)
        return {}

    monkeypatch.setattr(sources, 'internal_read', read)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
    assert await sources.prerequisite(
        request, 'work_receipt_access', job, reader, organization, watch if pin_watch else None) == {}
