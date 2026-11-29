"""One seller's listings a shopper can act on now, with an exact total, for the public seller profile."""
import asyncio
from datetime import datetime, timedelta, timezone
import httpx
import pytest
from bt_contracts_core.errors import PublicError
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from fixture_data import change_mode, listing_id, reference, source_row
from fixture_reads import State
from test_discovery import PROVIDER_AUCTION, database_access, environment, provider, service

PRIVATE = reference('2')
OTHER = reference('2', 1)
DEALER = reference('3', 0)


def seller_rows():
    rows = [source_row(index) for index in range(30)]
    for index in range(25, 27):
        rows[index]['owner_subject_id'] = OTHER
    for index in range(27, 30):
        change_mode(rows[index], 'fixed_price')
        rows[index].update(seller_type='dealer', seller_label='Sample business fixture', organization_id=DEALER)
    for index in (1, 2):
        change_mode(rows[index], 'fixed_price')
    rows[24]['published_at'] = datetime.now(timezone.utc) + timedelta(days=1)
    return rows


@pytest.mark.asyncio
async def test_private_seller_pages_count_only_listings_open_to_shoppers(database_url, database_owner_url):
    async with environment(database_url, database_owner_url, rows=seller_rows()) as (owner, pool, state, reads):
        state.order_states[listing_id(2)] = 'reserved'
        first = await service.seller_listings(pool, reads, 'private', PRIVATE, 1)
        second = await service.seller_listings(pool, reads, 'private', PRIVATE, 2)
        # 25 own rows, minus one not yet published and one reserved; never another seller's or a business's.
        assert first.total == second.total == 23
        assert len(first.items) == 20 and len(second.items) == 3
        shown = [item.id for item in first.items + second.items]
        assert len(set(shown)) == 23
        assert listing_id(2) not in shown and listing_id(24) not in shown
        assert not {listing_id(index) for index in range(25, 30)} & set(shown)
        assert first.items[0].title == 'Rolex Oyster Perpetual 36'
        assert (await service.seller_listings(pool, reads, 'private', PRIVATE, 3)).items == []
        await owner.execute('UPDATE catalog_listings SET is_hidden=true WHERE id=$1::uuid', listing_id(0))
        assert (await service.seller_listings(pool, reads, 'private', PRIVATE, 1)).total == 22


@pytest.mark.asyncio
async def test_dealer_listings_follow_the_business_not_the_person(database_url, database_owner_url):
    async with environment(database_url, database_owner_url, rows=seller_rows()) as (owner, pool, state, reads):
        page = await service.seller_listings(pool, reads, 'dealer', DEALER, 1)
        assert page.total == 3 and {item.id for item in page.items} == {listing_id(index) for index in range(27, 30)}
        assert (await service.seller_listings(pool, reads, 'private', DEALER, 1)).total == 0
        state.revoked_businesses.add(DEALER)
        assert (await service.seller_listings(pool, reads, 'dealer', DEALER, 1)).total == 0


@pytest.mark.asyncio
async def test_unknown_stock_fails_the_page_instead_of_shrinking_it(database_url, database_owner_url):
    async with environment(database_url, database_owner_url, rows=seller_rows()) as (owner, pool, state, reads):
        state.orders_unavailable = True
        with pytest.raises(PublicError) as failure:
            await service.seller_listings(pool, reads, 'private', PRIVATE, 1)
        assert failure.value.status == 503


@pytest.mark.asyncio
async def test_seller_listings_route_is_served(database_url, database_owner_url):
    app = create_app(Settings(database_url=database_url)); clients = {}; owner = None
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            owner, rows = await provider(database_owner_url, rows=seller_rows())
            state = State(rows, PROVIDER_AUCTION); clients = state.clients()
            while not hasattr(app.state, 'discovery_media'): await asyncio.sleep(0)
            for name, value in clients.items(): setattr(app.state, 'discovery_' + name, value)
            try:
                response = await client.get(f'/v1/discovery/sellers/private/{PRIVATE.upper()}/listings?page=2')
                assert response.status_code == 200
                body = response.json()
                assert body['seller_id'] == PRIVATE and body['page'] == 2 and body['page_size'] == 20 and body['total'] == 24
                assert len(body['items']) == 4 and set(body['items'][0]) == {'id', 'title'}
                assert (await client.get(f'/v1/discovery/sellers/brand/{PRIVATE}/listings')).status_code == 422
                assert (await client.get('/v1/discovery/sellers/private/not-a-seller/listings')).status_code == 422
                assert (await client.get(f'/v1/discovery/sellers/private/{"-" * 36}/listings')).status_code == 404
                assert (await client.get(f'/v1/discovery/sellers/private/{PRIVATE}/listings?page=0')).status_code == 422
                assert (await client.post(f'/v1/discovery/sellers/private/{PRIVATE}/listings')).status_code == 405
            finally:
                await owner.close(); await asyncio.gather(*(value.aclose() for value in clients.values()))
