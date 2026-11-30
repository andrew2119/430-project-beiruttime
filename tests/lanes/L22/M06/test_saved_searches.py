import asyncio
import copy
import json
from datetime import timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4
from pathlib import Path
import httpx
import pytest
from fastapi import FastAPI
from bt_contracts.comms.saved_searches.models import Command, Criteria, Publication
from bt_contracts_core.errors import PublicError
from bt_bulkheads import DependencyClient
from bt_runtime import testing
from saved_search_module import service, routes
from fakes import Catalog, Store, Pool, NOW

postgres = testing.database_access

OWNER = UUID('11111111-1111-4111-8111-111111111111')
OTHER = UUID('22222222-2222-4222-8222-222222222222')


def command(**patch):
    return Command(operation_id=uuid4(), subject_id=uuid4(), expected_revision=0,
                   name='ساعة Cedar ⌚', criteria=Criteria(), alerts_enabled=True, **patch)


def publication(at=NOW):
    return Publication(occurrence_id=uuid4(), listing_id=uuid4(), watch_id=uuid4(), revision=2, published_at=at, sample=True)


@pytest.mark.asyncio
async def test_empty_search_durable_receipt_replay_conflict_stale_and_private_owner():
    store, catalog, body = Store(), Catalog(), command()
    first = await service.command(store, OWNER, body, catalog)
    assert first['state'] == 'saved' and first['result']['criteria']['q'] == ''
    # Recreate the service-facing objects over retained storage after response loss.
    restarted = Store()
    restarted.__dict__.update(copy.deepcopy(store.__dict__))
    catalog.broken = True
    assert await service.command(restarted, OWNER, body, catalog) == first
    with pytest.raises(PublicError, match='operation_conflict'):
        await service.command(store, OWNER, body.model_copy(update={'name': 'Changed'}), catalog)
    with pytest.raises(PublicError, match='stale_revision'):
        await service.command(store, OWNER, body.model_copy(update={'operation_id': uuid4()}), catalog)
    with pytest.raises(PublicError, match='not_found'):
        await service.command(store, OTHER, body.model_copy(update={'expected_revision': 1}), catalog)
    catalog.broken = False
    with pytest.raises(PublicError, match='not_found'):
        await service.command(store, OTHER, body, catalog)
    assert len(store.searches) == 1 and first['actor_id'] == str(OWNER)


@pytest.mark.asyncio
@pytest.mark.parametrize('delta,expected', [(-1, 0), (0, 1), (1, 1)])
async def test_new_publication_before_equal_after_eligibility(delta, expected):
    store, catalog = Store(), Catalog()
    await service.command(store, OWNER, command(), catalog)
    event = publication(NOW + timedelta(microseconds=delta))
    store.now = NOW + timedelta(seconds=1)
    await service.deliver(store, OWNER, event, catalog)
    await service.deliver(store, OWNER, event, catalog)
    assert len(store.notices) == expected
    if expected:
        assert next(iter(store.notices.values()))['sample'] is True
        assert len(catalog.calls) == 1
    else:
        assert catalog.calls == []


@pytest.mark.asyncio
async def test_opt_out_reenable_edit_remove_and_no_broad_delivery():
    store, catalog = Store(), Catalog()
    body = command()
    await service.command(store, OWNER, body, catalog)
    await service.command(store, OTHER, command(), catalog)
    off = body.model_copy(update={'operation_id': uuid4(), 'expected_revision': 1, 'alerts_enabled': False})
    await service.command(store, OWNER, off, catalog)
    await service.deliver(store, OWNER, publication(), catalog)
    assert not store.notices
    store.now += timedelta(seconds=1)
    on = off.model_copy(update={'operation_id': uuid4(), 'expected_revision': 2, 'alerts_enabled': True})
    await service.command(store, OWNER, on, catalog)
    await service.deliver(store, OWNER, publication(), catalog)
    assert not store.notices
    event = publication(store.now)
    await service.deliver(store, OWNER, event, catalog)
    assert len(store.notices) == 1 and all(r['owner_id'] == OWNER for r in store.notices.values())
    remove = on.model_copy(update={'operation_id': uuid4(), 'expected_revision': 3, 'kind': 'remove'})
    assert (await service.command(store, OWNER, remove, catalog))['state'] == 'removed'
    with pytest.raises(PublicError, match='stale_revision'):
        await service.command(store, OWNER, on.model_copy(update={'operation_id': uuid4(), 'expected_revision': 4}), catalog)


