"""Pure public response validation with deterministic, isolated reads."""
import asyncio
import copy
import importlib
import json
import sys
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[4]
NAME = 'catalog_discovery_checks'
package = types.ModuleType(NAME)
package.__path__ = [str(ROOT / 'services/catalog/modules/discovery')]
sys.modules[NAME] = package
reads = importlib.import_module(NAME + '.dependencies')
search = importlib.import_module(NAME + '.search')
models = importlib.import_module(NAME + '.models')
source = importlib.import_module(NAME + '.source_contract')
FACTS = json.loads((ROOT / 'packages/contracts-catalog/discovery/fixtures/public-facts.v1.json').read_text())
SUBJECT = SimpleNamespace(seller_id=UUID(FACTS['seller_id']), physical_watch_id=UUID(FACTS['watch_id']), revision=3, organization_id=None)


class Client:
    def __init__(self, body=None, status=200, delay=0):
        self.body, self.status, self.delay = body, status, delay
        self.calls = []

    async def request(self, method, path, **kwargs):
        self.calls.append((method, path, kwargs))
        await asyncio.sleep(self.delay)
        return httpx.Response(self.status, json=self.body)


def run(body=FACTS, status=200):
    return asyncio.run(reads.Reads(identity=Client(body, status)).public_facts(SUBJECT))


def test_empty_is_actual_zero_and_repeat_is_stable():
    assert run().released_sales == 0
    assert run() == run()
    assert run().inspection is None


@pytest.mark.parametrize('status', [401, 403, 404, 409, 503])
def test_denied_and_unavailable_are_not_facts(status):
    assert run(status=status) is None


@pytest.mark.parametrize('field,value', [
    ('seller_id', '00000000-0000-0000-0000-000000000009'),
    ('organization_id', '00000000-0000-0000-0000-000000000009'),
    ('watch_id', '00000000-0000-0000-0000-000000000009'),
    ('listing_revision', 2), ('listing_revision', 4),
    ('review_distribution', [1, 0, 0, 0, 0]),
    ('private_evidence', 'restricted'), ('released_sales', True),
])
def test_wrong_scope_stale_future_and_private_fields_fail_closed(field, value):
    body = copy.deepcopy(FACTS)
    body[field] = value
    assert run(body) is None


def test_lost_response_then_same_read_recovers():
    async def scenario():
        client = Client(FACTS, delay=.05)
        reader = reads.Reads(identity=client)
        with pytest.raises(TimeoutError):
            async with asyncio.timeout(.001):
                await reader.public_facts(SUBJECT)
        client.delay = 0
        assert await reader.public_facts(SUBJECT) is not None
        assert client.calls[0] == client.calls[1]
    asyncio.run(scenario())


@pytest.mark.parametrize('count', [0, 1, 1000, 1000000])
def test_totals_are_server_counts_not_page_lengths(count):
    now = datetime.now(timezone.utc)
    filters = search.Filters()
    body = dict(schema_version='catalog-public-total.v1', criteria=filters.fingerprint(), total=count, revision=1, as_of=now.isoformat())
    assert asyncio.run(reads.Reads(orders=Client(body)).search_total(filters, now)) == count
    body['as_of'] = (now-timedelta(seconds=16)).isoformat()
    assert asyncio.run(reads.Reads(orders=Client(body)).search_total(filters, now)) is None
    body['criteria'] = '0'*32
    assert asyncio.run(reads.Reads(orders=Client(body)).search_total(filters, now)) is None


def test_only_active_dollars_and_exact_minor_values():
    with pytest.raises(Exception):
        search.Filters(currency='LBP')
    with pytest.raises(ValidationError):
        models.PublicMoney(amount='1.001', currency='USD')
    assert str(models.PublicMoney(amount='5000.01', currency='USD').amount) == '5000.01'


