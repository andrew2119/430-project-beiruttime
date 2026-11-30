"""Private event admission preserves the standard ingress and request ceiling."""

import asyncio
import base64
import hashlib
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient
from starlette.routing import Match

from bt_contracts_core.models import EventEnvelope
from bt_runtime import event_http
from bt_runtime.app.settings import Settings
from service_app.data_ingress import EVENT_PATH
from service_app.main import create_app


@pytest.mark.parametrize(('path', 'handler', 'operation_id'), [
    ('/operations/operations', 'lookup', 'operations'),
    ('/operations', 'lookup', 'operations'),
    ('/export', 'lookup', 'export'),
    ('/producer-facts', 'lookup', 'producer-facts'),
    ('/operations/ordinary', 'lookup', 'ordinary'),
    ('/operations/export', 'lookup', 'export'),
    ('/operations/operations/export', 'export', 'operations'),
    ('/operations/producer-facts', 'lookup', 'producer-facts'),
    ('/operations/operations/producer-facts', 'producer_facts', 'operations'),
    ('/ordinary/export', 'export', 'ordinary'),
    ('/ordinary/producer-facts', 'producer_facts', 'ordinary'),
])
def test_operation_ids_resolve_to_the_intended_route(path, handler, operation_id):
    app = create_app(Settings(database_url='postgresql://unused/unused', service_name='identity'))
    module = next(module for module in app.state.modules if module.id == 'L19.data-requests')
    router = module.load('routes.py:router')
    scope = {'type': 'http', 'method': 'GET', 'path': '/v1/data-requests' + path}
    endpoint = next(child for match, child in (route.matches(scope) for route in router.routes)
                    if match == Match.FULL)
    assert endpoint['endpoint'].__name__ == handler
    assert endpoint['path_params'] == {'operation_id': operation_id}


@pytest.mark.asyncio
async def test_data_request_rejects_boolean_revision():
    app = create_app(Settings(database_url='postgresql://unused/unused', service_name='identity'))
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        response = await client.post('/v1/data-requests', json={
            'schema_version': 'data-requests.v1',
            'operation_id': 'test-boolean-revision',
            'kind': 'delete',
            'expected_revision': False,
        })
    assert response.status_code == 422


def test_producer_keys_reject_shared_and_duplicate_credentials(monkeypatch):
    from service_app.main import data_request_producer_keys

    public = rsa.generate_private_key(public_exponent=65537, key_size=2048).public_key()
    pem = public.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    monkeypatch.setenv('BT_DATA_REQUEST_CATALOG_PUBLIC_KEY', pem.replace('\n', r'\n'))
    with pytest.raises(ValueError, match='dedicated producer public key'):
        data_request_producer_keys(Settings(service_auth_public_key=pem))

    settings = Settings(service_auth_public_key='')
    assert data_request_producer_keys(settings)['catalog'].public_numbers() == public.public_numbers()
    monkeypatch.setenv('BT_DATA_REQUEST_ELIGIBILITY_PUBLIC_KEY',
                       public.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.PKCS1).decode())
    with pytest.raises(ValueError, match='dedicated producer public key'):
        data_request_producer_keys(settings)