@pytest.mark.asyncio
async def test_provider_timeout_malformed_bindings_nonmatch_and_conflicting_replay():
    store, catalog, body = Store(), Catalog(), command()
    catalog.broken = True
    with pytest.raises(PublicError):
        await service.command(store, OWNER, body, catalog)
    assert not store.searches and not store.operations
    catalog.broken = False
    await service.command(store, OWNER, body, catalog)
    event = publication()
    catalog.broken = True
    with pytest.raises(PublicError):
        async with store.transaction():
            await service.deliver(store, OWNER, event, catalog)
    assert not store.notices and not store.deliveries
    catalog.broken = False
    catalog.answer = False
    await service.deliver(store, OWNER, event, catalog)
    assert not store.notices
    with pytest.raises(PublicError, match='occurrence_conflict'):
        await service.deliver(store, OWNER, event.model_copy(update={'revision': 3}), catalog)
    catalog.answer = True
    catalog.public = False
    await service.deliver(store, OWNER, publication(), catalog)
    assert not store.notices
    async def mismatched(*args):
        return {'criteria': Criteria(q='changed'), 'semantics_revision': 'canonical-v1'}
    catalog.validate = mismatched
    with pytest.raises(PublicError):
        await service.command(store, OWNER, command(), catalog)
    async def wrong_match(pub, criteria, revision):
        result = await Catalog().match(pub, criteria, revision)
        return result.model_copy(update={'listing_id': uuid4()})
    catalog.match = wrong_match
    with pytest.raises(PublicError):
        await service.deliver(store, OWNER, publication(), catalog)


@pytest.mark.asyncio
async def test_actual_dependency_deadline_and_future_publication():
    async def slow(*args):
        await asyncio.sleep(10)
    catalog = Catalog()
    catalog.validate = slow
    with pytest.raises(PublicError):
        await service.validate(catalog, Criteria())
    with pytest.raises(PublicError):
        await service.deliver(Store(), OWNER, publication(NOW + timedelta(seconds=1)), Catalog())


@pytest.mark.parametrize('patch', [dict(min_minor=2, max_minor=1), dict(min_minor=-1), dict(max_minor=1.5), dict(min_minor=True), dict(max_minor=9000000000000001), dict(q=' '.join(['word'] * 9)), dict(sale_mode='unknown'), dict(currency='EUR'), dict(private_evidence='hidden')])
def test_invalid_criteria_never_saved(patch):
    with pytest.raises((ValueError, PublicError)):
        Criteria(**patch)


