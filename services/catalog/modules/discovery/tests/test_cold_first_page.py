"""A cold first page answers inside its budget, and a page with an unknown authority still answers 503.

On 2026-12-01 the connected walkthrough's first watch list read answered 503 'unavailable' in about 1 of 100
runs on main and on the demo line. Its peer reads ran in up to four serial batches of four, so a cold page paid
each batch's wait in turn: green runs already spent up to 560 ms of the .95 s page budget there.
Every peer read here takes the same fixed delay; four serial batches pass the budget, one concurrent pass does not.
"""
import asyncio
import logging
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

LISTINGS = 16
# Inside each peer client's .35 s deadline; 4 serial batches take over 1 s, one pass of 8 at once about .52 s.
PEER_DELAY = .26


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
BUSINESSES = {source.organization_id for source in SOURCES.values()}


def orders_without(unknown):
    def orders(request):
        parts = request.url.path.split('/')
        if len(parts) == 5 and parts[4] == 'availability' and UUID(parts[3]) in SOURCES and UUID(parts[3]) not in unknown:
            source = SOURCES[UUID(parts[3])]
            return httpx.Response(200, json={'watch_id': str(source.physical_watch_id), 'listing_id': str(source.id),
                'sale_mode': 'fixed', 'status': 'available', 'revision': 1, 'is_demo': True})
        return httpx.Response(404)
    return orders


def identity(request):
    parts = request.url.path.split('/')
    if len(parts) == 4 and parts[2] == 'businesses' and UUID(parts[3]) in BUSINESSES:
        return httpx.Response(200, json={'id': parts[3], 'public_name': 'Sample business', 'kind': 'dealer',
            'capabilities': ['sales'], 'state': 'active', 'revision': 1, 'sample': True,
            'platform_onboarded': True, 'authenticated_business': True})
    return httpx.Response(404)


def missing(request):
    return httpx.Response(404)


async def first_page(monkeypatch, unknown=frozenset()):
    """One cold first page through the shipped discovery clients, every peer read taking PEER_DELAY."""
    async def candidates(pool, filters, cursor):
        now = datetime.now(timezone.utc)
        return [(source, str(index)) for index, source in enumerate(SOURCES.values())], False, now, now

    def delayed(answer):
        async def handle(request):
            await asyncio.sleep(PEER_DELAY)
            return answer(request)
        return handle

    peers = {'orders.availability.v1': orders_without(unknown), 'identity.businesses.v1': identity,
             'auction.public.v1': missing, 'catalog.public-media.v1': missing}
    monkeypatch.setattr(service, '_read_candidates', candidates)
    monkeypatch.setattr(upstream, 'DependencyClient', lambda name, origin, **budgets: DependencyClient(
        name, origin, transport=httpx.MockTransport(delayed(peers[name])), **budgets))
    app = type('App', (), {})()
    app.state = type('State', (), {})()
    stop = asyncio.Event()
    running = asyncio.create_task(upstream.lifecycle(app, stop))
    try:
        await asyncio.sleep(0)
        reads = dependencies.from_app(app, 'cold-page-request')
        try:
            return await service.find(None, reads, repository.Filters())
        except PublicError as error:
            return error
    finally:
        stop.set()
        await running


@pytest.mark.asyncio
async def test_a_cold_first_page_answers_inside_its_budget(monkeypatch):
    page = await first_page(monkeypatch)
    assert not isinstance(page, PublicError), (page.status, page.code)
    assert [item.sale_state for item in page.items] == ['available'] * repository.Filters().limit
    assert page.next_cursor is not None


@pytest.mark.asyncio
async def test_an_unknown_authority_on_the_page_still_answers_503_and_names_its_stage(monkeypatch, caplog):
    # The shipped app stops this logger propagating, so listen on it directly.
    logger = logging.getLogger('beirut_time')
    logger.addHandler(caplog.handler)
    try:
        page = await first_page(monkeypatch, unknown={ref('0', 2)})
    finally:
        logger.removeHandler(caplog.handler)
    assert isinstance(page, PublicError) and (page.status, page.code) == (503, 'unavailable')
    [record] = [r for r in caplog.records if r.getMessage() == 'catalog.discovery.unavailable']
    assert record.fields['stage'] == 'authority_unknown'
    assert record.fields['availability'] is False and record.fields['business'] is True
    assert record.fields['request_id'] == 'cold-page-request'