def test_shareable_pagination_over_thousand_rows_and_filter_binding(monkeypatch):
    service = importlib.import_module(NAME + '.service')
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    rows = [SimpleNamespace(
        id=UUID(int=index+1), revision=1, organization_id=None, seller_type='private',
        facts=SimpleNamespace(brand='Sample', model=f'Model {index}', location='Beirut',
            price_minor=500001, currency='USD', sale_mode='fixed_price'),
        cover_id=UUID(int=2001+index), published_at=now, is_demo=True,
    ) for index in range(1000)]

    async def candidates(pool, filters, cursor):
        start = int(search.decode_cursor(cursor, filters, now)[0])+1 if cursor else 0
        return [(row, str(index)) for index, row in enumerate(rows[start:start+49], start)], start+49 < len(rows), now, now

    class PublicReads:
        async def timing_batch(self, ids): return {}, set()
        async def availability(self, row): return SimpleNamespace(status='available')
        async def search_total(self, filters, timestamp): return 1000

    monkeypatch.setattr(service, '_read_candidates', candidates)

    async def scenario():
        cursor, ids = '', []
        while True:
            page = await service.find(None, PublicReads(), search.Filters(), cursor)
            assert page.total == 1000
            assert len(page.items) <= 12
            ids.extend(item.id for item in page.items)
            cursor = page.next_cursor
            if not cursor: break
        assert ids == [str(row.id) for row in rows]
        stale = search.encode_cursor(search.Filters(), '0', rows[0].id, now)
        with pytest.raises(Exception):
            search.decode_cursor(stale, search.Filters(brand='Different'), now)
        with pytest.raises(Exception):
            search.decode_cursor(stale, search.Filters(), now+timedelta(days=2))
    asyncio.run(scenario())


def test_private_inspection_and_business_membership_are_distinct():
    service = importlib.import_module(NAME + '.service')
    private = SimpleNamespace(seller_type='private', facts=SimpleNamespace(sale_mode='fixed_price'))
    assert service.Resolved(private, None, None, None, True).state == 'unavailable'
    business = SimpleNamespace(seller_type='dealer', facts=SimpleNamespace(sale_mode='fixed_price'))
    membership = SimpleNamespace(state='revoked', platform_onboarded=True, authenticated_business=True, capabilities=['sales'])
    assert service.Resolved(business, SimpleNamespace(status='available'), membership, None, True).state == 'unavailable'


def test_document_and_gallery_source_bindings():
    row = dict(
        id=str(UUID(int=1)), seller_id=str(UUID(int=2)), organization_id=None, seller_type='private', seller_label='Sample seller',
        physical_watch_id=str(UUID(int=3)), revision=1, status='published',
        facts=dict(brand='Sample', model='Sample watch', reference='', year=None, condition='Declared condition', component_wear={},
            location='Beirut', included=[], no_documents=True, modified=False, modifications=[], ownership_confirmed=True,
            sale_mode='fixed_price', currency='USD', price_minor=500000),
        photo_ids=[str(UUID(int=4))], cover_id=str(UUID(int=4)), is_demo=True,
        registration=dict(watch_id=str(UUID(int=3)), listing_id=str(UUID(int=1)), sale_mode='fixed', revision=1),
        rules_version='sample.v1', published_at='2026-01-01T00:00:00Z',
    )
    assert source.PublicListing.model_validate(row).facts.no_documents is True
    row['facts']['included'] = ['papers']
    with pytest.raises(ValidationError): source.PublicListing.model_validate(row)
    row['facts']['no_documents'] = False
    assert source.PublicListing.model_validate(row).facts.no_documents is False
    row['photo_ids'] *= 2
    with pytest.raises(ValidationError): source.PublicListing.model_validate(row)


def test_new_total_timestamp_is_checked_after_receipt():
    filters = search.Filters()
    before = datetime.now(timezone.utc)

    class FreshClient:
        async def request(self, *args, **kwargs):
            await asyncio.sleep(.001)
            return httpx.Response(200, json=dict(schema_version='catalog-public-total.v1', criteria=filters.fingerprint(), total=1, revision=1, as_of=datetime.now(timezone.utc).isoformat()))
    assert asyncio.run(reads.Reads(orders=FreshClient()).search_total(filters, before)) == 1