@pytest.mark.asyncio
async def test_scope_rechecked_on_every_read_and_receipt_lookup():
    store = Store()
    catalog = Catalog()
    body = command()
    await service.command(store, OWNER, body, catalog)
    state = {'owner': OWNER, 'organization': None, 'roles': ['buyer']}
    def identity(_):
        return httpx.Response(200, json={'actor': {'subject_id': str(state['owner']), 'session_id': 'test', 'organization_id': state['organization']}, 'roles': state['roles']})
    app = FastAPI()
    app.state.pool = Pool(store)
    app.state.identity = DependencyClient('identity', 'http://identity', transport=httpx.MockTransport(identity))
    @app.middleware('http')
    async def context(request, call_next):
        request.state.request_id = 'test-request'
        return await call_next(request)
    @app.exception_handler(PublicError)
    async def errors(request, error):
        from fastapi.responses import JSONResponse
        return JSONResponse({'code': error.code}, status_code=error.status)
    from fastapi import HTTPException
    @app.exception_handler(HTTPException)
    async def denied_errors(request, error):
        from fastapi.responses import JSONResponse
        return JSONResponse({'code': 'forbidden' if error.status_code == 403 else 'unauthorized'}, status_code=error.status_code)
    app.include_router(routes.router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test', headers={'Authorization': 'Bearer synthetic'}) as client:
        assert (await client.get('/v1/saved-searches')).json()['total'] == 1
        assert (await client.get('/v1/saved-searches/operations/' + str(body.operation_id))).status_code == 200
        oversized = await client.post('/v1/saved-searches/commands', content=b' ' * 8193, headers={'Content-Type':'application/json'})
        assert oversized.status_code == 413
        invalid = body.model_dump(mode='json')
        for values, code in [({'min_minor': 2, 'max_minor': 1}, 'invalid_range'), ({'min_minor': True}, 'invalid_range'), ({'q': ' '.join(['word'] * 9)}, 'invalid_filters'), ({'q': 'x' * 161}, 'invalid_filters'), ({'brand': 'x' * 101}, 'invalid_filters'), ({'model': 'x' * 161}, 'invalid_filters'), ({'location': 'x' * 161}, 'invalid_filters'), ({'sale_mode': 'invalid'}, 'invalid_filters'), ({'sort': 'invalid'}, 'invalid_filters')]:
            invalid['criteria'] = values
            response = await client.post('/v1/saved-searches/commands', json=invalid)
            assert response.status_code == 422 and response.json()['code'] == code
        state['owner'] = OTHER
        assert (await client.get('/v1/saved-searches/operations/' + str(body.operation_id))).status_code == 404
        assert (await client.get('/v1/saved-searches')).json()['total'] == 0
        denied_fixture = json.loads((Path(__file__).resolve().parents[4] / 'packages/contracts-comms/saved-searches/fixtures.json').read_text())['cases'][1]
        state['organization'] = denied_fixture['organization_id']
        denied_response = await client.post('/v1/saved-searches/commands', json=denied_fixture['request'])
        assert denied_response.status_code == denied_fixture['expected_status']
        assert denied_response.json() == denied_fixture['expected']
        assert (await client.get('/v1/saved-searches')).status_code == 403
        state.update(organization=None, roles=['operator'])
        assert (await client.get('/v1/saved-searches')).status_code == 403
    await app.state.identity.aclose()


@pytest.mark.asyncio
async def test_thousand_notice_pagination_totals_and_read_clear_visibility():
    store, catalog = Store(), Catalog()
    body = command()
    await service.command(store, OWNER, body, catalog)
    for _ in range(1000):
        await service.deliver(store, OWNER, publication(), catalog)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=Pool(store), saved_search_catalog=catalog)))
    rows = []
    for offset in range(0, 1000, 20):
        result = await routes.page(request, OWNER, offset, 20, True)
        assert result['total'] == 1000 and len(result['items']) == 20
        rows += result['items']
    assert len({r['id'] for r in rows}) == 1000
    row = next(iter(store.notices.values()))
    assert (await routes.destination(row['id'], request, OWNER))['href'].startswith('/watches/')
    catalog.public = False
    with pytest.raises(PublicError):
        await routes.destination(row['id'], request, OWNER)
    # Direct mutation uses the same idempotent bit even after a lost response.
    await store.execute('UPDATE l22_match_notices SET read=true', row['id'], OWNER)
    assert store.notices[row['id']]['read'] and not store.notices[row['id']]['cleared']
    assert (await routes.page(request, OWNER, 0, 20, True))['total'] == 1000


@pytest.mark.asyncio
async def test_published_deterministic_envelopes_are_executable():
    root = Path(__file__).resolve().parents[4]
    fixtures = json.loads((root / 'packages/contracts-comms/saved-searches/fixtures.json').read_text())
    positive = fixtures['cases'][0]
    store = Store()
    body = Command.model_validate(positive['request'])
    owner = UUID(positive['actor_id'])
    assert await service.command(store, owner, body, Catalog()) == positive['expected']
    lost = fixtures['cases'][3]
    assert await service.command(store, owner, Command.model_validate(lost['request']), None) == lost['expected']
    stale = fixtures['cases'][2]
    store.searches[body.subject_id]['revision'] = 2
    with pytest.raises(PublicError, match=stale['expected']['code']):
        await service.command(store, owner, Command.model_validate(stale['request']), Catalog())
    invalid = fixtures['cases'][4]
    with pytest.raises(PublicError, match=invalid['expected']['code']):
        Command.model_validate(invalid['request'])
    from bt_contracts.comms.saved_searches.models import Match, Validation
    Validation.model_validate(fixtures['provider']['validation'])
    for name in ('positive_match', 'negative_match', 'stale_match'):
        Match.model_validate(fixtures['provider'][name])


