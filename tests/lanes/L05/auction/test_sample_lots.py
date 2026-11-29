"""A labelled sample lot takes bids only from bidders Identity marks as sample bidders."""
import os
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from bt_contracts.auction.core.models import BidCommand
from bt_runtime.app.db import create_pool
from fastapi import Request
from bt_runtime.app.settings import Settings
from service_app.main import create_app
from test_admission import BUYER, OTHER, Upstreams, bid, headers, open_auction


class SampleUpstreams(Upstreams):
    """The shared upstream stand-ins, answering with the full canonical Catalog listing."""

    def __init__(self):
        super().__init__()
        self.is_demo = True
        sample = self.actors[str(OTHER)].model_copy(deep=True)
        sample.roles = sorted({*sample.roles, 'sample_bidder'})
        self.actors[str(OTHER)] = sample

    def handle(self, request):
        if request.url.host == 'orders' and request.url.path.startswith('/internal/v2/'):
            # The shared Orders stand-in answers the V1 fence read; V2 reads fall back to it.
            return httpx.Response(404)
        if request.url.host != 'catalog':
            return super().handle(request)
        assert request.url.path == f'/v1/listings/{self.listing_id}'
        listing = {'id': str(self.listing_id), 'physical_watch_id': str(self.watch_id),
            'seller_id': str(self.listing_seller_id), 'organization_id': None, 'revision': 1,
            'status': 'published' if self.published else 'hidden',
            'facts': {'sale_mode': 'auction', 'currency': 'USD'},
            'registration': {'watch_id': str(self.watch_id), 'listing_id': str(self.listing_id),
                'sale_mode': 'auction', 'revision': 1}}
        if self.is_demo is not None:
            listing['is_demo'] = self.is_demo
        return httpx.Response(200, json=listing)


@pytest_asyncio.fixture
async def lots(database_url):
    upstream = SampleUpstreams()
    modules = Path(os.environ.get('BT_MODULES_PATH', '/app/modules'))
    app = create_app(Settings(database_url=database_url, modules_path=modules), upstream.dependencies())

    # The same engine seam the private maximum route calls once sign-in is verified.
    @app.post('/test/maximum/{auction_id}')
    async def maximum(auction_id: UUID, command: BidCommand, request: Request):
        return await app.state.auction.submit(request, auction_id, command, kind='maximum')

    app.state.pool = await create_pool(database_url)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
        yield client, app, upstream
    await app.state.pool.close()
    await app.state.auction.dependencies.close()


async def lot_state(app):
    async with app.state.pool.acquire() as tx:
        lot = await tx.fetchrow('SELECT * FROM auction_lots')
        return (dict(lot), await tx.fetchval('SELECT count(*) FROM auction_bids'),
            await tx.fetchval('SELECT count(*) FROM auction_maxima'))


async def test_sample_lot_refuses_a_bid_from_a_bidder_who_is_not_a_sample_bidder(lots):
    _, app, _ = lots
    auction = await open_auction(lots)
    before = await lot_state(app)
    refused = await bid(lots, auction, BUYER)
    assert refused.status_code == 403, refused.text
    assert refused.json()['error']['code'] == 'sample_lot_reserved'
    assert await lot_state(app) == before


async def test_sample_lot_refuses_a_private_maximum_from_a_bidder_who_is_not_a_sample_bidder(lots):
    client, app, upstream = lots
    auction = await open_auction(lots)
    before = await lot_state(app)
    refused = await client.post(f'/test/maximum/{auction}', headers=headers(BUYER), json={
        'amount_minor': 450000, 'expected_revision': 1,
        'fee_quote_id': upstream.quote(auction, BUYER, 450000)})
    assert refused.status_code == 403, refused.text
    assert refused.json()['error']['code'] == 'sample_lot_reserved'
    assert await lot_state(app) == before


async def test_sample_lot_takes_a_bid_from_a_sample_bidder(lots):
    _, app, _ = lots
    auction = await open_auction(lots)
    accepted = await bid(lots, auction, OTHER)
    assert accepted.status_code == 200 and accepted.json()['status'] == 'succeeded'
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval('SELECT leader_id FROM auction_lots') == OTHER


async def test_lot_that_is_not_a_sample_takes_a_bid_from_any_buyer(lots):
    _, app, upstream = lots
    upstream.is_demo = False
    auction = await open_auction(lots)
    accepted = await bid(lots, auction, BUYER)
    assert accepted.status_code == 200 and accepted.json()['status'] == 'succeeded'
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval('SELECT leader_id FROM auction_lots') == BUYER


@pytest.mark.parametrize('flag', [None, 'true', 1])
async def test_bid_is_refused_when_the_sample_label_cannot_be_read(lots, flag):
    _, app, upstream = lots
    auction = await open_auction(lots)
    before = await lot_state(app)
    upstream.is_demo = flag
    refused = await bid(lots, auction, BUYER, key=str(uuid4()))
    assert refused.status_code == 503, refused.text
    assert refused.json()['error']['code'] == 'catalog_unavailable'
    assert await lot_state(app) == before
