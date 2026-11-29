"""Real Auction database with versioned peer fixtures: a seller cancels or ends early only with no bids."""
import asyncio
import importlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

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

MODULES = Path(__file__).resolve().parents[3]
SELLER, BUYER, OTHER, LISTING, WATCH, FOLLOW_UP = (uuid4() for _ in range(6))
EXCEPTIONS = '/v1/auctions/{auction_id}/exceptions'
CLOSE = '/internal/v2/auctions/{auction_id}/close'
REASON = 'The watch is no longer for sale.'


class Peers:
    """Identity, Catalog, Orders and Pricing as versioned fixtures; Orders keeps one watch fence."""

    def __init__(self):
        self.auction = None
        self.committed = False
        self.quotes = {}
        self.intents = {}
        self.watch_revision = 1
        self.watch_status = 'available'

    def handle(self, request):
        path, host = request.url.path, request.url.host
        if host == 'identity':
            who = request.headers['authorization'].removeprefix('Bearer ')
            if who not in (str(SELLER), str(BUYER), str(OTHER)):
                return httpx.Response(401)
            return httpx.Response(200, json={'actor': {'subject_id': who, 'session_id': 'test'},
                'roles': ['buyer', 'private_seller'], 'permissions': ['identity.listings.publish']})
        if host == 'catalog':
            return httpx.Response(200, json={'id': str(LISTING), 'revision': 1, 'physical_watch_id': str(WATCH),
                'seller_id': str(SELLER), 'organization_id': None, 'registration': {'watch_id': str(WATCH),
                'listing_id': str(LISTING), 'sale_mode': 'auction', 'revision': self.watch_revision},
                'facts': {'sale_mode': 'auction', 'currency': 'USD'}, 'is_demo': False, 'status': 'published'})
        if host == 'orders':
            return self.orders(request, path)
        if host == 'pricing':
            return httpx.Response(200, json=self.quotes[path.rsplit('/', 1)[-1]])
        return httpx.Response(404)

    def orders(self, request, path):
        if '/operations/' in path:
            operation = path.rsplit('/', 1)[-1]
            return httpx.Response(200, json=self.intents[operation]) if operation in self.intents else httpx.Response(404)
        if request.method == 'GET':
            result = {'watch_id': str(WATCH), 'listing_id': str(LISTING), 'listing_revision': 1,
                'source_id': self.auction, 'status': self.watch_status, 'sale_mode': 'auction',
                'auction_committed': self.committed, 'revision': self.watch_revision}
            if path.startswith('/internal/v1/'):
                result = {key: result[key] for key in ('watch_id', 'listing_id', 'revision', 'status', 'sale_mode')}
                result['source_matches'] = self.auction is not None and request.url.params.get('source_id') == self.auction
            return httpx.Response(200, json=result)
        body = json.loads(request.content)
        legacy = path.startswith('/internal/v1/')
        assert legacy or path == '/internal/v2/commitments'
        key = request.headers['idempotency-key']
        if key in self.intents:
            return httpx.Response(200, json=self.intents[key])
        if body['expected_revision'] != self.watch_revision:
            self.intents[key] = {'id': str(uuid4()), 'status': 'denied'}
            return httpx.Response(200, json=self.intents[key])
        kind = 'auction_open' if legacy else body['kind']
        if kind == 'auction_open':
            self.auction = body['source_id']
            self.watch_status = 'fenced'
            self.committed = legacy
        elif kind == 'auction_release':
            # Orders frees only an uncommitted fence held by this same auction.
            if self.auction != body['source_id'] or self.committed:
                self.intents[key] = {'id': str(uuid4()), 'status': 'denied'}
                return httpx.Response(200, json=self.intents[key])
            self.auction = None
            self.watch_status = 'available'
        else:
            assert kind == 'first_bid'
            self.committed = True
        self.watch_revision += 1
        self.intents[key] = {'id': str(uuid4()), 'status': 'succeeded'}
        return httpx.Response(200, json=self.intents[key])

    def quote(self, auction, actor, amount, revision):
        quote_id = str(uuid4())
        now = datetime.now(timezone.utc)
        fee = (amount * 300 + 5000) // 10000
        self.quotes[quote_id] = {'id': quote_id, 'owner_id': str(actor), 'subject_id': str(auction),
            'subject_revision': revision, 'revision': 1, 'purpose': 'bid', 'currency': 'USD', 'price_minor': amount,
            'buyer_fee_minor': fee, 'shipping_minor': 0, 'tax_minor': 0, 'payable_minor': amount + fee,
            'schedule_id': 'usd-v2', 'source': 'sample', 'source_verified': False, 'sample': True,
            'minor_unit_exponent': 2, 'rounding': 'half_up',
            'created_at': (now - timedelta(seconds=2)).isoformat(), 'reviewed_at': (now - timedelta(seconds=1)).isoformat(),
            'expires_at': (now + timedelta(minutes=15)).isoformat()}
        return quote_id