@pytest.mark.asyncio
async def test_authenticated_event_adapter_targeting_replay_and_wrong_producer(monkeypatch):
    from fastapi import HTTPException
    from bt_contracts_core.models import EventEnvelope
    from saved_search_module import events
    store, catalog = Store(), Catalog()
    await service.command(store, OWNER, command(), catalog)
    await service.command(store, OTHER, command(), catalog)
    settings = SimpleNamespace(service_auth_public_key='synthetic-verification-reference', auth_issuer='synthetic-issuer', service_name='communications')
    request = SimpleNamespace(headers={'Authorization': 'Bearer synthetic'}, app=SimpleNamespace(state=SimpleNamespace(settings=settings, pool=Pool(store), saved_search_catalog=catalog)))
    claims = {'type': 'service', 'sub': 'catalog'}
    def verified(token, public_key, **options):
        assert token == 'synthetic' and options['audience'] == 'communications' and options['algorithms'] == ['RS256']
        return claims
    monkeypatch.setattr(events.jwt, 'decode', verified)
    published = publication()
    catalog.publication = published
    def envelope(owner):
        return EventEnvelope(type='catalog.listing-published.v1', source='catalog', subject=str(published.listing_id), time=published.published_at, request_id='synthetic-event', data={**published.model_dump(mode='json'), 'recipient_id': str(owner)})
    first = envelope(OWNER)
    catalog.access[OWNER] = None
    with pytest.raises(PublicError) as unavailable:
        await events.events(first, request)
    assert unavailable.value.status == 503
    assert not store.deliveries and not store.notices
    catalog.access[OWNER] = True
    await events.events(first, request)
    await events.events(first, request)
    assert len(store.notices) == 1
    await events.events(envelope(OTHER), request)
    assert len(store.notices) == 2
    claims['sub'] = 'orders'
    with pytest.raises(HTTPException) as denied:
        await events.events(first, request)
    assert denied.value.status_code == 403
    request.headers = {}
    with pytest.raises(HTTPException) as missing:
        await events.events(first, request)
    assert missing.value.status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize('native', [False, True])
async def test_full_subscription_delivery_with_slow_valid_matches_and_stable_retry(monkeypatch, native):
    from bt_contracts_core.models import EventEnvelope
    from saved_search_module import events
    store, catalog = Store(), Catalog()
    for _ in range(100):
        await service.command(store, OWNER, command(), catalog)
    active = peak = 0
    original = catalog.match

    async def slow_match(*args):
        nonlocal active, peak
        if active >= 10:
            raise PublicError('unavailable', 'Auction timing capacity exceeded.', status=503)
        active += 1
        peak = max(peak, active)
        try:
            await asyncio.sleep(.48)
            return await original(*args)
        finally:
            active -= 1

    catalog.match = slow_match
    batches = []
    if native:
        from saved_search_module.handoff import Catalog as NativeCatalog

        async def respond(request):
            body = json.loads(request.content)
            assert request.url.path == '/internal/v1/saved-searches/match-batch'
            assert body['publication'] == published.model_dump(mode='json')
            assert not body['require_handoff']
            batches.append(len(body['searches']))
            await asyncio.sleep(.48)
            return httpx.Response(200, json=[
                (await original(published, Criteria.model_validate(search['criteria']),
                                search['semantics_revision'])).model_dump(mode='json')
                for search in body['searches']
            ])

        client = DependencyClient('test-catalog', 'http://test', timeout=.5, concurrency=6,
                                  transport=httpx.MockTransport(respond))
        provider = NativeCatalog(client, 'test-issuer', None)
        monkeypatch.setattr(provider, 'headers', lambda _audience: {})
        catalog.match_batch = provider.match_batch
    monkeypatch.setattr(events.jwt, 'decode', lambda *args, **kwargs: {'type': 'service', 'sub': 'catalog'})
    settings = SimpleNamespace(service_auth_public_key='synthetic-reference', auth_issuer='synthetic', service_name='communications')
    request = SimpleNamespace(headers={'Authorization': 'Bearer synthetic'}, app=SimpleNamespace(state=SimpleNamespace(settings=settings, pool=Pool(store), saved_search_catalog=catalog)))
    published = publication()
    event = EventEnvelope(type='catalog.listing-published.v1', source='catalog', subject=str(published.listing_id), time=published.published_at, request_id='synthetic-event', data={**published.model_dump(mode='json'), 'recipient_id': str(OWNER)})
    catalog.publication = published
    try:
        await events.events(event, request)
        await events.events(event, request)
        assert len(store.notices) == 100 and len(store.deliveries) == 1
        assert len(catalog.calls) == 100 and active == 0
        if native:
            assert batches == [10] * 10
        else:
            assert peak == 10
    finally:
        if native:
            await client.aclose()


