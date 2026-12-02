"""A buyer names the watches they bought from Catalog's own record, even once the listing is no longer on sale."""
import json
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

PATH = '/v1/buyer/owned-watch-titles'


def facts(brand, model, reference):
    return json.dumps({'brand': brand, 'model': model, 'reference': reference})


@pytest.mark.asyncio
async def test_a_buyer_reads_the_titles_of_the_watches_they_bought_and_nothing_else(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='catalog'))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    buyer, seller, stranger = uuid4(), uuid4(), uuid4()
    bought, sold, other = (uuid4() for _ in range(3))
    watches = {bought: uuid4(), sold: uuid4(), other: uuid4()}
    orders = {'items': [
        {'id': str(uuid4()), 'watch_id': str(watches[bought]), 'buyer_id': str(buyer), 'seller_id': str(seller)},
        {'id': str(uuid4()), 'watch_id': str(watches[sold]), 'buyer_id': str(buyer), 'seller_id': str(seller)},
        # Another person's purchase of the third watch, which this buyer reads as an ordinary seller or bystander.
        {'id': str(uuid4()), 'watch_id': str(watches[other]), 'buyer_id': str(stranger), 'seller_id': str(seller)},
    ]}

    def identity(request):
        who = {'buyer': buyer, 'stranger': stranger}.get(request.headers['Authorization'][7:])
        if who is None:
            return httpx.Response(401)
        return httpx.Response(200, json={
            'actor': {'subject_id': str(who), 'session_id': 'owned', 'organization_id': None},
            'roles': ['buyer'], 'permissions': [], 'organizations': [], 'organization_grants': []})

    def order_list(request):
        mine = [item for item in orders['items']
                if item['buyer_id'] == str(buyer if request.headers['Authorization'] == 'Bearer buyer' else stranger)]
        return httpx.Response(200, json={'items': mine})

    app.state.catalog_clients = {
        'identity': DependencyClient('identity', 'http://identity', transport=httpx.MockTransport(identity)),
        'orders': DependencyClient('orders', 'http://orders', transport=httpx.MockTransport(order_list)),
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')
    try:
        for listing, brand, model, reference, hidden in (
            (bought, 'Seiko', '5 Automatic', 'SNK-809', False),
            # Sold and taken off sale: the listing is no longer served, its facts stay.
            (sold, 'Casio', 'F-91W', 'F-91W-1', True),
            (other, 'Omega', 'Speedmaster', '311', False),
        ):
            await owner.execute(
                """INSERT INTO catalog_listings(id,owner_subject_id,seller_type,seller_label,physical_watch_id,facts,is_hidden)
                VALUES($1,$2,'private','Sample seller',$3,$4::jsonb,$5)""",
                listing, seller, watches[listing], facts(brand, model, reference), hidden)
        ids = ','.join(str(item) for item in (bought, sold, other, uuid4()))
        answer = await client.get(PATH, params={'ids': ids}, headers={'Authorization': 'Bearer buyer'})
        assert answer.status_code == 200, answer.text
        assert sorted(answer.json()['items'], key=lambda item: item['id']) == sorted([
            {'id': str(bought), 'brand': 'Seiko', 'model': '5 Automatic', 'reference': 'SNK-809'},
            {'id': str(sold), 'brand': 'Casio', 'model': 'F-91W', 'reference': 'F-91W-1'},
        ], key=lambda item: item['id'])
        # A person who bought none of these gets an empty answer, not a refusal that would confirm a listing.
        stranger_only = await client.get(PATH, params={'ids': f'{bought},{sold}'}, headers={'Authorization': 'Bearer stranger'})
        assert stranger_only.status_code == 200 and stranger_only.json() == {'items': []}
        for bad in ('not-a-listing', ','.join(str(uuid4()) for _ in range(51))):
            invalid = await client.get(PATH, params={'ids': bad}, headers={'Authorization': 'Bearer buyer'})
            assert invalid.status_code == 422 and invalid.json()['error']['code'] == 'invalid_listing'
        assert (await client.get(PATH, params={'ids': str(bought)})).status_code == 401
    finally:
        await client.aclose()
        await owner.close()
        await pool.close()
