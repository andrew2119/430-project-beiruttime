"""Orders mounts each current producer and preserves unavailable dependencies."""

import json
import sys
from importlib import import_module
from pathlib import Path
from types import ModuleType, SimpleNamespace
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from bt_runtime.app.settings import Settings
from bt_runtime.modules import Module


ROOT = Path(__file__).resolve().parents[4]


def load(folder, lane, entrypoint):
    return Module(id=lane + '.' + folder, root=ROOT / 'services/orders/modules' / folder,
                  routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=()).load(entrypoint)


@pytest.mark.asyncio
async def test_native_producer_routes_are_mounted(monkeypatch):
    monkeypatch.setenv('BT_MODULES_PATH', str(ROOT / 'services/orders/modules'))
    monkeypatch.setenv('BT_DATABASE_URL', 'postgresql://unused/unused')
    monkeypatch.setenv('BT_SERVICE_NAME', 'orders')
    monkeypatch.setenv('BT_NATIVE_CALLBACK_CAPTURE', '1')
    from service_app.bootstrap import CurrentSources
    from service_app.main import create_app
    ports = CurrentSources(
        job_allocation_authority=object(), brand_job_current_reader=object(),
        custody_current_reader=object(), refund_current_provider=object(), release_current_provider=object(),
    )
    binding = ModuleType('orders_test_current_sources')
    binding.current_sources = lambda settings: ports
    monkeypatch.setitem(sys.modules, binding.__name__, binding)
    monkeypatch.setenv('BT_ORDERS_CURRENT_SOURCES_FACTORY', binding.__name__ + ':current_sources')
    app = create_app()
    routes = {(method, route.path) for route in app.routes for method in route.methods}
    assert ('POST', '/internal/v3/money-operations/recover') in routes
    assert ('POST', '/internal/v3/job-allocations') in routes
    assert ('GET', '/internal/v3/job-allocations/operations/{operation_key}') in routes
    for name, provider in vars(ports).items():
        assert getattr(app.state, name) is provider
    assert callable(app.state.release_reservation_guard)
    assert callable(app.state.release_settlement_guard)
    assert app.state.native_callback_capture_enabled is True
    paths = {path for _, path in routes}
    assert {'/v1/refunds', '/v1/releases', '/v1/custody/{order_id}', '/v3/job-allocations',
            '/internal/v1/brand-jobs', '/internal/v1/service-jobs/paid-scope',
            '/v3/orders/{order_id}/operation-evidence',
            '/v3/orders/{order_id}/refund-evidence/{operation_id}'} <= paths
    order, operation, organization = uuid4(), uuid4(), uuid4()
    command = {
        'operation_id': str(operation), 'subject_id': str(order), 'watch_id': str(uuid4()),
        'actor_id': str(uuid4()), 'organization_id': str(organization), 'quote_id': str(uuid4()),
        'expected_revision': 1, 'quote_revision': 1, 'policy_revision': 1,
    }
    commands = {
        '/internal/v1/brand-jobs': command,
        '/internal/v1/service-jobs/paid-scope': command | {'kind': 'repair'},
        '/v1/releases': command | {'recipient_id': str(uuid4()), 'recipient_revision': 1},
    }
    journey = (
        ('POST', '/internal/v3/job-allocations'),
        ('GET', f'/internal/v3/job-allocations/operations/{operation}'),
        ('POST', '/internal/v1/brand-jobs'),
        ('POST', '/internal/v1/service-jobs/paid-scope'),
        ('GET', f'/internal/v1/brand-jobs/operations/{operation}'),
        ('POST', f'/internal/v1/brand-jobs/operations/{operation}/recover'),
        ('POST', '/internal/v1/custody/commands'),
        ('GET', f'/v1/custody/{order}'),
        ('GET', f'/internal/v1/custody/{order}/operations/{operation}'),
        ('GET', f'/v1/releases/{order}'),
        ('POST', '/v1/releases'),
        ('GET', f'/v1/releases/operations/{operation}'),
        ('POST', f'/v1/releases/operations/{operation}/recover'),
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://127.0.0.1:8105',
                           timeout=5, follow_redirects=False) as client:
        for method, path in journey:
            response = await client.request(method, path, params={'organization_id': str(organization)},
                                            json=commands.get(path))
            assert response.status_code == 401, (method, path, response.status_code)