def test_contract_cases_are_closed_and_recoverable():
    cases = json.loads((ROOT / 'packages/contracts-catalog/discovery/fixtures/public-read-cases.v1.json').read_text())['cases']
    indexed = {case['name']: case for case in cases}
    assert run(indexed['success']['body']) is not None
    assert run(indexed['denied']['body'], indexed['denied']['status']) is None
    assert run(indexed['stale']['body']) is None
    assert run(indexed['wrong_business']['body']) is None
    assert indexed['lost_response']['status'] is None
    assert run(indexed['success']['body']) is not None


def test_history_paginates_thousand_entries_with_stable_snapshot():
    entries = [dict(occurred_at='2026-01-01T00:00:00Z', summary_en=f'Released record {index} ⌚', summary_ar=f'سجل مكتمل {index} ⌚') for index in range(1000)]

    class HistoryClient:
        async def request(self, method, path, **kwargs):
            params = kwargs['params']
            start = int(params.get('cursor', '0'))
            body = copy.deepcopy(FACTS)
            body['history'] = entries[start:start+100]
            body['history_next_cursor'] = str(start+100) if start+100 < len(entries) else None
            return httpx.Response(200, json=body)

    async def scenario():
        reader = reads.Reads(identity=HistoryClient())
        cursor, collected = '', []
        while True:
            page = await reader.public_facts(SUBJECT, cursor, 1)
            assert page is not None
            assert page == await reader.public_facts(SUBJECT, cursor, 1)
            assert len(page.history) <= 100
            collected.extend(item.model_dump(mode='json') for item in page.history)
            if page.history_next_cursor is None:break
            cursor = page.history_next_cursor
        assert [entry['summary_en'] for entry in collected] == [entry['summary_en'] for entry in entries]
    asyncio.run(scenario())


@pytest.mark.parametrize('field,value', [
    ('revision', 2), ('listing_revision', 2),
    ('organization_id', '00000000-0000-0000-0000-000000000009'),
    ('history_next_cursor', 'position'), ('history_next_cursor', ''),
])
def test_history_continuation_rejects_changed_scope_revision_and_nonadvancing_cursor(field, value):
    body = copy.deepcopy(FACTS)
    body[field] = value
    assert asyncio.run(reads.Reads(identity=Client(body)).public_facts(SUBJECT, 'position', 1)) is None


def test_history_service_checks_current_visibility_and_recovers(monkeypatch):
    service = importlib.import_module(NAME + '.service')
    calls = []

    async def current(pool, reader, identifier):
        calls.append(identifier)
        return SUBJECT

    monkeypatch.setattr(service, 'canonical', current)

    async def scenario():
        client = Client(FACTS, status=403)
        reader = reads.Reads(identity=client)
        with pytest.raises(Exception):await service.history(None, reader, 'watch', 'position', 3, 1)
        client.status = 200
        page = await service.history(None, reader, 'watch', 'position', 3, 1)
        assert page.next_cursor is None and page.listing_revision == 3
        assert client.calls[0] == client.calls[1]
        count = len(client.calls)
        with pytest.raises(Exception):await service.history(None, reader, 'watch', 'position', 2, 1)
        assert len(client.calls) == count
        client.delay = 1
        with pytest.raises(Exception):await service.history(None, reader, 'watch', 'position', 3, 1)
        client.delay = 0
        assert await service.history(None, reader, 'watch', 'position', 3, 1) == page
    asyncio.run(scenario())
    assert len(calls) == 5


def test_history_schema_matches_runtime_and_exposes_continuation():
    schema = json.loads((ROOT / 'packages/contracts-catalog/discovery/public-facts.v1.schema.json').read_text())
    assert schema['properties'] == reads.PublicFacts.model_json_schema()['properties']
    assert 'history_next_cursor' in schema['required']
    assert schema['properties']['history']['maxItems'] == 100