@pytest.mark.asyncio
async def test_large_authenticated_part_reaches_private_ingress(monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    shared = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def public_pem(signing_key):
        return signing_key.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()

    monkeypatch.setenv('BT_DATA_REQUEST_CATALOG_PUBLIC_KEY', public.decode())
    monkeypatch.setenv('BT_DATA_REQUEST_ELIGIBILITY_PUBLIC_KEY', public_pem(other))
    monkeypatch.delenv('BT_DATA_REQUEST_PRICING_PUBLIC_KEY', raising=False)
    settings = Settings(database_url='postgresql://unused/unused', service_name='identity',
                        service_auth_public_key=public_pem(shared))
    app = create_app(settings)
    app.state.pool = None
    calls = []

    module = next(module for module in app.state.modules if module.id == 'L19.data-requests')
    transport = __import__(module.load('transport.py:export_part').__module__, fromlist=['export_part'])
    digests = {}

    class Transaction:
        async def execute(self, sql, event_id, digest):
            digests[event_id] = digest

        async def fetchval(self, sql, event_id):
            return digests[event_id]

    @asynccontextmanager
    async def transaction(pool):
        yield Transaction()

    async def consume(tx, consumer, event, handler):
        if event.id in digests:
            return False
        await handler(tx, event)
        calls.append((consumer, event.type))
        return True

    admitted = []

    async def locked_operation(tx, operation, *, source_work):
        assert source_work
        return {'kind': 'export', 'export_expires_at': None, 'subject_id': 'test-subject'}

    async def admit(tx, operation, domain, content, revision):
        admitted.append((operation, domain, len(content), revision))

    async def assemble(tx, body):
        pass

    monkeypatch.setattr(event_http, 'unit_of_work', transaction)
    monkeypatch.setattr(event_http, 'consume', consume)
    monkeypatch.setattr(transport, 'unit_of_work', transaction)
    monkeypatch.setattr(transport, 'consume', consume)
    monkeypatch.setattr(transport, 'locked_operation', locked_operation)
    monkeypatch.setattr(transport, 'admit', admit)
    monkeypatch.setattr(transport, 'assemble', assemble)
    standard_events = []

    async def standard_handler(tx, event):
        standard_events.append(event.id)

    app.include_router(event_http.build_event_router('proof',
                                                     {'foundation.proof.v1': ('catalog', standard_handler)}))

    now = datetime.now(timezone.utc)
    def credentials(signing_key, subject='catalog'):
        token = jwt.encode(dict(sub=subject, iss=settings.auth_issuer, aud='identity', type='service',
                                iat=now, exp=now + timedelta(seconds=60)), signing_key, algorithm='RS256')
        return {'Authorization': 'Bearer ' + token}

    headers = credentials(key)
    shared_headers = credentials(shared)
    content = b'x' * (20 * 1024 * 1024)
    event = EventEnvelope(type='data-requests.catalog.export-part.v1', source='catalog', subject='test-subject',
                          request_id='test-ingress', data={
                              'operation_id': 'test-export', 'expected_revision': 1,
                              'content_base64': base64.b64encode(content).decode(),
                              'sha256': hashlib.sha256(content).hexdigest(),
                          }).model_dump(mode='json')
    standard_path = '/internal/v1/events'
    proof = {**event, 'type': 'foundation.proof.v1', 'data': {}}
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        assert (await client.post(standard_path, json=proof, headers=shared_headers)).json() == {'accepted': True}
        assert (await client.post(standard_path, json=event, headers=headers)).status_code == 413
        receipt = {**event, 'type': 'data-requests.catalog.receipt.v1', 'data': {}}
        async def unread_body():
            pytest.fail('Rejected producer credentials must leave the request body unread')
            yield b'test-body'

        for rejected_headers, expected in (
            ({}, 401),
            (shared_headers, 401),
            (credentials(other), 401),
            (credentials(key, 'eligibility'), 401),
            (credentials(shared, 'pricing'), 503),
            ({'Authorization': 'Bearer test-invalid-token'}, 401),
        ):
            denied = await client.post(EVENT_PATH, content=unread_body(), headers=rejected_headers)
            assert denied.status_code == expected
            assert denied.headers['cache-control'] == 'no-store'

        foreign_type = {**receipt, 'type': 'data-requests.eligibility.receipt.v1'}
        foreign_source = {**receipt, 'source': 'eligibility'}
        for mismatched in (foreign_type, foreign_source):
            assert (await client.post(EVENT_PATH, json=mismatched, headers=headers)).status_code == 403
        for event_type in (event['type'], 'data-requests.catalog.receipt.v1'):
            foreign = {**event, 'type': event_type, 'subject': 'test-foreign-subject'}
            assert (await client.post(EVENT_PATH, json=foreign, headers=headers)).status_code == 403
        assert (await client.post(EVENT_PATH, json=event, headers=headers)).json() == {'accepted': True}
        assert (await client.post(EVENT_PATH, json=event, headers=headers)).json() == {'accepted': False}
        changed = {**event, 'data': {**event['data'], 'expected_revision': 2}}
        assert (await client.post(EVENT_PATH, json=changed, headers=headers)).status_code == 409
    assert calls == [('proof', 'foundation.proof.v1'), ('identity-data-requests', event['type'])]
    assert [str(event_id) for event_id in standard_events] == [proof['id']]
    assert admitted == [('test-export', 'catalog', len(content), 1)]


@pytest.mark.asyncio
@pytest.mark.parametrize('key', [None, 'test-invalid-signing-key'])
async def test_configured_destination_without_signing_stays_pending(monkeypatch, key):
    from fastapi import FastAPI
    from service_app import main

    if key is None:
        monkeypatch.delenv('BT_SERVICE_AUTH_PRIVATE_KEY', raising=False)
    else:
        monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', key)
    monkeypatch.setenv('BT_CATALOG_API_URL', 'http://test')
    stub = FastAPI()
    # A claim would require a pool. With signing unavailable the relay stays idle.
    stub.state.pool = None
    stub.state.modules = []
    monkeypatch.setattr(main, 'foundation_app', lambda settings: stub)
    app = create_app(Settings(database_url='postgresql://unused/unused'))
    async with app.router.lifespan_context(app):
        relay = app.state.data_request_relay
        assert await relay.tick() == 0
        assert 'data-request:catalog' not in relay.clients


@pytest.mark.asyncio
async def test_native_composition_delivers_local_commands_without_service_credentials(monkeypatch):
    from types import SimpleNamespace

    from fastapi import FastAPI
    from service_app import main

    monkeypatch.delenv('BT_SERVICE_AUTH_PRIVATE_KEY', raising=False)
    monkeypatch.delenv('BT_IDENTITY_API_URL', raising=False)
    stub = FastAPI()
    stub.state.pool = object()
    received = []
    blocked = False
    cancelled = asyncio.Event()

    async def consume_event(pool, event):
        assert pool is stub.state.pool
        received.append(event)
        if blocked:
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()

    def load(reference):
        assert reference == 'transport.py:consume_event'
        return consume_event

    stub.state.modules = [SimpleNamespace(id='L19.data-requests', load=load)]
    monkeypatch.setattr(main, 'foundation_app', lambda settings: stub)
    app = create_app(Settings(database_url='postgresql://unused/unused'))
    event = EventEnvelope(type='data-requests.command.v1', source='identity', subject='test-subject',
                          request_id='test-local-command', data={'operation_id': 'test-local'})
    async with app.router.lifespan_context(app):
        relay = app.state.data_request_relay
        destination = 'data-request:identity'
        client = relay.clients[destination]

        async def deliver():
            return await client.request('POST', '/internal/v1/events',
                json=event.model_dump(mode='json'), headers=relay.headers(destination))

        blocked = True
        client.timeout = 0.01
        task = asyncio.create_task(deliver())
        try:
            done, _ = await asyncio.wait({task}, timeout=1)
            assert task in done
            with pytest.raises(TimeoutError):
                await task
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        assert cancelled.is_set()
        blocked = False
        result = await deliver()
        assert result.status_code == 204
    assert received == [event, event]


@pytest.mark.asyncio
async def test_native_event_key_and_service_origins_enable_authenticated_delivery(monkeypatch):
    from fastapi import FastAPI
    from service_app import main

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption())
    monkeypatch.delenv('BT_SERVICE_AUTH_PRIVATE_KEY', raising=False)
    monkeypatch.setenv('BT_EVENT_PRIVATE_KEY', private.decode().replace('\n', r'\n'))
    domains = ('catalog', 'auction', 'pricing', 'orders', 'eligibility',
               'service-operations', 'communications', 'trust')
    for domain in domains:
        monkeypatch.delenv('BT_' + domain.upper().replace('-', '_') + '_API_URL', raising=False)
    monkeypatch.setenv('BT_CATALOG_API_URL', 'http://test-catalog:8000')
    stub = FastAPI()
    stub.state.pool = None
    stub.state.modules = []
    monkeypatch.setattr(main, 'foundation_app', lambda settings: stub)
    origins = {}

    class Client:
        def __init__(self, domain, origin, *, timeout, concurrency):
            origins[domain] = origin
            self.timeout = timeout

        async def aclose(self):
            pass

    monkeypatch.setattr(main, 'DependencyClient', Client)
    settings = Settings(database_url='postgresql://unused/unused', service_auth_public_key=public.decode())
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        relay = app.state.data_request_relay
        assert set(relay.clients) == {'data-request:' + domain for domain in domains}
        for domain in domains:
            assert origins[domain] == f"http://{'test-catalog' if domain == 'catalog' else domain}:8000"
            bearer = relay.headers('data-request:' + domain)['Authorization'].removeprefix('Bearer ')
            claims = jwt.decode(bearer, public, algorithms=['RS256'], audience=domain, issuer=settings.auth_issuer)
            assert (claims['sub'], claims['type']) == ('identity', 'service')

    unrelated = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    settings.service_auth_public_key = unrelated.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    assert main.data_request_signing_key(settings) is None