@pytest.mark.asyncio
async def test_failed_batch_finishes_calls_and_rolls_back_before_retry():
    store, catalog = Store(), Catalog()
    for _ in range(11):
        await service.command(store, OWNER, command(), catalog)
    original = catalog.match
    calls = active = 0

    async def interrupted(*args):
        nonlocal calls, active
        calls += 1
        active += 1
        try:
            if calls == 11:
                raise TimeoutError()
            await asyncio.sleep(.01)
            return await original(*args)
        finally:
            active -= 1

    catalog.match = interrupted
    published = publication()
    with pytest.raises(PublicError, match='unavailable'):
        async with store.transaction():
            await service.deliver(store, OWNER, published, catalog)
    assert active == 0 and not store.notices and not store.deliveries
    catalog.match = original
    await service.deliver(store, OWNER, published, catalog)
    await service.deliver(store, OWNER, published, catalog)
    assert len(store.notices) == 11 and len(store.deliveries) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('failure,denied_on_retry', [('match', False), ('handoff', False), ('access', False), ('access', True)])
async def test_publication_worker_retries_one_recipient_without_blocking_others(failure, denied_on_retry):
    from saved_search_module.handoff import advance, deliver_next

    late_owner = uuid4()

    class PendingPublication(Store):
        def __init__(self, event):
            super().__init__()
            self.job = dict(publication=event.model_dump_json(), after_owner=None, completed=False)
            self.work = {}
            self.delayed = set()
            self.eligibility_locked = True

        async def fetchval(self, sql, *args):
            if 'pg_try_advisory_xact_lock' in sql:
                assert args == (service.ELIGIBILITY_LOCK,)
                return not self.eligibility_locked
            return await super().fetchval(sql, *args)

        async def fetchrow(self, sql, *args):
            if 'FROM l22_search_publication_recipients' in sql:
                due = sorted(self.work.keys() - self.delayed)
                if not due:
                    return None
                occurrence, owner = due[0]
                return dict(occurrence_id=occurrence, owner_id=owner, publication=self.job['publication'])
            if 'FROM l22_search_publications' in sql:
                return self.job if not self.job['completed'] else None
            return await super().fetchrow(sql, *args)

        async def fetch(self, sql, *args):
            if 'SELECT DISTINCT owner_id' in sql:
                after, published_at = args
                eligible = {row['owner_id'] for row in self.searches.values()
                            if row['state'] == 'saved' and row['alerts_enabled'] and row['eligible_at'] <= published_at}
                return [dict(owner_id=owner) for owner in sorted(eligible) if after is None or owner > after][:8]
            return await super().fetch(sql, *args)

        async def execute(self, sql, *args):
            if 'INSERT INTO l22_search_publication_recipients' in sql:
                self.work[args] = True
                return
            if 'UPDATE l22_search_publication_recipients' in sql:
                self.delayed.add(args)
                return
            if 'DELETE FROM l22_search_publication_recipients' in sql:
                del self.work[args]
                return
            if 'UPDATE l22_search_publications' in sql:
                self.job.update(after_owner=args[1], completed=args[2])
                return
            await super().execute(sql, *args)

    event = publication()
    store, catalog = PendingPublication(event), Catalog()
    await service.command(store, OWNER, command(), catalog)
    await service.command(store, OTHER, command(), catalog)
    store.now = NOW + timedelta(seconds=1)
    await service.command(store, late_owner, command(), catalog)
    await advance(Pool(store))
    assert store.job['after_owner'] is None and not store.job['completed']
    assert not store.work
    store.eligibility_locked = False
    await advance(Pool(store))
    assert store.job['completed'] is True

    match_handoff = catalog.match_handoff

    async def missing_handoff(*_args):
        raise PublicError('publication_pending', 'Current publication status is unresolved.', status=503)

    if failure == 'match':
        catalog.broken = True
    elif failure == 'handoff':
        catalog.match_handoff = missing_handoff
    else:
        catalog.access[OWNER] = None
    assert await deliver_next(Pool(store), catalog) is True
    assert not store.deliveries and not store.notices
    assert store.delayed == {(event.occurrence_id, OWNER)}

    catalog.broken = False
    catalog.match_handoff = match_handoff
    assert await deliver_next(Pool(store), catalog) is True
    assert list(store.deliveries) == [(OTHER, event.occurrence_id)]
    assert await deliver_next(Pool(store), catalog) is False

    store.delayed.clear()
    catalog.access[OWNER] = not denied_on_retry
    assert await deliver_next(Pool(store), catalog) is True
    assert await deliver_next(Pool(store), catalog) is False
    expected = {OTHER} if denied_on_retry else {OWNER, OTHER}
    assert {notice['owner_id'] for notice in store.notices.values()} == expected