def test_published_history_continuation_fixtures():
    cases = json.loads((ROOT / 'packages/contracts-catalog/discovery/fixtures/public-read-cases.v1.json').read_text())['cases']
    indexed = {case['name']: case for case in cases}
    first = run(indexed['history_first']['body'])
    assert first.history_next_cursor == 'history-page-2'
    reader = reads.Reads(identity=Client(indexed['history_last']['body']))
    last = asyncio.run(reader.public_facts(SUBJECT, first.history_next_cursor, first.revision))
    assert last.history_next_cursor is None
    assert first.history[0].summary_en != last.history[0].summary_en


@pytest.mark.parametrize('restriction', ['revoked', 'missing', 'onboarding', 'authentication', 'sales'])
def test_initial_history_requires_current_business_eligibility_and_recovers(monkeypatch, restriction):
    service = importlib.import_module(NAME + '.service')
    listing = SimpleNamespace(
        id=UUID(int=11), revision=3, organization_id=UUID(int=12), seller_type='dealer',
        seller_id=SUBJECT.seller_id, seller_label='Sample seller', physical_watch_id=SUBJECT.physical_watch_id,
        facts=SimpleNamespace(brand='Sample', model='Watch', location='Beirut', price_minor=500000,
            currency='USD', sale_mode='fixed_price', modifications=[], no_documents=True,
            reference='', year=None, component_wear={}, condition='Declared', included=[], modified=False),
        cover_id=UUID(int=13), photo_ids=[UUID(int=13)], published_at=datetime.now(timezone.utc), is_demo=True,
    )
    membership = SimpleNamespace(state='active', platform_onboarded=True, authenticated_business=True,
        capabilities=['sales'], public_name='Sample business')
    body = copy.deepcopy(FACTS)
    body.update(organization_id=str(listing.organization_id), released_sales=7,
        history=[dict(occurred_at='2026-01-01T00:00:00Z', summary_en='Released record', summary_ar='سجل مكتمل')],
        history_next_cursor='next-page')

    class PublicReads:
        def __init__(self):
            self.current = membership
            self.facts_calls = 0

        async def business(self, source):return self.current
        async def availability(self, source):return SimpleNamespace(status='available')
        async def credits(self, source):return None
        async def public_facts(self, source, cursor='', revision=None):
            self.facts_calls += 1
            return reads.PublicFacts.model_validate(body)

    async def current(pool, identifier):return listing
    monkeypatch.setattr(service, 'raw_detail', current)

    async def scenario():
        reader = PublicReads()
        if restriction == 'missing':reader.current = None
        elif restriction == 'revoked':membership.state = 'revoked'
        elif restriction == 'onboarding':membership.platform_onboarded = False
        elif restriction == 'authentication':membership.authenticated_business = False
        else:membership.capabilities = []
        for _ in range(2):
            detail = await service.view(None, reader, str(listing.id))
            assert detail.sale_state == 'unavailable'
            assert detail.history is None and detail.history_revision is None and detail.history_next_cursor is None
            assert detail.seller.completed_sales is None and detail.seller.joined_at is None
            assert detail.seller.city is None and detail.seller.review_distribution is None
            with pytest.raises(Exception):await service.history(None, reader, str(listing.id), '', 3, 1)
        assert reader.facts_calls == 0
        membership.state = 'active'
        membership.platform_onboarded = membership.authenticated_business = True
        membership.capabilities = ['sales']
        reader.current = membership
        detail = await service.view(None, reader, str(listing.id))
        assert detail.sale_state == 'available' and detail.seller.completed_sales == 7
        assert detail.history[0].summary_en == 'Released record'
        assert detail.history_revision == 1 and detail.history_next_cursor == 'next-page'
        page = await service.history(None, reader, str(listing.id), '', 3, 1)
        assert page.history == detail.history
        assert reader.facts_calls == 2
    asyncio.run(scenario())


@pytest.mark.parametrize('missing', ['summary_en', 'summary_ar'])
def test_history_requires_both_system_languages(missing):
    entry = dict(occurred_at='2026-01-01T00:00:00Z', summary_en='Released record', summary_ar='سجل مكتمل')
    del entry[missing]
    with pytest.raises(ValidationError):models.HistoryEntry.model_validate(entry)


