"""A buyer saves one review of a released purchase on Trust's database, and anyone reads it."""
import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_bulkheads import DependencyClient
from bt_contracts_core.models import Actor
from bt_runtime.app.db import migrate
from bt_runtime.app.settings import Settings
from bt_runtime.principal import CurrentPrincipal
from service_app import main as trust

pytest_plugins = ['bt_runtime.testing']
MODULE = Path(__file__).resolve().parents[1]
BUYER, STRANGER, COLLEAGUE, SELLER, BUSINESS, WATCH = (str(uuid4()) for _ in range(6))
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PRIVATE = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption()).decode()


def principal(subject, organizations=()):
    return CurrentPrincipal(actor=Actor(subject_id=subject, organization_id=None, session_id='sample-session'),
                            roles=['buyer'], permissions=[], organizations=list(organizations),
                            organization_grants=[])


PRINCIPALS = {'buyer': principal(BUYER), 'stranger': principal(STRANGER),
              'colleague': principal(COLLEAGUE, [BUSINESS]), 'buying-colleague': principal(BUYER, [BUSINESS])}


def sale(business=BUSINESS, **values):
    """A purchase as Orders states a released one."""
    return {'purchase_id': str(uuid4()), 'watch_id': WATCH, 'listing_id': str(uuid4()),
            'organization_id': business, 'buyer_id': BUYER, 'seller_id': SELLER, 'state': 'released',
            'released_at': (datetime.now(timezone.utc) - timedelta(days=1)).isoformat(),
            'source_revision': 4, 'quote_revision': 2, 'policy_revision': 1, 'simulated': True} | values


def command(purchase, actor=BUYER, **values):
    return {'operation_id': str(uuid4()), 'kind': 'create', 'subject_id': purchase['purchase_id'],
            'watch_id': purchase['watch_id'], 'actor_id': actor, 'organization_id': purchase['organization_id'],
            'expected_revision': 0, 'source_revision': purchase['source_revision'],
            'quote_revision': purchase['quote_revision'], 'policy_revision': purchase['policy_revision'],
            'rating': 4, 'text': 'Arrived as described. وصلت كما وُصفت.'} | values


class Quiet:
    """The service's background loops are not part of these requests."""

    def __init__(self, app, workers):
        pass

    def start(self):
        pass

    async def close(self):
        pass


class Peers:
    """Identity's current principal and Orders' released purchases, as Trust reaches them over HTTP."""

    def __init__(self):
        self.purchases, self.orders_down = {}, False

    def add(self, purchase):
        self.purchases[purchase['purchase_id']] = purchase
        return purchase

    def identity(self, request):
        token = request.headers['authorization'].removeprefix('Bearer ')
        return httpx.Response(200, json=PRINCIPALS[token].model_dump(mode='json'))

    def orders(self, request):
        if self.orders_down:
            raise httpx.ConnectError('orders cannot be reached', request=request)
        claims = jwt.decode(request.headers['authorization'].removeprefix('Bearer '), KEY.public_key(),
                            algorithms=['RS256'], audience='orders', issuer='beirut-time-identity')
        assert claims['sub'] == 'trust' and claims['type'] == 'service'
        prefix, purchase, suffix = request.url.path.rsplit('/', 2)
        assert (prefix, suffix) == ('/internal/v1/orders', 'released-purchase')
        found = self.purchases.get(purchase)
        return httpx.Response(200, json=found) if found else httpx.Response(404, json={'error': {'code': 'purchase_unknown'}})


@pytest_asyncio.fixture
async def service(database_url, database_owner_url, monkeypatch):
    await migrate(database_owner_url, MODULE.parent)
    # Trust builds its app from its own copy of the shared factory's names, so the quiet loops go there.
    monkeypatch.setitem(trust._create_app.__globals__, 'LoopSupervisor', Quiet)
    monkeypatch.setenv('BT_TRUST_SERVICE_PRIVATE_KEY', PRIVATE)
    app = trust.create_app(Settings(database_url=database_url, service_name='trust', modules_path=MODULE,
                                    service_auth_public_key=''))
    peers = Peers()
    async with app.router.lifespan_context(app):
        app.state.transaction_review_clients = {
            name: DependencyClient(name, f'http://{name}.test', transport=httpx.MockTransport(handler))
            for name, handler in (('identity', peers.identity), ('orders', peers.orders))}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield client, peers, app.state.pool
        for upstream in app.state.transaction_review_clients.values():
            await upstream.aclose()