@pytest.mark.asyncio
async def test_publication_conflicts_across_delivery_paths():
    from saved_search_module.events import retain_publication

    store = Store()
    original = publication()
    await retain_publication(store, original, queued=True)
    await retain_publication(store, original, queued=False)
    duplicate = original.model_copy(update={'occurrence_id': uuid4()})
    with pytest.raises(PublicError, match='occurrence_conflict'):
        await retain_publication(store, duplicate, queued=True)
    with pytest.raises(PublicError, match='occurrence_conflict'):
        await retain_publication(store, duplicate, queued=False)


@pytest.mark.asyncio
async def test_unverified_targeted_publication_cannot_reserve_an_occurrence(monkeypatch):
    from bt_contracts_core.models import EventEnvelope
    from saved_search_module import events

    store, catalog = Store(), Catalog()
    published = publication()
    catalog.publication = published
    settings = SimpleNamespace(service_auth_public_key='test-reference', auth_issuer='test-issuer',
                               service_name='communications')
    request = SimpleNamespace(headers={'Authorization': 'Bearer test-token'}, app=SimpleNamespace(
        state=SimpleNamespace(settings=settings, pool=Pool(store), saved_search_catalog=catalog),
    ))
    monkeypatch.setattr(events.jwt, 'decode', lambda *args, **kwargs: {'type': 'service', 'sub': 'catalog'})
    data = published.model_dump(mode='json')
    handoff = EventEnvelope(
        type='catalog.saved-search-publication.v1', source='catalog', subject=str(published.listing_id),
        time=published.published_at, request_id='test-publication', data=data,
    )
    targeted = handoff.model_copy(update={'type': 'catalog.listing-published.v1'})
    for incorrect in ({'occurrence_id': str(uuid4())}, {'revision': published.revision + 1}):
        event = targeted.model_copy(update={'data': data | {'recipient_id': str(OWNER)} | incorrect})
        with pytest.raises(PublicError, match='invalid_publication') as rejected:
            await events.events(event, request)
        assert rejected.value.status == 422
        assert not store.publications and not store.deliveries
    forged = handoff.model_copy(update={'data': data | {'occurrence_id': str(uuid4())}})
    with pytest.raises(PublicError, match='invalid_publication') as rejected:
        await events.publication_received(forged, request)
    assert rejected.value.status == 422
    assert not store.publications
    assert await events.publication_received(handoff, request) == {'accepted': True}
    offset = published.published_at.astimezone(timezone(timedelta(hours=3))).isoformat()
    valid = targeted.model_copy(update={
        'data': data | {'recipient_id': str(OWNER), 'published_at': offset},
    })
    assert await events.events(valid, request) == {'accepted': True}
    assert not catalog.calls and not store.notices


@pytest.mark.asyncio
async def test_catalog_bulkhead_admits_a_full_matching_batch(monkeypatch):
    import httpx
    from bt_bulkheads import DependencyClient
    from saved_search_module import handoff

    active = peak = 0

    async def respond(request):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(.02)
        active -= 1
        return httpx.Response(200, json={})

    def client(*args, **kwargs):
        return DependencyClient(*args, **kwargs, transport=httpx.MockTransport(respond))

    async def deliver_next(_pool, provider):
        await asyncio.gather(*(provider.request('match', {}) for _ in range(6)))
        stop.set()

    stop = asyncio.Event()
    app = SimpleNamespace(state=SimpleNamespace(settings=SimpleNamespace(auth_issuer='test-issuer'), pool=None))
    monkeypatch.setattr(handoff, 'DependencyClient', client)
    async def advance(_pool):
        pass

    monkeypatch.setattr(handoff, 'advance', advance)
    monkeypatch.setattr(handoff, 'deliver_next', deliver_next)
    monkeypatch.setattr(handoff.jwt, 'encode', lambda *args, **kwargs: 'test-token')
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', 'test-key')
    await handoff.run(app, stop)
    assert peak == 6