def test_history_preserves_user_note_verbatim():
    note = 'ملاحظة Watch ⌚'
    entry = models.HistoryEntry(occurred_at='2026-01-01T00:00:00Z', summary_en='Released record', summary_ar='سجل مكتمل', user_note=note)
    assert entry.user_note == note


class Body(httpx.AsyncByteStream):
    def __init__(self, wait):
        self.wait = wait

    async def __aiter__(self):
        await self.wait()
        yield b'{}'


def test_orders_half_open_batch_admits_only_one_probe(monkeypatch):
    import bt_bulkheads

    async def scenario():
        loop = asyncio.get_running_loop()
        clock = SimpleNamespace(now=loop.time())
        monkeypatch.setattr(loop, 'time', lambda: clock.now)
        monkeypatch.setattr(bt_bulkheads, 'time', SimpleNamespace(monotonic=loop.time))
        entered, release = asyncio.Event(), asyncio.Event()
        calls = []

        async def expire_while_reading():
            clock.now += .351
            await asyncio.Future()

        async def remote(request):
            calls.append(request.url.path)
            if len(calls) <= 3:
                return httpx.Response(200, stream=Body(expire_while_reading))
            if len(calls) == 4:
                entered.set()
                await release.wait()
            return httpx.Response(200)

        client = bt_bulkheads.DependencyClient('orders', 'http://orders.test',
            timeout=.35, concurrency=16, failure_threshold=3, cooldown=5,
            transport=httpx.MockTransport(remote))
        async def availability(index):
            return await client.request('GET', f'/availability/{index}')

        try:
            for index in range(3):
                assert (await availability(index)).reason == 'timeout'
            assert (await client.request('GET', '/availability')).reason == 'circuit_open'
            assert len(calls) == 3
            clock.now += 5.01
            probe = asyncio.create_task(availability(3))
            await entered.wait()
            peers = await asyncio.gather(*(availability(index) for index in range(4, 7)))
            assert [peer.reason for peer in peers] == ['circuit_open'] * 3
            assert len(calls) == 4
            release.set()
            assert (await probe).status_code == 200
            assert client._active == 0
            recovered = await asyncio.gather(*(availability(index) for index in range(4)))
            assert all(response.status_code == 200 for response in recovered)
            assert len(calls) == 8
            assert client._active == 0
        finally:
            await client.aclose()

    asyncio.run(scenario())


def public_row(index, now, *, auction=False, dealer=False, status='published'):
    listing, seller, watch, cover, organization = (UUID(int=index * 10 + offset) for offset in range(5))
    return dict(id=listing, seller_id=seller, organization_id=organization if dealer else None,
        seller_type='dealer' if dealer else 'private', seller_label='Sample seller',
        physical_watch_id=watch, revision=3, status=status, cover_id=cover, photo_ids=[cover],
        facts=dict(brand='Sample', model=f'Watch {index}', reference='', year=None,
            condition='Declared', component_wear={}, location='Beirut', included=[], no_documents=True,
            modified=False, modifications=[], ownership_confirmed=True, currency='USD', price_minor=500000,
            sale_mode='auction' if auction else 'fixed_price'),
        is_demo=True, registration=dict(watch_id=watch, listing_id=listing,
            sale_mode='auction' if auction else 'fixed', revision=3),
        rules_version='sample.v1', published_at=now, position=str(index))


class BrowseStore:
    def __init__(self, now, rows):
        self.now, self.rows = now, rows

    def acquire(self, *, timeout):
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *error):
        pass

    async def fetchval(self, sql):
        assert sql == 'SELECT clock_timestamp()'
        return self.now

    async def fetch(self, sql, *args):
        if 'aliases_v1' in sql:
            return []
        assert 'FROM catalog_public_listings_v1' in sql
        published = [row for row in self.rows if row['status'] == 'published']
        if 'id=ANY' in sql:
            return [{key: value for key, value in row.items() if key != 'position'}
                for row in published if row['id'] in args[-1]]
        if len(args) == 5:
            published = [row for row in published if int(row['position']) > args[2]]
        return published[:args[-1]]