@pytest.fixture(autouse=True)
def follow_up(monkeypatch):
    monkeypatch.setenv('BT_AUCTION_FOLLOW_UP_OPERATOR_ID', str(FOLLOW_UP))


@pytest_asyncio.fixture
async def api(database_url):
    signing = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    key = signing.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
    public = signing.public_key().public_bytes(serialization.Encoding.PEM,
                                               serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    peers = Peers()
    deps = Dependencies({name: DependencyClient(name, 'http://' + name, transport=httpx.MockTransport(peers.handle))
                         for name in ('identity', 'catalog', 'orders', 'pricing')}, service_key=key)
    app = create_app(Settings(database_url=database_url, service_name='auction', service_auth_public_key=public,
                              modules_path=MODULES), deps)
    async with app.router.lifespan_context(app):
        # Frozen auction-policy/v1 fixture for the one accepted bid; the runtime owns invocation and commit.
        def policy(state):
            end = datetime.fromisoformat(state['ends_at'])
            now = datetime.fromisoformat(state['server_time'])
            changed = state['extension_policy'] == 'last-two-minutes.v1' and 0 < (end - now).total_seconds() <= 120
            return {'ends_at': (end + timedelta(seconds=120) if changed else end).isoformat(),
                    'end_version': state['end_version'] + int(changed), 'extended': changed}
        app.state.hooks['auction.policy.accepted-bid.v1'] = policy
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield app, client, peers


def headers(actor=SELLER, key=None):
    return {'Authorization': 'Bearer ' + str(actor), 'Idempotency-Key': key or str(uuid4())}


def sibling(app, path, name):
    endpoint = next(route.endpoint for route in app.routes if getattr(route, 'path', '') == path)
    return importlib.import_module(endpoint.__module__.rsplit('.', 1)[0] + '.' + name)


async def create(api, starts_in, ends_in):
    app, client, peers = api
    now = datetime.now(timezone.utc)
    response = await client.post('/v1/auctions', headers=headers(), json={'listing_id': str(LISTING), 'currency': 'USD',
        'opening_minor': 400000, 'reserve_minor': 450000, 'increment_bands': [{'from_minor': 0, 'step_minor': 10000}],
        'starts_at': (now + starts_in).isoformat(), 'ends_at': (now + ends_in).isoformat()})
    assert response.status_code == 200, response.text
    return UUID(response.json()['auction_id'])


async def open_lot(api):
    return await create(api, timedelta(minutes=-1), timedelta(minutes=10))


async def scheduled_lot(api):
    return await create(api, timedelta(minutes=10), timedelta(minutes=20))


async def lot(app, auction):
    async with app.state.pool.acquire() as tx:
        return await tx.fetchrow('SELECT * FROM auction_lots WHERE id=$1', auction)


async def ask(api, auction, action, *, actor=SELLER, key=None, revision=None, reason=REASON):
    app, client, peers = api
    current = (await lot(app, auction))['revision'] if revision is None else revision
    return await client.post(EXCEPTIONS.format(auction_id=auction), json={'action': action, 'reason': reason},
                             headers={**headers(actor, key), 'If-Match': f'"{current}"'})


async def written(app, auction):
    async with app.state.pool.acquire() as tx:
        return (await tx.fetchval('SELECT count(*) FROM auction_operations WHERE auction_id=$1', auction),
                await tx.fetchval('SELECT count(*) FROM l14_kernel_operations WHERE auction_id=$1', auction))


async def released(app, auction):
    """Run the release step until the cancel is final; the background worker may finish it first."""
    release = sibling(app, EXCEPTIONS, 'release')
    for _ in range(50):
        await release.tick(app)
        if (await lot(app, auction))['mode'] == 'cancelled':
            return
        await asyncio.sleep(0.1)
    raise AssertionError('the cancel did not complete')


async def bid(api, auction):
    app, client, peers = api
    body = {'amount_minor': 400000, 'expected_revision': 1, 'fee_quote_id': peers.quote(auction, BUYER, 400000, 1)}
    response = await client.post(f'/v1/auctions/{auction}/bids', json=body, headers=headers(BUYER))
    assert response.status_code == 200 and response.json()['status'] == 'succeeded', response.text


def release_calls(peers):
    return [key for key in peers.intents if key.startswith('auction-release:')]


@pytest.mark.asyncio
async def test_only_the_seller_may_ask_and_a_reason_and_current_revision_are_required(api):
    app, client, peers = api
    auction = await open_lot(api)
    assert (await ask(api, auction, 'cancel', actor=OTHER)).status_code == 403
    assert (await ask(api, auction, 'seller_end', actor=BUYER)).status_code == 403
    for reason in ('too short', '   short   ', 'x' * 2001):
        response = await ask(api, auction, 'cancel', reason=reason)
        assert response.status_code == 422 and response.json()['error']['code'] == 'reason_required'
    for revision in ('', '0', 'one', '1' * 16):
        response = await ask(api, auction, 'cancel', revision=revision)
        assert response.status_code == 422 and response.json()['error']['code'] == 'revision_required'
    stale = await ask(api, auction, 'cancel', revision=(await lot(app, auction))['revision'] + 1)
    assert stale.status_code == 200 and stale.json()['status'] == 'denied' and stale.json()['code'] == 'stale_revision'
    assert (await lot(app, auction))['mode'] == 'bidding'
    assert len(peers.intents) == 1  # the open only; Orders was never asked to release


@pytest.mark.asyncio
async def test_no_bid_placed_by_anyone_is_changed_once_a_bid_is_accepted(api):
    app, client, peers = api
    auction = await open_lot(api)
    await bid(api, auction)
    before = await lot(app, auction)
    cancel = await ask(api, auction, 'cancel')
    end = await ask(api, auction, 'seller_end')
    assert cancel.status_code == 200 and cancel.json()['status'] == 'denied'
    assert cancel.json()['code'] == 'cancellation_denied'
    assert end.status_code == 200 and end.json()['status'] == 'denied' and end.json()['code'] == 'bids_present'
    after = await lot(app, auction)
    assert (after['mode'], after['ends_at'], after['end_version'], after['revision']) == (
        before['mode'], before['ends_at'], before['end_version'], before['revision'])
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval('SELECT count(*) FROM auction_bids WHERE auction_id=$1', auction) == 1
    assert not release_calls(peers)


@pytest.mark.asyncio
async def test_cancel_completes_only_after_orders_frees_the_watch(api):
    app, client, peers = api
    auction = await open_lot(api)
    key = 'seller-cancel'
    revision = (await lot(app, auction))['revision']
    first = await ask(api, auction, 'cancel', key=key, revision=revision)
    assert first.status_code == 200, first.text
    pending = first.json()
    assert pending['status'] == 'pending' and pending['code'] == 'cancellation_pending'
    assert pending['reason'] == REASON
    await released(app, auction)
    assert peers.auction is None and peers.watch_status == 'available'
    assert len(release_calls(peers)) == 1
    final = (await client.get(f'/v1/auction-operations/by-key/{key}', headers=headers(SELLER, key))).json()
    assert final['status'] == 'succeeded' and final['code'] == 'cancelled'
    assert final['operation_id'] == pending['operation_id'] and final['auction']['mode'] == 'cancelled'
    replay = await ask(api, auction, 'cancel', key=key, revision=revision)
    assert replay.status_code == 200 and replay.json() == final
    async with app.state.pool.acquire() as tx:
        receipts = [json.loads(row['receipt']) if isinstance(row['receipt'], str) else row['receipt'] for row in await tx.fetch(
            'SELECT receipt FROM l14_kernel_operations WHERE auction_id=$1 ORDER BY created_at', auction)]
    assert [receipt['code'] for receipt in receipts] == ['cancellation_pending', 'cancelled']
    assert receipts[0]['next_actor'] == str(FOLLOW_UP)
    current = (await lot(app, auction))['revision']
    late = await client.post(f'/v1/auctions/{auction}/bids', headers=headers(BUYER), json={
        'amount_minor': 400000, 'expected_revision': current,
        'fee_quote_id': peers.quote(auction, BUYER, 400000, current)})
    assert late.status_code == 409


@pytest.mark.asyncio
async def test_same_key_replays_and_a_different_request_conflicts(api):
    app, client, peers = api
    auction = await open_lot(api)
    revision = (await lot(app, auction))['revision']
    first = await ask(api, auction, 'cancel', key='one-cancel', revision=revision)
    again = await ask(api, auction, 'cancel', key='one-cancel', revision=revision)
    assert again.status_code == 200 and again.json()['operation_id'] == first.json()['operation_id']
    other = await ask(api, auction, 'seller_end', key='one-cancel', revision=revision)
    assert other.status_code == 409 and other.json()['error']['code'] == 'idempotency_conflict'
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval("SELECT count(*) FROM l14_kernel_operations WHERE auction_id=$1"
                                 " AND receipt->>'code'='cancellation_pending'", auction) == 1


@pytest.mark.asyncio
async def test_cancel_never_releases_a_watch_whose_fence_holds_a_committed_bid(api):
    app, client, peers = api
    auction = await open_lot(api)
    peers.committed = True  # Orders holds a committed bid the auction never recorded
    assert (await ask(api, auction, 'cancel')).json()['code'] == 'cancellation_pending'
    release = sibling(app, EXCEPTIONS, 'release')
    assert await release.tick(app) == 0
    assert (await lot(app, auction))['mode'] == 'cancellation_pending'
    assert peers.auction == str(auction) and peers.watch_status == 'fenced'
    assert not release_calls(peers)


@pytest.mark.asyncio
async def test_cancel_without_a_follow_up_owner_writes_nothing(api, monkeypatch):
    app, client, peers = api
    auction = await open_lot(api)
    monkeypatch.delenv('BT_AUCTION_FOLLOW_UP_OPERATOR_ID')
    before = await written(app, auction)  # the opening's own record only
    response = await ask(api, auction, 'cancel')
    assert response.status_code == 503 and response.json()['error']['code'] == 'follow_up_unavailable'
    assert await written(app, auction) == before == (1, 0)
    assert (await lot(app, auction))['mode'] == 'bidding'


@pytest.mark.asyncio
async def test_seller_end_moves_the_end_to_now_and_the_close_records_no_sale(api):
    app, client, peers = api
    auction = await open_lot(api)
    before = await lot(app, auction)
    response = await ask(api, auction, 'seller_end')
    assert response.status_code == 200, response.text
    result = response.json()
    assert result['status'] == 'succeeded' and result['code'] == 'seller_ended'
    after = await lot(app, auction)
    assert after['end_version'] == before['end_version'] + 1 and after['scheduled_ends_at'] == after['ends_at']
    assert after['scheduled_ends_at'] < before['scheduled_ends_at']
    assert result['auction']['end_version'] == after['end_version']
    async with app.state.pool.acquire() as tx:
        rows = await tx.fetch("SELECT envelope FROM outbox WHERE envelope->>'type'='auction.timing-updated.v2'"
                              " AND envelope->>'subject'=$1", str(auction))
    timing = [json.loads(row['envelope']) if isinstance(row['envelope'], str) else row['envelope'] for row in rows]
    moved = [event['data'] for event in timing if event['data']['end_version'] == after['end_version']]
    assert len(moved) == 1 and moved[0]['mode'] == 'bidding'
    assert datetime.fromisoformat(moved[0]['ends_at']) == after['ends_at']
    assert REASON not in json.dumps(timing)  # the seller's reason never enters an event
    service = sibling(app, CLOSE, 'service')
    await service.close(app, auction, after['end_version'], 'test-close')
    closed = await lot(app, auction)
    assert closed['mode'] == 'closed_no_sale'
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval('SELECT reason FROM l13_auction_closes WHERE auction_id=$1', auction) == 'no_bids'
    again = await ask(api, auction, 'seller_end')
    assert again.json()['status'] == 'denied' and again.json()['code'] == 'auction_final'


@pytest.mark.asyncio
async def test_before_the_start_the_seller_cancels_and_cannot_end_early(api):
    app, client, peers = api
    auction = await scheduled_lot(api)
    end = await ask(api, auction, 'seller_end')
    assert end.status_code == 200 and end.json()['status'] == 'denied' and end.json()['code'] == 'seller_end_denied'
    cancel = await ask(api, auction, 'cancel')
    assert cancel.json()['code'] == 'cancellation_pending'
    await released(app, auction)