@pytest.mark.asyncio
async def test_recipient_access_is_bound_to_subject_and_identity_audience(monkeypatch):
    from unittest.mock import AsyncMock
    from saved_search_module import handoff

    def encode(claims, _key, *, algorithm):
        assert (claims['aud'], claims['sub'], claims['type'], algorithm) == (
            'identity', 'communications', 'service', 'RS256',
        )
        return 'test-service-token'

    monkeypatch.setattr(handoff.jwt, 'encode', encode)
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', 'test-key')
    request = AsyncMock(return_value=httpx.Response(200, json={
        'subject_id': str(OWNER), 'buyer_access': False,
    }))
    provider = handoff.Catalog(None, 'test-issuer', SimpleNamespace(request=request))
    assert await service.call(provider, 'buyer_access', OWNER) is False
    request.assert_awaited_once_with(
        'GET', f'/internal/v1/saved-searches/recipients/{OWNER}/access',
        headers={'Authorization': 'Bearer test-service-token'},
    )
    for payload in (
        {'subject_id': str(OTHER), 'buyer_access': True},
        {'subject_id': str(OWNER), 'buyer_access': 'true'},
    ):
        request.return_value = httpx.Response(200, json=payload)
        with pytest.raises(PublicError) as unavailable:
            await service.call(provider, 'buyer_access', OWNER)
        assert unavailable.value.status == 503


@pytest.mark.asyncio
@pytest.mark.parametrize('postgres', ['core-only'], indirect=True)
async def test_publication_scan_waits_for_uncommitted_eligible_save(postgres):
    from bt_runtime.app.db import create_pool, migrate, unit_of_work
    from saved_search_module.handoff import advance, deliver_next
    from saved_search_module.events import retain_publication

    modules = Path(service.__file__).parent
    await migrate(postgres.owner_url, modules)
    pool = await create_pool(postgres.runtime_url)
    catalog = Catalog()
    try:
        async with unit_of_work(pool) as save_tx:
            await service.command(save_tx, OWNER, command(), catalog)
            occurred_at = await pool.fetchval('SELECT clock_timestamp()')
            event = publication(occurred_at)
            async with unit_of_work(pool) as tx:
                await retain_publication(tx, event, queued=True)
            await advance(pool)
            state = await pool.fetchrow('SELECT after_owner, completed FROM l22_search_publications')
            assert state['after_owner'] is None and not state['completed']
        await advance(pool)
        assert await deliver_next(pool, catalog)
        assert await pool.fetchval('SELECT owner_id FROM l22_match_notices') == OWNER
        assert not await deliver_next(pool, catalog)
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_legacy_receipt_checks_original_facts_without_retained_publication():
    store, catalog = Store(), Catalog()
    published = publication()
    data = published.model_dump(mode='json')
    offset = timezone(timedelta(hours=3))
    legacy = data | {'published_at': published.published_at.astimezone(offset).isoformat()}
    key = (OWNER, published.occurrence_id)
    store.deliveries[key] = {'request_hash': service.digest(legacy)}

    changed = published.model_copy(update={'watch_id': uuid4()})
    with pytest.raises(PublicError, match='occurrence_conflict'):
        await service.deliver(store, OWNER, changed, catalog, handoff=True)
    assert store.deliveries[key]['request_hash'] == service.digest(legacy)

    await service.deliver(store, OWNER, published, catalog, handoff=True)
    assert store.deliveries[key]['request_hash'] == service.digest(data)
    assert not catalog.calls and not store.notices and not store.publications


