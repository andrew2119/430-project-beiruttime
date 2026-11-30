"""Pure route-adapter checks; current identity is supplied at the dependency boundary."""
import importlib.util
import inspect
import sys
from dataclasses import replace
from pathlib import Path
from types import ModuleType, SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from bt_runtime import testing

from test_saved_watches import Provider, command

postgres = testing.database_access

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'services/communications/runtime'))
PACKAGE = 'saved_route_checks'
package = ModuleType(PACKAGE)
package.__path__ = [str(ROOT / 'services/communications/modules/saved-watches')]
sys.modules[PACKAGE] = package
spec = importlib.util.spec_from_file_location(PACKAGE + '.routes', Path(package.__path__[0]) / 'routes.py')
routes = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = routes
spec.loader.exec_module(routes)
from saved_route_checks.store import Store  # noqa: E402


def test_current_owner_route_and_operation_lookup(tmp_path):
    provider = Provider()
    store = Store(tmp_path / 'route.db', provider)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(saved_watches=store)))
    for route in (routes.listing, routes.lookup, routes.save, routes.record):
        assert inspect.signature(route).parameters['owner'].default.dependency is routes.actor
    result = routes.save(routes.Command(**command()), request, 'watch-1', 'buyer-1')
    assert routes.lookup(request, 'save-1', 'buyer-1') == result
    with pytest.raises(routes.PublicError) as missing:
        routes.lookup(request, 'save-1', 'buyer-2')
    assert missing.value.status == 404
    assert routes.listing(request, 'buyer-2', 0, 20)['total'] == 0
    assert routes.record(request, 'watch-1', 'buyer-2')['revision'] == 0
    with pytest.raises(routes.PublicError) as stale:
        routes.save(routes.Command(**command(operation='save-2')), request, 'watch-1', 'buyer-1')
    assert stale.value.status == 409
    with pytest.raises(ValidationError):
        routes.Command(**{**command(), 'owner': 'buyer-2'})
    provider.allowed = False
    with pytest.raises(routes.PublicError) as denied:
        routes.listing(request, 'buyer-1', 0, 20)
    assert denied.value.status == 403
    del request.app.state.saved_watches
    with pytest.raises(routes.PublicError) as unavailable:
        routes.listing(request, 'buyer-1', 0, 20)
    assert unavailable.value.status == 503
    store.close()


def test_scheduled_worker_pages_canonical_watches(tmp_path):
    import importlib
    worker = importlib.import_module(PACKAGE + '.workers')
    provider = Provider()
    store = Store(tmp_path / 'worker.db', provider)
    store.save('buyer-1', 'buyer-1', 'watch-1', command())
    store.save('buyer-1', 'buyer-1', 'watch-2', command(operation='save-2'))
    first = worker.tick(store, '2026-11-17T11:30:00Z', limit=1)
    assert first['next'] == 'watch-1' and first['pending'] == 0
    second = worker.tick(store, '2026-11-17T11:30:01Z', after=first['next'], limit=1)
    assert second['next'] == 'watch-2' and len(provider.notices) == 2
    assert worker.tick(store, '2026-11-17T11:30:02Z', after=second['next'], limit=1)['next'] == ''
    store.close()


@pytest.mark.asyncio
async def test_native_occurrence_fanout_retains_cursor_across_bounded_pages():
    from saved_route_checks.native import fanout

    class Transaction:
        def __init__(self):
            self.cursor = ''
            self.completed = False
            self.notices = []
            self.sizes = []

        async def fetchrow(self, statement, watch):
            if not self.completed:
                return dict(id=1, watch='watch-1', kind='price', event_id='price-1',
                            after_owner=self.cursor, scheduled_end=None,
                            payload='{"revision":4,"occurred_at":"2026-11-17T10:00:00Z","sample":false}')

        async def fetch(self, statement, watch, kind, cursor, revision, limit):
            assert (watch, kind, revision, limit) == ('watch-1', 'price', 4, 32)
            return [dict(owner=owner, revision=1, eligible=owner != 'buyer-31')
                    for owner in (f'buyer-{number:02}' for number in range(40)) if owner > cursor][:limit]

        async def executemany(self, statement, rows):
            self.sizes.append(len(rows))
            self.notices.extend(row[0] for row in rows)

        async def execute(self, statement, identifier, cursor, completed):
            assert identifier == 1
            self.cursor, self.completed = cursor, completed

    tx = Transaction()
    await fanout(tx)
    await fanout(tx)
    await fanout(tx)
    assert tx.sizes == [31, 8]
    assert tx.completed and len(set(tx.notices)) == 39