def browse_app(store):
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse
    from bt_contracts_core.errors import PublicError

    app = FastAPI()
    app.state.pool = store
    app.include_router(importlib.import_module(NAME + '.routes').router)

    @app.middleware('http')
    async def request_id(request: Request, call_next):
        request.state.request_id = 'test-request'
        return await call_next(request)

    @app.exception_handler(PublicError)
    async def public_error(request, error):
        return JSONResponse({'error': {'code': error.code}}, status_code=error.status)

    return app


def availability_body(row):
    return dict(listing_id=str(row['id']), watch_id=str(row['physical_watch_id']),
        sale_mode=row['registration']['sale_mode'], revision=1, is_demo=row['is_demo'],
        status='fenced' if row['facts']['sale_mode'] == 'auction' else 'available')


def timing_body(row, now, auction_id):
    end = (now + timedelta(hours=1)).isoformat()
    return dict(auction_id=str(UUID(int=auction_id)), listing_id=str(row['id']),
        starts_at=(now-timedelta(hours=1)).isoformat(), scheduled_ends_at=end, current_ends_at=end,
        server_time=now.isoformat(), status='live', revision=1, rules_version='sample.v1', extension_policy='none.v1')


@pytest.mark.parametrize('failure,reason', [
    ('timeout', 'timeout'), ('binding', 'bad_binding'), ('business', 'bad_binding'),
    ('timing', 'bad_binding'), ('half_open', 'circuit_open'),
])
def test_browse_route_keeps_verified_cards_and_recovers(failure, reason, monkeypatch, caplog):
    import bt_bulkheads

    async def scenario():
        now = datetime.now(timezone.utc)
        rows = [public_row(index, now, dealer=index == 1 and failure == 'business',
            auction=index == 1 and failure == 'timing') for index in range(1, 5)]
        draft = public_row(5, now, status='draft')
        app = browse_app(BrowseStore(now, [*rows, draft]))
        broken, total_reads = True, 0
        clock = SimpleNamespace(now=0)
        monkeypatch.setattr(bt_bulkheads, 'time', SimpleNamespace(monotonic=lambda: clock.now))
        release, probe_entered, refused = asyncio.Event(), asyncio.Event(), asyncio.Event()
        requests, refusals = [], []

        async def remote(request):
            nonlocal total_reads
            path = request.url.path
            if path == '/test-failure':
                return httpx.Response(503)
            if path == '/v1/public/listing-search-total':
                total_reads += 1
                return httpx.Response(200, json=dict(schema_version='catalog-public-total.v1',
                    criteria=request.url.params['criteria'], as_of=now.isoformat(), revision=1, total=4))
            row = next(row for row in rows if str(row['id']) == path.split('/')[3])
            requests.append(row['id'])
            body = availability_body(row)
            if broken and failure == 'half_open':
                probe_entered.set()
                await release.wait()
            if broken and row is rows[0]:
                if failure == 'timeout':
                    async def timeout_body():
                        raise httpx.ReadTimeout('test-response-body')
                    return httpx.Response(200, stream=Body(timeout_body))
                if failure == 'binding':
                    body['watch_id'] = str(rows[1]['physical_watch_id'])
            return httpx.Response(200, json=body)

        orders = bt_bulkheads.DependencyClient('orders', 'http://orders.test',
            timeout=.35, concurrency=16, failure_threshold=3, cooldown=5,
            transport=httpx.MockTransport(remote))
        app.state.discovery_orders = orders
        original_request = orders.request

        async def track_refusals(*args, **kwargs):
            result = await original_request(*args, **kwargs)
            if isinstance(result, bt_bulkheads.Unavailable) and result.reason == 'circuit_open':
                refusals.append(result)
                if len(refusals) == 3:
                    refused.set()
            return result

        orders.request = track_refusals

        class Authority:
            async def request(self, method, path, **kwargs):
                if path == '/v1/auction-timing':
                    items = [] if broken else [timing_body(rows[0], now, 100)]
                    return httpx.Response(200, json=dict(version=1, items=items,
                        missing_listing_ids=[], server_time=now.isoformat()))
                organization = rows[0]['organization_id'] if not broken else rows[1]['seller_id']
                return httpx.Response(200, json=dict(id=str(organization), public_name='Sample dealer',
                    kind='dealer', capabilities=['sales'], state='active', revision=1, sample=True,
                    platform_onboarded=True, authenticated_business=True))

        app.state.discovery_auction = app.state.discovery_identity = Authority()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog.test') as api:
                path = '/v1/discovery/watches'
                if failure == 'half_open':
                    for _ in range(3):
                        await orders.request('GET', '/test-failure')
                    clock.now += 5.01
                    pending = asyncio.create_task(api.get(path))
                    async with asyncio.timeout(.25):
                        await probe_entered.wait()
                        await refused.wait()
                    assert len(requests) == 1
                    release.set()
                    first = await pending
                else:
                    first = await api.get(path)
                assert first.status_code == 200
                page = first.json()
                assert page['partial'] and page['total'] is None and page['next_cursor'] is None
                assert [item['id'] for item in page['items']] == [str(row['id']) for row in rows]
                assert all(item['demo'] for item in page['items'])
                states = {item['id']: item['sale_state'] for item in page['items']}
                verified = requests[0] if failure == 'half_open' else rows[1]['id']
                assert states[str(verified)] == 'available'
                assert list(states.values()).count('unavailable') == (3 if failure == 'half_open' else 1)
                assert total_reads == 0
                assert f'reason={reason}' in caplog.text
                assert 'test-response-body' not in caplog.text and 'test-request' not in caplog.text

                broken = False
                recovered = (await api.get(path)).json()
                assert not recovered['partial'] and recovered['total'] == 4
                assert [item['sale_state'] for item in recovered['items']] == ['available'] * 4
                assert len(requests) == (5 if failure == 'half_open' else 8)
        finally:
            release.set()
            await orders.aclose()

    asyncio.run(scenario())