@pytest.mark.asyncio
@pytest.mark.parametrize('postgres', ['core-only'], indirect=True)
async def test_verified_publication_replay_preserves_recipient_fanout(postgres, monkeypatch):
    from bt_contracts_core.models import EventEnvelope
    from bt_runtime.app.db import create_pool, migrate, unit_of_work
    from saved_search_module import events
    from saved_search_module.handoff import advance, deliver_next

    await migrate(postgres.owner_url, Path(service.__file__).parent)
    pool = await create_pool(postgres.runtime_url)
    catalog = Catalog()
    settings = SimpleNamespace(service_auth_public_key='test-reference', auth_issuer='test-issuer',
                               service_name='communications')
    request = SimpleNamespace(headers={'Authorization': 'Bearer test-token'}, app=SimpleNamespace(
        state=SimpleNamespace(settings=settings, pool=pool, saved_search_catalog=catalog),
    ))
    monkeypatch.setattr(events.jwt, 'decode', lambda *args, **kwargs: {'type': 'service', 'sub': 'catalog'})

    try:
        async with unit_of_work(pool) as tx:
            for owner in (OWNER, OTHER):
                await service.command(tx, owner, command(), catalog)
        published = publication(await pool.fetchval('SELECT clock_timestamp()'))
        catalog.publication = published
        data = published.model_dump(mode='json')
        offset = published.published_at.astimezone(timezone(timedelta(hours=3))).isoformat()
        queued = EventEnvelope(
            type='catalog.saved-search-publication.v1', source='catalog',
            subject=str(published.listing_id), time=published.published_at,
            request_id='test-publication', data=data,
        )
        forged = queued.model_copy(update={'data': data | {'occurrence_id': str(uuid4())}})
        with pytest.raises(PublicError, match='invalid_publication') as rejected:
            await events.publication_received(forged, request)
        assert rejected.value.status == 422
        assert not await pool.fetchval('SELECT EXISTS(SELECT 1 FROM l22_search_publications)')

        targeted = queued.model_copy(update={
            'type': 'catalog.listing-published.v1',
            'data': data | {'recipient_id': str(OWNER), 'published_at': offset},
        })
        assert await events.events(targeted, request) == {'accepted': True}
        canonical_hash = await pool.fetchval('SELECT request_hash FROM l22_match_deliveries')
        assert canonical_hash == service.digest(data)

        # The old receiver stored the offset digest but had no publication table.
        legacy = data | {'published_at': offset}
        await pool.execute('DELETE FROM l22_search_publications')
        await pool.execute('UPDATE l22_match_deliveries SET request_hash=$1', service.digest(legacy))
        assert not await pool.fetchval('SELECT EXISTS(SELECT 1 FROM l22_search_publications)')
        assert await events.events(targeted, request) == {'accepted': True}
        assert await pool.fetchval('SELECT request_hash FROM l22_match_deliveries') == canonical_hash
        assert await events.publication_received(queued, request) == {'accepted': True}
        await advance(pool)
        assert await deliver_next(pool, catalog)
        assert await deliver_next(pool, catalog)
        assert {row['owner_id'] for row in await pool.fetch('SELECT owner_id FROM l22_match_notices')} == {OWNER, OTHER}
        assert not await pool.fetchval('SELECT EXISTS(SELECT 1 FROM l22_search_publication_recipients)')
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_delivery_deadline_rolls_back_transaction(monkeypatch):
    store = Store()

    async def count(table):
        return len(getattr(store, table))

    await check_delivery_deadline(Pool(store), count, monkeypatch)


@pytest.mark.asyncio
@pytest.mark.parametrize('postgres', ['core-only'], indirect=True)
async def test_delivery_deadline_rolls_back_postgres(postgres, monkeypatch):
    from bt_runtime.app.db import create_pool, migrate

    await migrate(postgres.owner_url, Path(service.__file__).parent)
    pool = await create_pool(postgres.runtime_url)
    tables = {
        'notices': 'l22_match_notices',
        'deliveries': 'l22_match_deliveries',
        'publications': 'l22_search_publications',
    }

    async def count(table):
        return await pool.fetchval(f'SELECT count(*) FROM {tables[table]}')

    try:
        await check_delivery_deadline(pool, count, monkeypatch)
    finally:
        await pool.close()


async def check_delivery_deadline(pool, count, monkeypatch):
    from bt_runtime.app.db import unit_of_work
    from bt_contracts_core.models import EventEnvelope
    from saved_search_module import events

    catalog = Catalog()
    request = SimpleNamespace(app=SimpleNamespace(
        state=SimpleNamespace(pool=pool, saved_search_catalog=catalog),
    ))
    deliver = service.deliver
    wrote_delivery = False

    async def slow_delivery(tx, *args, **kwargs):
        nonlocal wrote_delivery
        await deliver(tx, *args, **kwargs)
        wrote_delivery = True
        await asyncio.Event().wait()

    async with unit_of_work(pool) as tx:
        await service.command(tx, OWNER, command(), catalog)
    async with pool.acquire() as tx:
        published = publication(await tx.fetchval('SELECT clock_timestamp()'))
    catalog.publication = published
    event = EventEnvelope(
        type='catalog.listing-published.v1', source='catalog', subject=str(published.listing_id),
        time=published.published_at, request_id='test-deadline',
        data=published.model_dump(mode='json') | {'recipient_id': str(OWNER)},
    )
    assert service.DELIVERY_TIMEOUT == 8
    monkeypatch.setattr(service, 'deliver', slow_delivery)
    with pytest.raises(PublicError, match='unavailable') as unavailable:
        await events.targeted(event, request)
    assert unavailable.value.status == 503 and wrote_delivery
    assert await count('notices') == 0
    assert await count('deliveries') == 0
    assert await count('publications') == 0

    monkeypatch.setattr(service, 'deliver', deliver)
    assert await events.targeted(event, request) == {'accepted': True}
    assert await count('notices') == 1
    assert await count('deliveries') == 1
