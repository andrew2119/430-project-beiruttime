"""A business member with no personal selling approval sells auctions for their business."""
import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4
from bt_runtime.principal import OrganizationGrant
from test_admission import BUYER, SELLER, headers, rules

SELLING = ['business.stock.write', 'identity.listings.publish']


def member(upstream, *organizations):
    """The seller signs in with no business selected and no personal selling approval."""
    actor = upstream.actors[str(SELLER)]
    actor.roles = ['buyer', 'dealer']
    actor.permissions = []
    actor.organizations = list(organizations)
    actor.organization_grants = [OrganizationGrant(organization_id=organization, permissions=SELLING, roles=['dealer'])
                                 for organization in organizations]


async def lot(app, seller_id, organization):
    """An auction already open for this seller, as the opening step stores it."""
    now = datetime.now(timezone.utc)
    auction = uuid4()
    async with app.state.pool.acquire() as tx:
        await tx.execute('''INSERT INTO auction_lots (id,listing_id,watch_id,seller_id,seller_organization_id,currency,
            opening_minor,increment_bands,starts_at,ends_at,high_value_minor,commitment_id)
            VALUES ($1,$2,$3,$4,$5,'USD',400000,$6::jsonb,$7,$8,1000000,'test-commitment')''',
            auction, uuid4(), uuid4(), seller_id, organization, json.dumps([{'from_minor': 0, 'step_minor': 10000}]),
            now - timedelta(minutes=1), now + timedelta(hours=1))
    return str(auction)


async def test_the_dealer_owner_reads_their_business_auctions_without_naming_the_business(api):
    client, app, upstream = api
    business = uuid4()
    member(upstream, business)
    theirs = await lot(app, uuid4(), business)
    await lot(app, SELLER, None)
    mine = await client.get('/v1/seller/auctions', headers=headers(SELLER))
    assert mine.status_code == 200, mine.text
    assert [item['id'] for item in mine.json()['items']] == [theirs]
    # A personally approved seller keeps reading only their own personal auctions.
    personal = await client.get('/v1/seller/auctions', headers=headers(BUYER))
    assert personal.status_code == 200 and personal.json()['items'] == []


async def test_a_person_in_two_businesses_is_asked_which_business_they_sell_for(api):
    client, app, upstream = api
    first, second = sorted([uuid4(), uuid4()], key=str)
    member(upstream, second, first)
    upstream.listing_organization_id = first
    for answer in (
        await client.get('/v1/seller/auctions', headers=headers(SELLER)),
        await client.post('/v1/auctions', json=rules(), headers=headers(SELLER)),
    ):
        assert answer.status_code == 409, answer.text
        error = answer.json()['error']
        assert error['code'] == 'seller_scope_required'
        assert error['details'] == {'organizations': [str(first), str(second)]}
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval('SELECT count(*) FROM auction_lots') == 0
    chosen = await client.get(f'/v1/seller/auctions?organization_id={first}', headers=headers(SELLER))
    assert chosen.status_code == 200, chosen.text
