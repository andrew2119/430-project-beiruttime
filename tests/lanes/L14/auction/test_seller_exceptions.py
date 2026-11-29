"""Real Auction DB with the versioned peers: a seller cancels or ends early only with no bids."""
import asyncio
import importlib
import json
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4
import pytest
from test_kernel import api as api, open_lot, headers, SELLER, BUYER, OTHER, LISTING

FOLLOW_UP = uuid4()
EXCEPTIONS = '/v1/auctions/{auction_id}/exceptions'
REASON = 'The watch is no longer for sale.'


@pytest.fixture(autouse=True)
def follow_up(monkeypatch):
    monkeypatch.setenv('BT_AUCTION_FOLLOW_UP_OPERATOR_ID', str(FOLLOW_UP))


def sibling(app, path, name):
    endpoint = next(route.endpoint for route in app.routes if getattr(route, 'path', '') == path)
    return importlib.import_module(endpoint.__module__.rsplit('.', 1)[0] + '.' + name)


async def lot(app, auction):
    async with app.state.pool.acquire() as tx:
        return await tx.fetchrow('SELECT * FROM auction_lots WHERE id=$1', auction)


async def ask(api, auction, action, *, actor=SELLER, key=None, revision=None, reason=REASON):
    app, client, peers = api
    current = (await lot(app, auction))['revision'] if revision is None else revision
    return await client.post(f'/v1/auctions/{auction}/exceptions', json={'action': action, 'reason': reason},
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


async def scheduled_lot(api):
    app, client, peers = api
    now = datetime.now(timezone.utc)
    response = await client.post('/v1/auctions', headers=headers(), json={'listing_id': str(LISTING), 'currency': 'USD',
        'opening_minor': 400000, 'reserve_minor': 450000, 'increment_bands': [{'from_minor': 0, 'step_minor': 10000}],
        'starts_at': (now + timedelta(minutes=10)).isoformat(), 'ends_at': (now + timedelta(minutes=20)).isoformat()})
    assert response.status_code == 200, response.text
    return UUID(response.json()['auction_id'])


async def bid(api, auction):
    app, client, peers = api
    body = {'amount_minor': 400000, 'expected_revision': 1, 'fee_quote_id': peers.quote(auction, BUYER, 400000, 1)}
    response = await client.post(f'/v1/auctions/{auction}/bids', json=body, headers=headers(BUYER))
    assert response.status_code == 200 and response.json()['status'] == 'succeeded', response.text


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
    assert cancel.status_code == 200 and cancel.json()['status'] == 'denied' and cancel.json()['code'] == 'cancellation_denied'
    assert end.status_code == 200 and end.json()['status'] == 'denied' and end.json()['code'] == 'bids_present'
    after = await lot(app, auction)
    assert (after['mode'], after['ends_at'], after['end_version'], after['revision']) == (
        before['mode'], before['ends_at'], before['end_version'], before['revision'])
    async with app.state.pool.acquire() as tx:
        assert await tx.fetchval('SELECT count(*) FROM auction_bids WHERE auction_id=$1', auction) == 1
    assert not [key for key in peers.intents if key.startswith('auction-release:')]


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
    assert len([key for key in peers.intents if key.startswith('auction-release:')]) == 1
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
    late = await client.post(f'/v1/auctions/{auction}/bids', headers=headers(BUYER), json={
        'amount_minor': 400000, 'expected_revision': (await lot(app, auction))['revision'],
        'fee_quote_id': peers.quote(auction, BUYER, 400000, (await lot(app, auction))['revision'])})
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
    assert not [key for key in peers.intents if key.startswith('auction-release:')]


@pytest.mark.asyncio
async def test_cancel_without_a_follow_up_owner_writes_nothing(api, monkeypatch):
    app, client, peers = api
    auction = await open_lot(api)
    monkeypatch.delenv('BT_AUCTION_FOLLOW_UP_OPERATOR_ID')
    response = await ask(api, auction, 'cancel')
    assert response.status_code == 503 and response.json()['error']['code'] == 'follow_up_unavailable'
    assert await written(app, auction) == (0, 0)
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
    service = sibling(app, '/internal/v2/auctions/{auction_id}/close', 'service')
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