async def save(client, body, token='buyer'):
    response = await client.post(f"/v1/transaction-reviews/purchases/{body['subject_id']}", json=body,
                                 headers={'Authorization': 'Bearer ' + token, 'Idempotency-Key': str(body['operation_id'])})
    assert response.status_code == 200, response.text
    assert response.headers['cache-control'] == 'no-store'
    return response.json()


async def listed(client, seller, **params):
    response = await client.get(f'/v1/transaction-reviews/sellers/{seller}', params=params)
    assert response.status_code == 200, response.text
    return response.json()


async def stored(pool):
    return [await pool.fetchval(f'SELECT count(*) FROM l18_transaction_review{table}')
            for table in ('s', '_receipts', '_outbox')]


@pytest.mark.asyncio
async def test_a_buyer_saves_a_review_of_a_released_business_sale_and_both_seller_names_show_it(service):
    client, peers, pool = service
    purchase = peers.add(sale())
    body = command(purchase)
    result = await save(client, body)
    assert (result['state'], result['revision']) == ('confirmed', 1)
    assert result['operation_id'] == body['operation_id'] and result['organization_id'] == BUSINESS
    for seller in (BUSINESS, SELLER):
        page = await listed(client, seller)
        assert (page['total'], page['average'], page['distribution']) == (1, 4, [0, 0, 0, 1, 0])
        assert page['next_page'] is None
        assert set(page['items'][0]) == {'review_ref', 'rating', 'text', 'reply'}
        assert page['items'][0]['text'] == body['text']
        # Nothing public names the purchase or the people.
        assert purchase['purchase_id'] not in str(page) and BUYER not in str(page)
    assert await stored(pool) == [1, 1, 1]
    own = {'purchase_id': purchase['purchase_id'], 'rating': body['rating'], 'text': body['text']}
    asked = [('purchase', purchase['purchase_id']), ('purchase', str(uuid4()))]
    for token, expected in (('buyer', [own]), ('stranger', []), ('colleague', [])):
        answer = await client.get('/v1/transaction-reviews/mine', params=asked,
                                  headers={'Authorization': 'Bearer ' + token})
        assert (answer.status_code, answer.json()) == (200, {'items': expected}), token
        assert answer.headers['cache-control'] == 'no-store'
    outbox = await pool.fetchval('SELECT payload FROM l18_transaction_review_outbox')
    assert BUYER not in outbox and body['text'] not in outbox


@pytest.mark.asyncio
async def test_a_personal_sale_with_no_business_is_saved(service):
    client, peers, _ = service
    purchase = peers.add(sale(business=None))
    result = await save(client, command(purchase))
    assert result['state'] == 'confirmed' and result['organization_id'] is None
    assert (await listed(client, SELLER))['total'] == 1


@pytest.mark.asyncio
async def test_a_release_stamped_ahead_of_this_clock_is_still_released(service):
    client, peers, _ = service
    ahead = (datetime.now(timezone.utc) + timedelta(minutes=2)).isoformat()
    result = await save(client, command(peers.add(sale(released_at=ahead))))
    assert result['state'] == 'confirmed'


@pytest.mark.asyncio
async def test_the_same_operation_repeats_its_answer_and_a_changed_one_is_refused(service):
    client, peers, pool = service
    body = command(peers.add(sale()))
    first, second = await asyncio.gather(save(client, body), save(client, body))
    assert first == second and first['state'] == 'confirmed'
    # A buyer who has since joined the selling business still gets the first answer to the same operation.
    assert await save(client, body, 'buying-colleague') == first
    for change in ({'rating': 1}, {'watch_id': 'another-watch'}):
        changed = await save(client, body | change)
        assert (changed['state'], changed['code']) == ('denied', 'operation_conflict')
    mistyped = await save(client, body | {'operation_id': 7, 'expected_revision': '0'})
    assert (mistyped['operation_id'], mistyped['expected_revision']) == (None, None)
    assert await stored(pool) == [1, 1, 1]


@pytest.mark.asyncio
async def test_one_purchase_takes_one_review(service):
    client, peers, pool = service
    purchase = peers.add(sale())
    results = await asyncio.gather(save(client, command(purchase)), save(client, command(purchase)))
    assert sorted(result['state'] for result in results) == ['confirmed', 'stale']
    again = await save(client, command(purchase, expected_revision=1))
    assert (again['state'], again['code']) == ('denied', 'review_denied')
    assert await stored(pool) == [1, 1, 1]


