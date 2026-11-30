"""Each offer change sends one inbox notice to the one party it concerns, on a real database."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import asyncpg
import pytest
from fastapi import FastAPI
from bt_contracts.pricing.offers.models import AcceptCounter, AnswerOffer, CounterOffer, MakeOffer, PrivateMinimum
from bt_runtime.principal import CurrentPrincipal
from modules.offers import routes

MODULES = Path(__file__).resolve().parents[2]
# Buyer fee 3% and seller commission 5% of each price used below.
TERMS = {500000: (15000, 25000), 550000: (16500, 27500)}
DESTINATION = 'offer-notices-v1'


def person(subject, *, seller=False):
    return CurrentPrincipal(actor={'subject_id': subject, 'session_id': 'test'},
                            roles=['private_seller' if seller else 'buyer'],
                            permissions=['identity.listings.publish'] if seller else [])


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_offer_made_and_answered_each_send_one_notice_to_the_right_person(database_owner_url, database_url,
                                                                                monkeypatch):
    # Regression: making, declining, countering or accepting an offer told nobody through the inbox.
    buyer_id, seller_id = uuid4(), uuid4()
    buyer, seller = person(buyer_id), person(seller_id, seller=True)
    watches, kept = {}, {}
    owner = await asyncpg.connect(database_owner_url)

    async def quote(listing_id, price):
        quote_id, now = uuid4(), datetime.now(timezone.utc)
        fee, commission = TERMS[price]
        snapshot = {'id': str(quote_id), 'owner_id': str(buyer_id), 'subject_id': str(listing_id),
                    'subject_revision': 1, 'currency': 'USD', 'schedule_id': 'usd-v2', 'purpose': 'offer',
                    'price_minor': price, 'buyer_fee_minor': fee, 'seller_commission_minor': commission,
                    'seller_net_minor': price - commission, 'shipping_minor': 0, 'tax_minor': 0,
                    'payable_minor': price + fee, 'sample': True, 'revision': 1, 'minor_unit_exponent': 2,
                    'policy': {'revision': 2, 'buyer_fee_bps': 300, 'seller_commission_bps': 500}}
        await owner.execute('''INSERT INTO l07_quotes (id,owner_id,idempotency_key,request_hash,snapshot,created_at,
            expires_at,reviewed_at) VALUES ($1,$2,$3,'proof',$4::jsonb,$5,$6,$5)''', quote_id, buyer_id,
            'quote-' + str(quote_id), json.dumps(snapshot), now - timedelta(minutes=1), now + timedelta(minutes=14))
        return quote_id

    def watch(listing_id):
        return watches.setdefault(str(listing_id), str(uuid4()))

    async def listing_source(_, listing_id, revision):
        return {'seller_id': str(seller_id), 'organization_id': None, 'facts': {'currency': 'USD'},
                'physical_watch_id': watch(listing_id)}

    async def orders(_, service, method, path, **kwargs):
        assert service == 'orders'
        if method == 'GET' and path.startswith('/internal/v2/watches/'):
            watch_id = path.rsplit('/', 1)[-1]
            listing_id = next(known for known, value in watches.items() if value == watch_id)
            return {'status': 'available', 'watch_id': watch_id, 'listing_id': listing_id, 'listing_revision': 1,
                    'revision': 1}
        if method == 'GET' and path.startswith('/internal/v2/operations/'):
            return None
        if method == 'GET' and path.startswith('/internal/v3/orders/'):
            return kept[path.split('/')[4]]
        assert method == 'POST' and path == '/internal/v2/allocations'
        sent, order_id = kwargs['json'], str(uuid4())
        order = {field: sent[field] for field in ('watch_id', 'listing_id', 'buyer_id', 'quote_id', 'currency', 'total_minor')}
        kept[order_id] = {'order_id': order_id, 'quote_id': sent['quote_id'], 'quote_revision': sent['quote_revision']}
        return {'id': str(uuid4()), 'request_id': 'orders-notice-test', 'status': 'succeeded',
                'resource_id': order_id, 'order': {**order, 'id': order_id}}

    monkeypatch.setattr(routes.peers, 'listing', listing_source)
    monkeypatch.setattr(routes.peers, 'call', orders)

    async def notices(offer_id):
        rows = await owner.fetch('SELECT envelope FROM outbox WHERE destination=$1', DESTINATION)
        found = [json.loads(row['envelope']) if isinstance(row['envelope'], str) else dict(row['envelope']) for row in rows]
        return [event for event in found if event['subject'] == str(offer_id)]

    async def told(offer_id, kind, person_id, revision):
        [event] = await notices(offer_id)
        assert (event['type'], event['source']) == ('pricing.offer-notice.v1', 'pricing')
        data = event['data']
        assert (data['kind'], data['recipient_id'], data['resource_owner_id']) == (kind, str(person_id), str(person_id))
        assert (data['resource_id'], data['resource_revision']) == (str(offer_id), revision)
        assert data['occurrence_id'] == f'offer:{offer_id}:{kind}:{revision}'
        assert data['required'] is True and data['sample'] is True
        await owner.execute('DELETE FROM outbox WHERE destination=$1', DESTINATION)

    try:
        for name in ('quotes', 'quotes/current-state', 'offers'):
            for migration in sorted((MODULES / name / 'migrations').glob('*.sql')):
                await owner.execute(migration.read_text())
        async with asyncpg.create_pool(database_url, min_size=1, max_size=3) as pool:
            app = FastAPI()
            app.state.pool = pool
            request = SimpleNamespace(app=app, state=SimpleNamespace(request_id=str(uuid4())))

            async def send(listing_id, key):
                body = MakeOffer(listing_id=listing_id, listing_revision=1, amount_minor=500000, currency='USD',
                                 schedule_id='usd-v2', fee_quote_id=await quote(listing_id, 500000))
                return (await routes.make(body, request, buyer, key))['offer']

            # Offer made: the seller hears it, the buyer who made it does not.
            made = await send(uuid4(), 'offer-made')
            await told(made['id'], 'offer_received', seller_id, 1)

            # Offer declined by the seller: the buyer hears it.
            declined = await routes.answer(UUID(made['id']), AnswerOffer(expected_revision=1, action='reject'),
                                           request, seller, 'offer-declined')
            await told(made['id'], 'offer_declined', buyer_id, declined['offer']['revision'])

            # Offer under the seller's private minimum: the buyer hears an ordinary decline, the seller nothing.
            guarded = uuid4()
            await routes.save_minimum(guarded, PrivateMinimum(listing_revision=1, minimum_minor=523457), request,
                                      seller, 'minimum-save')
            below = await send(guarded, 'below-minimum')
            assert below['state'] == 'rejected'
            await told(below['id'], 'offer_declined', buyer_id, below['revision'])

            # Offer answered with a counter price: the buyer hears it.
            asked = await send(uuid4(), 'offer-asked')
            await told(asked['id'], 'offer_received', seller_id, 1)
            countered = await routes.counter(UUID(asked['id']), CounterOffer(expected_revision=1, amount_minor=550000),
                                             request, seller, 'offer-countered')
            await told(asked['id'], 'offer_countered', buyer_id, countered['offer']['revision'])

            # The buyer agreeing to that counter price is their own answer: no accepted notice comes back to them.
            agreed = await routes.accept_counter(UUID(asked['id']), AcceptCounter(
                expected_revision=2, fee_quote_id=await quote(UUID(asked['listing_id']), 550000)), request, buyer, 'agree-counter')
            assert agreed['offer']['state'] == 'accepted'
            assert await notices(asked['id']) == [] and await notices(agreed['offer']['id']) == []

            # Offer accepted by the seller: the buyer hears it once the watch is held for them.
            taken = await send(uuid4(), 'offer-taken')
            await told(taken['id'], 'offer_received', seller_id, 1)
            accepted = await routes.answer(UUID(taken['id']), AnswerOffer(expected_revision=1, action='accept'),
                                           request, seller, 'offer-accepted')
            assert accepted['offer']['state'] == 'accepted'
            await told(taken['id'], 'offer_accepted', buyer_id, accepted['offer']['revision'])

            # The quote events keep their older, switched-off destination; offer notices never go there.
            assert await owner.fetchval("SELECT count(*) FROM outbox WHERE destination='pricing-notices-v2' AND "
                                        "envelope->>'type'='pricing.offer-notice.v1'") == 0
    finally:
        await owner.close()