@pytest.mark.asyncio
@pytest.mark.parametrize('capture_enabled', [False, True])
async def test_configured_native_factory_installs_orders_composition(monkeypatch, capture_enabled):
    from bt_runtime.app import db

    async def create_pool(*args):
        async def close():
            pass

        return SimpleNamespace(close=close)

    monkeypatch.setattr(db, 'create_pool', create_pool)
    monkeypatch.setenv('BT_MODULES_PATH', str(ROOT / 'services/orders/modules'))
    monkeypatch.setenv('BT_DATABASE_URL', 'postgresql://unused/unused')
    monkeypatch.setenv('BT_SERVICE_NAME', 'orders')
    monkeypatch.setenv('BT_NATIVE_CALLBACK_CAPTURE', '1' if capture_enabled else '0')
    monkeypatch.delenv('BT_ORDERS_CURRENT_SOURCES_FACTORY', raising=False)
    manifest = json.loads((ROOT / 'scripts/native-services.json').read_text())
    orders = next(service for service in manifest['services'] if service['name'] == 'orders')
    module, factory = orders['factory'].split(':')
    app = getattr(import_module(module), factory)()

    async with app.router.lifespan_context(app):
        for name in ('job_allocation_authority', 'brand_job_current_reader', 'custody_current_reader',
                     'refund_current_provider', 'release_current_provider', 'money_policy_reader'):
            assert getattr(app.state, name) is not None
        assert callable(app.state.release_reservation_guard)
        assert callable(app.state.release_settlement_guard)
        assert app.state.native_callback_capture_enabled is capture_enabled


@pytest.mark.asyncio
async def test_refund_without_current_provider_is_unavailable():
    journal = load('refunds', 'L24', 'journal.py:Journal')(None, None)
    refused = load('refunds', 'L24', 'domain.py:Refused')
    with pytest.raises(refused, match='unavailable'):
        await journal.lookup(uuid4(), uuid4(), uuid4())


@pytest.mark.asyncio
async def test_job_without_current_provider_cannot_write():
    provider = load('brand-jobs', 'L21', 'native.py:CurrentProviders')(None, None)
    with pytest.raises(ConnectionError, match='job_sources_unavailable'):
        await provider.resolve(None, create=True, request_id='test-request')


@pytest.mark.asyncio
async def test_canonical_movement_uses_original_payment_and_exact_receipt():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from service_app import movement_sources

    order_id, watch_id, buyer_id, seller_id, quote_id, basis_id, attempt_id, receipt_id = (
        uuid4() for _ in range(8)
    )
    command = SimpleNamespace(
        operation_id=uuid4(), subject_id=order_id, watch_id=watch_id, actor_id=uuid4(), organization_id=None,
        expected_revision=3, quote_id=quote_id, quote_revision=2, basis_id=basis_id, source_revision=4,
        amount_minor=5000,
    )
    order = {'id': order_id, 'order_kind': 'sale', 'revision': 9}
    tx = SimpleNamespace(fetchval=AsyncMock(side_effect=[attempt_id, True]))
    policy = AsyncMock()

    def recipient(owner):
        destination_id = uuid4()
        return {'id': destination_id, 'owner_id': owner, 'organization_id': None, 'revision': 2,
                'route': 'card', 'reference': 'SIM-RECIPIENT-' + str(destination_id)}

    refund_recipient = AsyncMock(return_value=recipient(buyer_id))
    refund, reader, producer = await movement_sources.refund_movement(
        tx, order, SimpleNamespace(command=command, buyer_id=buyer_id), refund_recipient, policy,
    )
    assert (refund.original_payment_attempt_id, refund.source_id, refund.amount_minor) == (attempt_id, basis_id, 5000)
    assert (refund.expected_revision, refund.source_revision) == (order['revision'], command.source_revision)
    assert refund.destination.owner_id == buyer_id
    refund_recipient.assert_awaited_once_with(tx, command, attempt_id)
    assert reader is policy and producer == 'trust'

    source = SimpleNamespace(total_minor=5300, business_fee_minor=250, buyer_fee_minor=150, shipping_minor=100,
                             tax_minor=50, receipt=SimpleNamespace(source_id=receipt_id, source_revision=6),
                             recipient_owner_id=seller_id)
    release_recipient = AsyncMock(return_value=recipient(seller_id))
    release, reader, producer = await movement_sources.release_movement(
        tx, order, command, source, release_recipient, policy,
    )
    assert (release.source_id, release.source_revision, release.amount_minor) == (receipt_id, 6, 5300)
    assert release.expected_revision == order['revision']
    assert release.release_amounts.business_fee_minor == 0
    assert release.release_amounts.transfer_minor == 5000
    release_recipient.assert_awaited_once_with(tx, command, source)
    assert reader is policy and producer == 'trust'