@pytest.mark.asyncio
async def test_only_the_buyer_of_a_released_purchase_may_save(service):
    client, peers, pool = service
    purchase = peers.add(sale())
    pending = peers.add(sale(state='pending', released_at=None))
    refusals = [
        # Another account learns nothing: not that the sale exists, matches or is still waiting.
        (await save(client, command(purchase, actor=STRANGER), 'stranger'), 'scope_denied'),
        (await save(client, command(pending, actor=STRANGER), 'stranger'), 'scope_denied'),
        (await save(client, command(purchase, actor=STRANGER, source_revision=3), 'stranger'), 'scope_denied'),
        # A command that names another account than the signed-in one.
        (await save(client, command(purchase), 'stranger'), 'scope_denied'),
        # Someone of the selling business, even as the buyer.
        (await save(client, command(purchase), 'buying-colleague'), 'review_denied'),
        (await save(client, command(purchase, actor=COLLEAGUE), 'colleague'), 'scope_denied'),
        (await save(client, command(pending)), 'purchase_not_released'),
        (await save(client, command(purchase, organization_id=None)), 'scope_denied'),
        (await save(client, command(sale())), 'scope_denied'),
        (await save(client, command(purchase, rating=6)), 'invalid_rating'),
        (await save(client, command(purchase, text='  ')), 'invalid_text'),
        (await save(client, command(purchase) | {'visible': False}), 'invalid_command'),
    ]
    for result, code in refusals:
        assert (result['state'], result['code'], result['revision']) == ('denied', code, None)
    stale = await save(client, command(purchase, source_revision=3))
    assert (stale['state'], stale['code']) == ('stale', 'stale_revision')
    assert await stored(pool) == [0, 0, 0]


@pytest.mark.asyncio
async def test_nothing_is_saved_while_orders_cannot_be_read(service):
    client, peers, pool = service
    purchase = peers.add(sale())
    body = command(purchase)
    peers.orders_down = True
    result = await save(client, body)
    assert (result['state'], result['code']) == ('unavailable', 'unavailable')
    assert await stored(pool) == [0, 0, 0]
    peers.orders_down = False
    assert (await save(client, body))['state'] == 'confirmed'


@pytest.mark.asyncio
async def test_the_public_list_pages_newest_first(service):
    client, peers, _ = service
    for number in range(21):
        body = command(peers.add(sale()), rating=1 + number % 5, text=f'Review number {number}')
        assert (await save(client, body))['state'] == 'confirmed'
    first = await listed(client, BUSINESS)
    assert (first['total'], len(first['items']), first['next_page']) == (21, 20, 2)
    assert first['items'][0]['text'] == 'Review number 20' and sum(first['distribution']) == 21
    second = await listed(client, BUSINESS, page=2)
    assert [item['text'] for item in second['items']] == ['Review number 0'] and second['next_page'] is None
    nobody = await listed(client, str(uuid4()))
    assert (nobody['total'], nobody['average'], nobody['items']) == (0, None, [])


@pytest.mark.asyncio
async def test_sign_in_is_needed_and_only_saving_and_reading_are_offered(service):
    client, peers, _ = service
    body = command(peers.add(sale()))
    address = f"/v1/transaction-reviews/purchases/{body['subject_id']}"
    assert (await client.post(address, json=body)).status_code == 401
    assert (await client.get('/v1/transaction-reviews/mine', params={'purchase': 'x'})).status_code == 401
    headers = {'Authorization': 'Bearer buyer'}
    assert (await client.post(address, json=body | {'kind': 'reply'}, headers=headers)).status_code == 422
    assert (await client.post(address, json=body | {'subject_id': 'another'}, headers=headers)).status_code == 422
    assert (await client.post(f'{address}/lookup', json=body, headers=headers)).status_code == 404
    assert (await client.get('/v1/transaction-reviews/sellers/x', params={'page': 0})).status_code == 422


@pytest.mark.asyncio
async def test_the_migration_can_run_again_over_saved_reviews(service, database_owner_url):
    client, peers, pool = service
    assert (await save(client, command(peers.add(sale()))))['state'] == 'confirmed'
    owner = await asyncpg.connect(database_owner_url)
    try:
        await owner.execute((MODULE / 'migrations/L18_0001_transaction_reviews.sql').read_text())
    finally:
        await owner.close()
    assert await stored(pool) == [1, 1, 1]