class PublishedAuthority:
    def __init__(self, rows, timing):
        self.rows, self.timing = rows, timing
        self.unavailable = set()

    async def request(self, method, path, **kwargs):
        if path == '/v1/auction-timing':
            return httpx.Response(200, json=self.timing)
        if path == '/v1/public/listing-search-total':
            return httpx.Response(404)
        row = next(row for row in self.rows if str(row['id']) == path.split('/')[3])
        if row['id'] in self.unavailable:
            return httpx.Response(503)
        return httpx.Response(200, json=availability_body(row))


def test_browse_recognizes_explicitly_missing_auctions_and_paginates_partial_results():
    async def scenario():
        now = datetime.now(timezone.utc)
        rows = [public_row(index, now, auction=index == 1) for index in range(1, 5)]
        authority = PublishedAuthority(rows, dict(version=1, items=[],
            missing_listing_ids=[str(rows[0]['id'])], server_time=now.isoformat()))
        app = browse_app(BrowseStore(now, rows))
        app.state.discovery_orders = app.state.discovery_auction = authority
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog.test') as api:
            path = '/v1/discovery/watches'
            page = (await api.get(path)).json()
            assert not page['partial'] and page['total'] is None
            assert [item['sale_state'] for item in page['items']] == ['not_started', 'available', 'available', 'available']

            authority.unavailable.add(rows[1]['id'])
            first = (await api.get(path, params={'limit': 2})).json()
            assert first['partial'] and first['total'] is None and first['next_cursor']
            assert [item['sale_state'] for item in first['items']] == ['not_started', 'unavailable', 'available']
            second = (await api.get(path, params={'limit': 2, 'cursor': first['next_cursor']})).json()
            assert not second['partial'] and second['next_cursor'] is None
            all_ids = [item['id'] for item in first['items'] + second['items']]
            assert all_ids == [str(row['id']) for row in rows]

    asyncio.run(scenario())