@pytest.mark.asyncio
async def test_default_composition_reads_bound_refund_authority(monkeypatch):
    from unittest.mock import AsyncMock
    from types import SimpleNamespace

    from service_app.bootstrap import deployed_sources

    monkeypatch.delenv('BT_ORDERS_CURRENT_SOURCES_FACTORY', raising=False)
    owner = ModuleType('orders_test_refund_source')
    owner.refund_authority = AsyncMock()
    monkeypatch.setitem(sys.modules, owner.__name__, owner)
    monkeypatch.setenv('BT_ORDERS_REFUND_SOURCE_PORTS', owner.__name__)
    composition = deployed_sources(Settings(service_name='orders', database_url='postgresql://unused/unused',
                                            modules_path=ROOT / 'services/orders/modules'))
    binding = dict(zip(('actor_id', 'organization_id', 'subject_id', 'watch_id'), (uuid4() for _ in range(4))))
    command = SimpleNamespace(**binding)
    tx = object()
    owner.refund_authority.return_value = binding | {'can_refund': True, 'current_assignment': True}
    proof = await composition.refund_current_provider.authority(tx, command)
    assert proof.subject_id == command.subject_id and proof.can_refund
    owner.refund_authority.assert_awaited_once_with(tx, command)

    owner.refund_authority.return_value['can_refund'] = 'true'
    with pytest.raises(ConnectionError, match='refund_source_invalid'):
        await composition.refund_current_provider.authority(tx, command)
    with pytest.raises(ConnectionError, match='refund_source_unavailable'):
        await composition.refund_current_provider.facts(tx, command)


@pytest.mark.asyncio
async def test_native_composition_routes_current_scope_without_optional_modules(monkeypatch):
    from unittest.mock import AsyncMock

    from service_app.bootstrap import deployed_sources

    monkeypatch.delenv('BT_ORDERS_CURRENT_SOURCES_FACTORY', raising=False)
    for owner in ('CATALOG', 'SERVICE_OPERATIONS', 'CUSTODY', 'TRUST'):
        monkeypatch.delenv(f'BT_ORDERS_{owner}_SOURCE_PORTS', raising=False)
    transport = SimpleNamespace(read=AsyncMock(side_effect=ConnectionError('upstream_unavailable')))
    sources = deployed_sources(Settings(service_name='orders', database_url='postgresql://unused/unused',
                                        modules_path=ROOT / 'services/orders/modules'), transport=transport)
    tx = object()
    for kind, destination in [('customization_job', 'catalog'), ('service_job', 'service-operations')]:
        allocation = SimpleNamespace(order_kind=kind, order_id=uuid4())
        with pytest.raises(ConnectionError, match='upstream_unavailable'):
            await sources.job_allocation_authority.decision(tx, allocation, recovery=True)
        transport.read.assert_awaited_with(tx, destination, 'allocation_decision',
                                           {'allocation': allocation, 'recovery': True})
        with pytest.raises(ConnectionError, match='upstream_unavailable'):
            await sources.job_allocation_authority.decision(tx, allocation, recovery=False)
        transport.read.assert_awaited_with(tx, destination, 'authorize_orders_allocation_grant',
                                           {'allocation': allocation, 'recovery': False})
    transport.read.reset_mock()
    assert await sources.dispute_hold_authority(tx, SimpleNamespace(kind='open'), replay=False)
    transport.read.assert_not_awaited()
    intent = SimpleNamespace(kind='refund')
    with pytest.raises(ConnectionError, match='upstream_unavailable'):
        await sources.dispute_hold_authority(tx, intent, replay=True)
    transport.read.assert_awaited_once_with(tx, 'trust', 'dispute_hold_authority', {'intent': intent, 'replay': True})