@pytest.mark.asyncio
async def test_personal_notice_route_checks_live_principal_before_dispatch():
    from unittest.mock import AsyncMock
    from uuid import uuid4

    import httpx
    from fastapi import FastAPI
    from bt_contracts_core.errors import PublicError
    from fastapi.responses import JSONResponse

    owner = str(uuid4())
    organization = str(uuid4())
    identity = AsyncMock()
    dispatch = AsyncMock()
    fetch = AsyncMock(return_value=[{'payload': '{"kind":"price"}'}])

    async def error_response(_request, error):
        return JSONResponse({'code': error.code}, status_code=error.status)

    app = FastAPI(exception_handlers={PublicError: error_response})
    app.state.identity = SimpleNamespace(request=identity)
    app.state.saved_watches_runtime = SimpleNamespace(execute=dispatch)
    app.state.pool = SimpleNamespace(fetch=fetch)
    app.include_router(routes.router)

    @app.middleware('http')
    async def request_id(request, call_next):
        request.state.request_id = 'test-notice-read'
        return await call_next(request)

    headers = {'Authorization': 'Bearer test-user-session'}
    path = '/v1/saved-watches/notices'
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
        identity.return_value = httpx.Response(401)
        assert (await client.get(path, headers=headers)).status_code == 401
        identity.return_value = httpx.Response(200, json={'actor': {
            'subject_id': owner, 'organization_id': organization, 'session_id': 'test-session',
        }})
        assert (await client.get(path, headers=headers)).status_code == 403
        dispatch.assert_not_awaited()
        fetch.assert_not_awaited()

        identity.return_value = httpx.Response(200, json={'actor': {
            'subject_id': owner, 'session_id': 'test-session',
        }})
        response = await client.get(path, headers=headers)
        assert response.status_code == 200
        assert response.json()['items'] == [{'kind': 'price'}]
        assert identity.call_args.args == ('GET', '/internal/v1/principal')
        assert identity.call_args.kwargs['headers']['Authorization'] == headers['Authorization']
        assert dispatch.call_args.args[:2] == (owner, 'dispatch')
        assert fetch.call_args.args[1:] == (owner, 20, 0)


