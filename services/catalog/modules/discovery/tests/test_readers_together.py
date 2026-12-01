"""Readers opening the watch list at the same moment all get it, and an unconfirmed listing never shows as for sale.

On 2026-11-30, 8 guest reads of the watch list sent together got 503 for 6 of 8 on the demo and 5 of 8 on live.
A single read never did: each read checks its listings in batches against Orders and Identity, and the shared
service client turned away every call over its concurrency cap, which failed the whole page.
"""
import asyncio
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover

module = next(m for m in discover(Path(__file__).parents[1]) if m.id == 'L04.discovery')
service = __import__(module.load('service.py:find').__module__, fromlist=['find'])
repository = __import__(module.load('search.py:Filters').__module__, fromlist=['Filters'])
contract = __import__(module.load('source_contract.py:parse_row').__module__, fromlist=['parse_row'])
dependencies = __import__(module.load('dependencies.py:from_app').__module__, fromlist=['from_app'])
upstream = __import__(module.load('upstream.py:lifecycle').__module__, fromlist=['lifecycle'])

LISTINGS = 8


def ref(prefix, index):
    return UUID(f'{prefix}0000000-0000-4000-8000-{index + 1:012d}')


def listing(index):
    return contract.parse_row({
        'id': ref('0', index), 'seller_id': ref('2', 0), 'organization_id': ref('3', index),
        'seller_type': 'dealer', 'seller_label': 'Sample business', 'physical_watch_id': ref('1', index),
        'revision': 3, 'status': 'published',
        'facts': {'brand': 'Sample', 'model': 'Test watch', 'reference': '1', 'year': 2020,
                  'condition': 'Test listing.', 'component_wear': {}, 'location': 'Beirut', 'included': ['box'],
                  'no_documents': True, 'modified': False, 'modifications': [], 'ownership_confirmed': True,
                  'sale_mode': 'fixed_price', 'currency': 'USD', 'price_minor': 100000},
        'photo_ids': [ref('4', index)], 'cover_id': ref('4', index), 'is_demo': True,
        'registration': {'watch_id': ref('1', index), 'listing_id': ref('0', index), 'sale_mode': 'fixed', 'revision': 1},
        'rules_version': 'marketplace.s1.v1', 'published_at': datetime(2026, 1, 1, tzinfo=timezone.utc)})


SOURCES = {source.id: source for source in map(listing, range(LISTINGS))}
BUSINESSES = {source.organization_id: source for source in SOURCES.values()}


def orders(request):
    parts = request.url.path.split('/')
    if len(parts) == 5 and parts[4] == 'availability' and UUID(parts[3]) in SOURCES:
        source = SOURCES[UUID(parts[3])]
        return httpx.Response(200, json={'watch_id': str(source.physical_watch_id), 'listing_id': str(source.id),
            'sale_mode': 'fixed', 'status': 'available', 'revision': 1, 'is_demo': True})
    return httpx.Response(404)


def identity(request):
    parts = request.url.path.split('/')
    if len(parts) == 4 and parts[2] == 'businesses' and UUID(parts[3]) in BUSINESSES:
        return httpx.Response(200, json={'id': parts[3], 'public_name': 'Sample business', 'kind': 'dealer',
            'capabilities': ['sales'], 'state': 'active', 'revision': 1, 'sample': True,
            'platform_onboarded': True, 'authenticated_business': True})
    return httpx.Response(404)


def missing(request):
    return httpx.Response(404)


async def read_list(monkeypatch, readers, peers):
    """Send `readers` list reads at once through the shipped discovery clients and their settings."""
    async def candidates(pool, filters, cursor):
        return [(source, str(index)) for index, source in enumerate(SOURCES.values())], False, None, datetime.now(timezone.utc)

    def delayed(answer, delay):
        async def handle(request):
            await asyncio.sleep(delay)
            return answer(request)
        return handle

    monkeypatch.setattr(service, '_read_candidates', candidates)
    monkeypatch.setattr(upstream, 'DependencyClient', lambda name, origin, **budgets: DependencyClient(
        name, origin, transport=httpx.MockTransport(delayed(*peers[name])), **budgets))
    app = type('App', (), {})()
    app.state = type('State', (), {})()
    stop = asyncio.Event()
    running = asyncio.create_task(upstream.lifecycle(app, stop))
    try:
        await asyncio.sleep(0)
        reads = dependencies.from_app(app)
        return await asyncio.gather(*(service.find(None, reads, repository.Filters()) for _ in range(readers)),
                                    return_exceptions=True)
    finally:
        stop.set()
        await running


def outcome(page):
    if isinstance(page, PublicError):
        return page.status
    if isinstance(page, BaseException):
        return repr(page)
    return [item.sale_state for item in page.items]


@pytest.mark.asyncio
@pytest.mark.parametrize('readers', [8, 16])
async def test_readers_arriving_together_all_get_the_list(monkeypatch, readers):
    peers = {'orders.availability.v1': (orders, .03), 'identity.businesses.v1': (identity, .03),
             'auction.public.v1': (missing, .03), 'catalog.public-media.v1': (missing, .03)}
    pages = await read_list(monkeypatch, readers, peers)
    assert [outcome(page) for page in pages] == [['available'] * LISTINGS] * readers


@pytest.mark.asyncio
async def test_a_business_that_cannot_be_confirmed_never_shows_as_for_sale(monkeypatch):
    # Identity answers slower than its deadline, so no business standing is ever confirmed.
    peers = {'orders.availability.v1': (orders, .03), 'identity.businesses.v1': (identity, 1),
             'auction.public.v1': (missing, .03), 'catalog.public-media.v1': (missing, .03)}
    pages = await read_list(monkeypatch, 8, peers)
    assert [outcome(page) for page in pages] == [503] * 8


@pytest.mark.asyncio
async def test_a_finished_call_is_never_joined():
    # A call that has ended but is still listed for a moment must not hand its answer to a new reader.
    asked = []

    def answer(request):
        asked.append(request.url.path)
        return identity(request)

    client = DependencyClient('identity.businesses.v1', 'http://identity', transport=httpx.MockTransport(answer))
    source = next(iter(SOURCES.values()))
    path = '/v1/businesses/' + str(source.organization_id)
    finished = asyncio.get_running_loop().create_future()
    finished.set_result(None)
    dependencies._in_flight[(client, path)] = finished
    try:
        business = await dependencies.Reads(identity=client).business(source)
        assert asked == [path]
        assert business is not None and business.id == source.organization_id
        await asyncio.sleep(0)
        assert (client, path) not in dependencies._in_flight
    finally:
        dependencies._in_flight.pop((client, path), None)
        await client.aclose()