@pytest.mark.parametrize('failure,reason', [
    ('deadline', 'total_deadline'), ('deadline_after_read', 'total_deadline'), ('source', 'invalid_source'),
    ('all_down', 'all_authority_unknown'), ('duplicate', 'duplicate_listing'),
    ('invalid_page', 'invalid_page'),
])
def test_search_failure_classes_remain_distinct(failure, reason, monkeypatch, caplog):
    async def scenario():
        now = datetime.now(timezone.utc)
        rows = [public_row(index, now, auction=True) for index in range(1, 5)]
        items = [timing_body(row, now, 100 + index) for index, row in enumerate(rows)]
        page = dict(version=1, items=items, missing_listing_ids=[], server_time=now.isoformat())
        authority = PublishedAuthority(rows, page)
        store = BrowseStore(now, rows)
        app = browse_app(store)
        app.state.discovery_orders = app.state.discovery_auction = authority
        sort = 'newest'
        if failure == 'source':
            rows[0]['registration']['listing_id'] = rows[1]['id']
        elif failure == 'all_down':
            authority.unavailable.update(row['id'] for row in rows)
        elif failure in ('deadline', 'deadline_after_read'):
            loop = asyncio.get_running_loop()
            clock = SimpleNamespace(now=loop.time())
            monkeypatch.setattr(loop, 'time', lambda: clock.now)
            request = authority.request

            async def late_read(method, path, **kwargs):
                if path.startswith('/v1/listings/') and str(rows[0]['id']) in path:
                    clock.now += 1
                    await asyncio.Future()
                return await request(method, path, **kwargs)

            if failure == 'deadline':
                authority.request = late_read
            else:
                fetch = store.fetch

                async def delayed_empty_source(sql, *args):
                    rows = await fetch(sql, *args)
                    if 'FROM catalog_public_listings_v1' in sql:
                        clock.now += 1
                        return []
                    return rows

                store.fetch = delayed_empty_source
        else:
            sort = 'ending_soon'
            if failure == 'duplicate':
                items[1]['listing_id'] = items[0]['listing_id']
            else:
                page['next_cursor'] = items[0]['auction_id']
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog.test') as api:
            response = await api.get('/v1/discovery/watches', params={'sort': sort})
        assert response.status_code == 503
        assert response.json() == {'error': {'code': 'unavailable'}}
        assert f'reason={reason}' in caplog.text

    asyncio.run(scenario())


@pytest.mark.parametrize('sort', ['newest', 'ending_soon'])
def test_unavailable_leading_card_preserves_verified_slot_and_cursor(sort):
    async def scenario():
        now = datetime.now(timezone.utc)
        rows = [public_row(index, now, auction=sort == 'ending_soon') for index in range(1, 5)]
        items = [timing_body(row, now, 100 + index) for index, row in enumerate(rows)]

        class EndingAuthority(PublishedAuthority):
            async def request(self, method, path, **kwargs):
                if path == '/v1/auction-timing':
                    cursor = kwargs['params'].get('cursor')
                    start = next(index + 1 for index, item in enumerate(items)
                        if item['auction_id'] == cursor) if cursor else 0
                    self.timing['items'] = items[start:]
                return await super().request(method, path, **kwargs)

        authority = EndingAuthority(rows, dict(version=1, missing_listing_ids=[], server_time=now.isoformat()))
        authority.unavailable.update(row['id'] for row in rows[::2])
        app = browse_app(BrowseStore(now, rows))
        app.state.discovery_orders = app.state.discovery_auction = authority
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog.test') as api:
            path = '/v1/discovery/watches'
            params = {'sort': sort, 'limit': 1}
            first = (await api.get(path, params=params)).json()
            assert first['partial'] and first['total'] is None and first['next_cursor']
            assert [item['sale_state'] for item in first['items']] == ['unavailable', 'available', 'unavailable']
            second = (await api.get(path, params={**params, 'cursor': first['next_cursor']})).json()
            assert not second['partial'] and second['next_cursor'] is None
            assert [item['sale_state'] for item in second['items']] == ['available']
            assert [item['id'] for item in first['items'] + second['items']] == [str(row['id']) for row in rows]

    asyncio.run(scenario())