def test_background_delivery_requires_current_personal_access(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import uuid4

    import httpx
    from saved_route_checks.native import Catalog
    from saved_route_checks.store import Failure

    recipient = str(uuid4())
    identity = SimpleNamespace(request=AsyncMock())
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', 'test-private-key')
    monkeypatch.setattr('saved_route_checks.native.jwt.encode', lambda *_args, **_kwargs: 'test-service-token')
    provider = Catalog(SimpleNamespace(call=asyncio.run), None, identity, SimpleNamespace(auth_issuer='test'), None)

    for permitted in (True, False):
        identity.request.return_value = httpx.Response(
            200, json={'subject_id': recipient, 'personal_access': permitted},
        )
        assert provider.authorize(recipient, recipient) is permitted
    assert identity.request.call_args.args == (
        'GET', f'/internal/v1/saved-watches/recipients/{recipient}/access',
    )
    identity.request.return_value = httpx.Response(
        200, json={'subject_id': str(uuid4()), 'personal_access': True},
    )
    with pytest.raises(Failure, match='unavailable'):
        provider.authorize(recipient, recipient)


def test_native_assignment_holds_the_same_notice_on_fifth_failure(tmp_path, monkeypatch):
    import asyncio
    from contextlib import asynccontextmanager
    from unittest.mock import AsyncMock

    from asyncpg import CheckViolationError
    from saved_route_checks.native import Catalog

    @asynccontextmanager
    async def rejected_write():
        yield

    connection = SimpleNamespace(
        transaction=rejected_write, execute=AsyncMock(side_effect=CheckViolationError),
    )

    class FailingDelivery(Catalog):
        def __init__(self, provider):
            self.owner = 'buyer-1'
            self.provider = provider
            self.tx = SimpleNamespace(connection=connection, call=asyncio.run)

        def watch(self, watch_id):
            return self.provider.watch(watch_id)

    provider = Provider()
    store = Store(tmp_path / 'recovery.db', provider)
    try:
        store.save('buyer-1', 'buyer-1', 'watch-1', command(alerts=['price']))
        provider.current = replace(provider.current, revision=4, price_minor=499000)
        store.observe('watch-1', '2026-11-17T10:01:00Z')
        notice_id = store.db.execute('SELECT notice_id FROM l22_outbox').fetchone()[0]
        operator, escalation = map(str, (uuid4(), uuid4()))
        monkeypatch.setenv('BT_SAVED_WATCH_OPERATOR_ID', operator)
        monkeypatch.setenv('BT_SAVED_WATCH_ESCALATION_OPERATOR_ID', operator)
        store.providers = FailingDelivery(provider)
        for second in range(5):
            assert store.dispatch(f'2026-11-17T10:02:0{second}Z')['held'] == 0
        assert store.db.execute('SELECT attempts FROM l22_outbox').fetchone()[0] == 4

        monkeypatch.setenv('BT_SAVED_WATCH_ESCALATION_OPERATOR_ID', escalation)
        assert store.dispatch('2026-11-17T10:02:05Z')['held'] == 1
        assert tuple(store.db.execute(
            'SELECT notice_id,operator,escalation_operator,state,response_due,escalate_at FROM l22_recovery'
        ).fetchone()) == (
            notice_id, operator, escalation, 'held', '2026-11-18T10:02:05+00:00', '2026-11-19T10:02:05+00:00',
        )
        assert store.db.execute('SELECT attempts FROM l22_outbox').fetchone()[0] == 5
    finally:
        store.close()


def test_price_notice_survives_edit_reconciliation(tmp_path):
    from saved_route_checks.native import PersistentStore

    provider = Provider()
    local = Store(tmp_path / 'price.db', provider)
    local.save('buyer-1', 'buyer-1', 'watch-1', command(alerts=['price']))
    provider.current = replace(provider.current, revision=4, price_minor=499000,
                               status='unavailable', edit_pending=True)
    local.observe('watch-1', '2026-11-17T10:01:00Z')
    store = PersistentStore(local.db, provider)
    notice_id = store.db.execute('SELECT notice_id FROM l22_outbox').fetchone()[0]

    for second in range(6):
        assert store.dispatch(f'2026-11-17T10:02:0{second}Z')['pending'] == 1
    assert not provider.notices
    delivered, attempts = store.db.execute('SELECT delivered,attempts FROM l22_outbox').fetchone()
    assert (delivered, attempts) == (0, 0)

    provider.current = replace(provider.current, status='available', edit_pending=False)
    assert store.dispatch('2026-11-17T10:03:00Z')['delivered'] == 1
    assert list(provider.notices) == [notice_id]
    assert store.dispatch('2026-11-17T10:03:01Z')['delivered'] == 0
    local.close()


@pytest.mark.parametrize('outcome', ['denied', 'withdrawn'])
def test_price_notice_waits_for_withdrawal_resolution(tmp_path, outcome):
    from saved_route_checks.native import PersistentStore

    provider = Provider()
    local = Store(tmp_path / 'withdrawal.db', provider)
    local.save('buyer-1', 'buyer-1', 'watch-1', command(alerts=['price']))
    provider.current = replace(provider.current, revision=4, price_minor=499000)
    local.observe('watch-1', '2026-11-17T10:01:00Z')
    store = PersistentStore(local.db, provider)
    published = provider.current
    provider.current = replace(published, status='unavailable', title=None, price_minor=None,
                               withdrawal_pending=True)
    for second in range(6):
        assert store.dispatch(f'2026-11-17T10:02:0{second}Z')['pending'] == 1
    notice_id, delivered, attempts = store.db.execute(
        'SELECT notice_id,delivered,attempts FROM l22_outbox'
    ).fetchone()
    assert (delivered, attempts) == (0, 0)
    assert not provider.notices

    provider.current = published if outcome == 'denied' else replace(
        provider.current, revision=5, withdrawn=True, withdrawal_pending=False,
    )
    assert store.dispatch('2026-11-17T10:03:00Z')['delivered'] == int(outcome == 'denied')
    assert list(provider.notices) == ([notice_id] if outcome == 'denied' else [])
    assert store.dispatch('2026-11-17T10:03:01Z')['delivered'] == 0
    local.close()


def test_price_observation_preserves_bid_and_sale_history_for_full_provider(tmp_path):
    from saved_route_checks.native import PersistentStore

    class PriceProvider(Provider):
        def price_occurrences(self, watch_id, after, through, limit):
            batch = self.occurrences(watch_id, after, through, limit)
            return {
                'price_through_revision': batch['through_revision'],
                'items': [event for event in batch['items'] if event['kind'] == 'price'],
            }

    class PriceStore(PersistentStore):
        def queue_occurrences(self, source, occurrences):
            Store.queue_occurrences(self, source, occurrences)

    provider = PriceProvider()
    local = Store(tmp_path / 'activity.db', provider)
    try:
        migration = ROOT / 'services/communications/modules/saved-watches/postgres/L22_0002_price_observations.sql'
        local.db.executescript(migration.read_text())
        local.save('buyer-1', 'buyer-1', 'watch-1', command(alerts=['price', 'bid', 'sold']))
        baseline = provider.current.revision
        provider.current = replace(provider.current, revision=baseline + 1, bid_sequence=2)
        provider.current = replace(provider.current, revision=baseline + 2, price_minor=499000)
        provider.current = replace(provider.current, revision=baseline + 3, status='sold')
        price_store = PriceStore(local.db, provider)

        for _ in range(2):
            price_store.observe('watch-1', '2026-11-17T10:01:00Z')
        assert local.db.execute('SELECT revision FROM l22_sources').fetchone()[0] == baseline
        assert local.db.execute('SELECT revision FROM l22_price_observations').fetchone()[0] == baseline + 3
        assert [row[0] for row in local.db.execute('SELECT kind FROM l22_outbox')] == ['price']

        local.observe('watch-1', '2026-11-17T10:01:00Z')
        assert [row[0] for row in local.db.execute('SELECT kind FROM l22_outbox ORDER BY kind')] == [
            'bid', 'price', 'sold',
        ]
    finally:
        local.close()


def test_native_price_observation_resumes_after_a_bounded_window(tmp_path):
    from saved_route_checks.native import PersistentStore

    class PriceProvider(Provider):
        def __init__(self):
            super().__init__()
            self.windows = []

        def price_occurrences(self, watch_id, after, through, limit):
            self.windows.append((after, through, limit))
            end = min(through, after + limit)
            return {
                'price_through_revision': end,
                'items': [
                    dict(event_id=f'price-{revision}', watch_id=watch_id, kind='price', revision=revision,
                         occurred_at=self.current.occurred_at, sample=False)
                    for revision in range(after + 1, min(end, through - 1) + 1)
                ],
            }

    class PriceStore(PersistentStore):
        def queue_occurrences(self, source, occurrences):
            Store.queue_occurrences(self, source, occurrences)

    provider = PriceProvider()
    local = Store(tmp_path / 'catchup.db', provider)
    try:
        migration = ROOT / 'services/communications/modules/saved-watches/postgres/L22_0002_price_observations.sql'
        local.db.executescript(migration.read_text())
        local.save('buyer-1', 'buyer-1', 'watch-1', command(alerts=['price']))
        baseline = provider.current.revision
        tip = baseline + 202
        provider.current = replace(provider.current, revision=tip, status='unavailable', withdrawn=True)
        store = PriceStore(local.db, provider)
        store.observe('watch-1', provider.current.occurred_at, minimum_revision=tip, withdrawn=True)
        assert local.db.execute('SELECT revision FROM l22_price_observations').fetchone()[0] == baseline + 200

        resumed = PriceStore(local.db, provider)
        resumed.observe('watch-1', provider.current.occurred_at)
        resumed.observe('watch-1', provider.current.occurred_at)
        assert provider.windows == [(baseline, tip, 200), (baseline + 200, tip, 200)]
        assert local.db.execute('SELECT revision FROM l22_price_observations').fetchone()[0] == tip
        assert local.db.execute("SELECT count(*) FROM l22_outbox WHERE kind='price'").fetchone()[0] == 201
        assert resumed.dispatch(provider.current.occurred_at)['delivered'] == 0
    finally:
        local.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('postgres', ['core-only'], indirect=True)
async def test_slow_list_releases_connection_for_save_and_invalidation(postgres, monkeypatch):
    import asyncio
    from datetime import datetime, timezone

    from bt_contracts_core.models import EventEnvelope
    from bt_runtime.app.db import create_pool, migrate, unit_of_work
    from saved_route_checks import events, native
    from saved_route_checks.store import Failure, Watch

    await migrate(postgres.owner_url, Path(package.__path__[0]))
    pool = await create_pool(postgres.runtime_url, size=1)
    reading, release = asyncio.Event(), asyncio.Event()
    buyer, other, watch, second_watch = (str(uuid4()) for _ in range(4))
    now = datetime.now(timezone.utc)
    revision = 1

    async def current_watch(_provider, identifier):
        if asyncio.current_task() is listing:
            reading.set()
            await release.wait()
        return Watch(identifier, revision, 'available', 'Test watch', 100, 0, None, now.isoformat())

    def price_occurrences(_provider, identifier, after, through, limit):
        return {'price_through_revision': through, 'items': [{
            'watch_id': identifier, 'revision': through, 'event_id': 'test-price',
            'kind': 'price', 'occurred_at': now.isoformat(), 'sample': False,
        }]}

    monkeypatch.setattr(native.Catalog, 'current_watch', current_watch)
    monkeypatch.setattr(native.Catalog, 'price_occurrences', price_occurrences)
    monkeypatch.setattr(events.jwt, 'decode', lambda *_args, **_kwargs: {'type': 'service', 'sub': 'catalog'})
    state = SimpleNamespace(pool=pool, settings=SimpleNamespace(
        service_auth_public_key='test-public-key', auth_issuer='test-issuer',
    ))
    app = SimpleNamespace(state=state)
    runtime = state.saved_watches_runtime = native.Runtime(app, None)
    listing = None
    try:
        body = command(alerts=['price'])
        receipt = await runtime.execute(buyer, 'save', buyer, buyer, watch, body)
        listing = asyncio.create_task(runtime.execute(buyer, 'listing', buyer, buyer, 0, 20))
        await asyncio.wait_for(reading.wait(), 2)
        async with asyncio.timeout(2):
            assert await runtime.execute(buyer, 'save', buyer, buyer, watch, body) == receipt
            saved = await runtime.execute(other, 'save', other, other, second_watch, body)
            assert saved['revision'] == 1
            with pytest.raises(Failure, match='conflict'):
                await runtime.execute(buyer, 'save', buyer, buyer, second_watch, body)
            revision = 2
            event = EventEnvelope(
                type='catalog.listing.price-changed.v1', source='catalog', subject=watch,
                request_id='test-concurrent-price', data={'listing_id': watch, 'revision': revision},
            )
            request = SimpleNamespace(app=app, headers={'Authorization': 'Bearer test-token'})
            assert await events.price(event, request) == {'accepted': True}
            assert await events.price(event, request) == {'accepted': False}
            async with unit_of_work(pool, lock_key=native.watch_lock(watch)) as tx:
                await native.fanout(tx, watch)
            await runtime.execute(buyer, 'dispatch', now.isoformat(), 4)
            assert await pool.fetchval('SELECT count(*) FROM l22_watch_notices WHERE owner=$1', buyer) == 1
        assert not listing.done()
        release.set()
        assert (await listing)['items'][0]['watch_id'] == watch
    finally:
        release.set()
        if listing is not None:
            await asyncio.gather(listing, return_exceptions=True)
        await pool.close()


def test_native_ending_opt_in_queues_even_after_fanout(tmp_path):
    from datetime import datetime, timedelta, timezone

    from saved_route_checks.native import PersistentStore

    provider = Provider()
    now = datetime.now(timezone.utc)
    provider.current = replace(provider.current, scheduled_end=(now + timedelta(minutes=15)).isoformat())
    local = Store(tmp_path / 'ending.db', provider)
    try:
        native = PersistentStore(local.db, provider)
        local.save('buyer-1', 'buyer-1', 'watch-1', command(alerts=['ending']))
        local.save('buyer-2', 'buyer-2', 'watch-1', command(alerts=[]))
        local.observe('watch-1', now.isoformat())
        assert local.dispatch(now.isoformat())['delivered'] == 1

        body = command(operation='test-enable-ending', revision=1, alerts=['ending'])
        receipt = native.save('buyer-2', 'buyer-2', 'watch-1', body)
        assert native.save('buyer-2', 'buyer-2', 'watch-1', body) == receipt
        assert native.dispatch(now.isoformat())['delivered'] == 1
        local.observe('watch-1', now.isoformat())
        assert native.dispatch(now.isoformat())['delivered'] == 0
        assert {notice['owner_id'] for notice in provider.notices.values()} == {'buyer-1', 'buyer-2'}

        provider.current = replace(provider.current, revision=provider.current.revision + 1,
                                   scheduled_end=(now - timedelta(seconds=1)).isoformat())
        native.save('buyer-3', 'buyer-3', 'watch-1', command(alerts=['ending']))
        assert local.db.execute("SELECT count(*) FROM l22_outbox WHERE owner='buyer-3'").fetchone()[0] == 0
    finally:
        local.close()
