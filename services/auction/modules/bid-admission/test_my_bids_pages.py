"""Real Auction database: paging a buyer's bids shows every auction once, even when end times match."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from service_app.dependencies import Dependencies
from service_app.main import create_app

pytest_plugins = ["bt_runtime.testing"]

MODULES = Path(__file__).resolve().parents[1]
BUYER, STRANGER = uuid4(), uuid4()


def identity(request):
    who = request.headers['authorization'].removeprefix('Bearer ')
    return httpx.Response(200, json={'actor': {'subject_id': who, 'session_id': 'test'},
                                     'roles': ['buyer'], 'permissions': []})


@pytest.fixture(autouse=True)
def follow_up(monkeypatch):
    monkeypatch.setenv('BT_AUCTION_FOLLOW_UP_OPERATOR_ID', str(uuid4()))


@pytest_asyncio.fixture
async def api(database_url):
    signing = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    key = signing.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
    public = signing.public_key().public_bytes(serialization.Encoding.PEM,
                                               serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    deps = Dependencies({name: DependencyClient(name, 'http://' + name, transport=httpx.MockTransport(identity))
                         for name in ('identity', 'catalog', 'orders', 'pricing')}, service_key=key)
    app = create_app(Settings(database_url=database_url, service_name='auction', service_auth_public_key=public,
                              modules_path=MODULES), deps)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield app, client


async def auction_with_bid(tx, ends_at, bidder):
    auction = uuid4()
    await tx.execute('''INSERT INTO auction_lots(id,listing_id,watch_id,seller_id,currency,opening_minor,
        current_minor,increment_bands,starts_at,ends_at,high_value_minor,accepted_sequence,leader_id,commitment_id)
        VALUES($1,$2,$3,$4,'USD',100000,100000,$5::jsonb,$6,$7,1000000,1,$8,'sample')''',
        auction, uuid4(), uuid4(), uuid4(), json.dumps([{'from_minor': 0, 'step_minor': 10000}]),
        ends_at - timedelta(days=2), ends_at, bidder)
    await tx.execute('''INSERT INTO auction_operations(id,subject_id,operation_key,request_hash,auction_id,outcome)
        VALUES($1,$2,$3,'sample',$4,$5::jsonb)''', uuid4(), bidder, str(auction), auction,
        json.dumps({'status': 'succeeded', 'code': 'bid_accepted'}))
    return auction


@pytest.mark.asyncio
async def test_my_bids_pages_keep_auctions_that_end_together(api):
    app, client = api
    together = datetime.now(timezone.utc) + timedelta(days=1)
    async with app.state.pool.acquire() as tx:
        later = await auction_with_bid(tx, together + timedelta(hours=1), BUYER)
        tied = [await auction_with_bid(tx, together, BUYER) for _ in range(3)]
        sooner = await auction_with_bid(tx, together - timedelta(hours=1), BUYER)
        foreign = await auction_with_bid(tx, together, STRANGER)
    headers = {'authorization': f'Bearer {BUYER}'}
    seen, cursor = [], None
    for _ in range(6):
        page = await client.get('/v1/my-bids', headers=headers,
                                params={'limit': 1, **({'cursor': cursor} if cursor else {})})
        assert page.status_code == 200, page.text
        seen += [item['auction_id'] for item in page.json()['items']]
        cursor = page.json()['next_cursor']
        if not cursor:
            break
    assert seen == [str(later), *sorted(map(str, tied)), str(sooner)]
    other = await client.get('/v1/my-bids', headers=headers, params={'cursor': str(foreign)})
    assert other.status_code == 200 and other.json()['items'] == []