@pytest.mark.asyncio
@pytest.mark.parametrize('case', ('valid', 'wrong_binding', 'short_fence', 'expired', 'denied', 'missing'))
async def test_authority_transport_requires_exact_current_fence(monkeypatch, case):
    from datetime import datetime, timedelta, timezone
    from hashlib import sha256
    from unittest.mock import AsyncMock

    from httpx import Response
    from service_app import authority_transport

    cutoff = datetime.now(timezone.utc)
    tx = SimpleNamespace(is_in_transaction=lambda: True, fetchval=AsyncMock(side_effect=[
        cutoff, cutoff if case == 'expired' else cutoff - timedelta(milliseconds=1),
    ]))
    order_id = uuid4()

    def reply(method, path, *, headers, content):
        assert method == 'POST' and path == '/internal/v1/test-custody-authority'
        assert headers['Authorization'] == 'Bearer test-service'
        body = json.loads(content)
        assert body['method'] == 'custody_current' and body['binding'] == {'order_id': str(order_id)}
        if case in {'denied', 'missing'}:
            return Response(403 if case == 'denied' else 404)
        return Response(200, json={
            'binding_hash': 'wrong' if case == 'wrong_binding' else sha256(content).hexdigest(),
            'held_until': cutoff.isoformat() if case == 'short_fence' else body['hold_until'],
            'result': {'order_id': str(order_id)},
        })

    monkeypatch.setattr(authority_transport, 'delivery_headers', lambda destination: {
        'Authorization': 'Bearer test-service',
    })
    monkeypatch.setenv('BT_TRUST_ORDERS_AUTHORITY_PATH', '/internal/v1/test-custody-authority')
    transport = authority_transport.AuthorityTransport()
    transport.clients['trust'] = SimpleNamespace(request=AsyncMock(side_effect=reply))
    invocation = transport.read(tx, 'trust', 'custody_current', {'order_id': order_id})
    if case == 'valid':
        assert await invocation == {'order_id': str(order_id)}
    else:
        with pytest.raises(PermissionError if case == 'denied' else ConnectionError):
            await invocation


@pytest.mark.asyncio
async def test_execution_grant_attestation_redeems_in_orders_transaction(monkeypatch):
    from unittest.mock import AsyncMock

    from service_app.current_sources import JobSources, SourcePorts

    monkeypatch.delenv('BT_ORDERS_CATALOG_SOURCE_PORTS', raising=False)
    transport = SimpleNamespace(read=AsyncMock(return_value=True))
    sources = JobSources(SourcePorts('catalog', transport, 'catalog'), None)
    order_id, grant_id = uuid4(), uuid4()
    command = SimpleNamespace(operation_id='test-job-operation', execution_grant_id=str(grant_id))
    scope = SimpleNamespace(order_id=str(order_id), source_revision=2)
    allocation = object()
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=True))

    assert await sources.consume(tx, command, scope, allocation) is True
    transport.read.assert_awaited_once_with(tx, 'catalog', 'authorize_orders_execution_grant', {
        'command': command, 'scope_revision': 2, 'allocation': allocation,
    })
    assert tx.fetchval.await_args.args[1:] == (grant_id, order_id, 'execution', command.operation_id)

    tx.fetchval.return_value = None
    with pytest.raises(PermissionError, match='job_grant_already_redeemed'):
        await sources.consume(tx, command, scope, allocation)
    tx.fetchval.reset_mock()
    transport.read.return_value = False
    assert await sources.consume(tx, command, scope, allocation) is False
    tx.fetchval.assert_not_awaited()


@pytest.mark.asyncio
async def test_missing_fenced_provider_does_not_send_authority_requests(monkeypatch):
    from service_app.authority_transport import AuthorityTransport

    monkeypatch.delenv('BT_TRUST_ORDERS_AUTHORITY_PATH', raising=False)
    transport = AuthorityTransport()
    with pytest.raises(ConnectionError, match='authority_source_unconfigured'):
        await transport.read(object(), 'trust', 'refund_authority', {})
    assert not transport.clients
