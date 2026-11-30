"""A seller's counter price, a private minimum and the limit on declined offers, on a real database."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import asyncpg
import pytest
from fastapi import FastAPI
from bt_contracts.pricing.offers.models import (AcceptCounter, AnswerOffer, CounterOffer, DeclineCounter,
                                                MakeOffer, PrivateMinimum)
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import CurrentPrincipal
from modules.offers import routes
from modules.quotes import current_workers

MODULES = Path(__file__).resolve().parents[2]
# Buyer fee 3% and seller commission 5% of each price used below.
TERMS = {500000: (15000, 25000), 550000: (16500, 27500)}
MINIMUM = 523457


def person(subject, *, seller=False):
    return CurrentPrincipal(actor={'subject_id': subject, 'session_id': 'test'},
                            roles=['private_seller' if seller else 'buyer'],
                            permissions=['identity.listings.publish'] if seller else [])


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_counter_offers_private_minimums_and_the_decline_limit(database_owner_url, database_url, monkeypatch):
    buyer_id, seller_id = uuid4(), uuid4()
    buyer, seller = person(buyer_id), person(seller_id, seller=True)
    watches, posted, kept = {}, [], {}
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
        posted.append(kwargs['json'])
        order_id = str(uuid4())
        sent = kwargs['json']
        # As Orders answers: the recorded order names its quote, and only the commitment names the quote's revision.
        order = {field: sent[field] for field in ('watch_id', 'listing_id', 'buyer_id', 'quote_id', 'currency', 'total_minor')}
        kept[order_id] = {'order_id': order_id, 'quote_id': sent['quote_id'], 'quote_revision': sent['quote_revision']}
        return {'id': str(uuid4()), 'request_id': 'orders-counter-test', 'status': 'succeeded',
                'resource_id': order_id, 'order': {**order, 'id': order_id}}

    monkeypatch.setattr(routes.peers, 'listing', listing_source)
    monkeypatch.setattr(routes.peers, 'call', orders)

    try:
        for name in ('quotes', 'quotes/current-state', 'offers'):
            for migration in sorted((MODULES / name / 'migrations').glob('*.sql')):
                await owner.execute(migration.read_text())
        async with asyncpg.create_pool(database_url, min_size=1, max_size=3) as pool:
            app = FastAPI()
            app.state.pool = pool
            request = SimpleNamespace(app=app, state=SimpleNamespace(request_id=str(uuid4())))

            async def send(listing_id, key):
                fee_quote = await quote(listing_id, 500000)
                body = MakeOffer(listing_id=listing_id, listing_revision=1, amount_minor=500000, currency='USD',
                                 schedule_id='usd-v2', fee_quote_id=fee_quote)
                return await routes.make(body, request, buyer, key)

            async def refused(code, call):
                with pytest.raises(PublicError, match=code) as error:
                    await call
                return error.value.status

            # A private minimum: only the seller reads it, and a lower offer is declined without saying why.
            guarded = uuid4()
            saved = await routes.save_minimum(guarded, PrivateMinimum(listing_revision=1, minimum_minor=MINIMUM),
                                              request, seller, 'minimum-save')
            assert saved['code'] == 'minimum_saved' and str(MINIMUM) not in json.dumps(saved)
            assert (await routes.read_minimum(guarded, request, 1, seller))['minimum_minor'] == MINIMUM
            with pytest.raises(AccessDenied):
                await routes.read_minimum(guarded, request, 1, buyer)
            with pytest.raises(AccessDenied):
                await routes.save_minimum(guarded, PrivateMinimum(listing_revision=1, minimum_minor=1), request,
                                          buyer, 'minimum-intruder')
            for attempt in range(3):
                declined = await send(guarded, f'below-minimum-{attempt}')
                assert declined['status'] == 'succeeded' and declined['offer']['state'] == 'rejected'
                assert str(MINIMUM) not in json.dumps(declined)
            assert str(MINIMUM) not in json.dumps(await routes.listing(request, buyer))
            receipts = await owner.fetch('SELECT result::text AS result FROM l14_pricing_operations')
            assert all(str(MINIMUM) not in row['result'] for row in receipts)

            # Three declined offers on one watch within 48 hours stop a fourth.
            assert await refused('offer_limit', send(guarded, 'below-minimum-fourth')) == 409
            # The 48 hours run from each decline, not from when the offer was sent.
            older = uuid4()
            for attempt in range(3):
                sent_quote = await quote(older, 500000)
                snapshot = await owner.fetchval('SELECT snapshot FROM l07_quotes WHERE id=$1', sent_quote)
                old_id = uuid4()
                await owner.execute('''INSERT INTO l14_offers(id,listing_id,listing_revision,watch_id,buyer_id,
                    seller_id,quote_id,snapshot,created_at,expires_at) VALUES($1,$2,1,$3,$4,$5,$6,$7::jsonb,
                    clock_timestamp()-interval '49 hours',clock_timestamp()+interval '1 hour')''',
                    old_id, older, UUID(watch(older)), buyer_id, seller_id, sent_quote, snapshot)
                answered = await routes.answer(old_id, AnswerOffer(expected_revision=1, action='reject'), request,
                                               seller, f'late-decline-{attempt}')
                assert answered['offer']['state'] == 'rejected'
            assert await refused('offer_limit', send(older, 'after-late-declines')) == 409
            await owner.execute('''UPDATE l14_pricing_operations SET created_at=clock_timestamp()-interval '49 hours'
                WHERE result->'offer'->>'listing_id'=$1''', str(older))
            assert (await send(older, 'after-old-declines'))['offer']['state'] == 'open'
            removed = await routes.save_minimum(guarded, PrivateMinimum(listing_revision=1, minimum_minor=None),
                                                request, seller, 'minimum-remove')
            assert removed['code'] == 'minimum_removed'
            assert (await routes.read_minimum(guarded, request, 1, seller))['minimum_minor'] is None

            # A counter price keeps the offer open for 48 hours and only the buyer answers it.
            agreed_listing = uuid4()
            offer = (await send(agreed_listing, 'first-offer'))['offer']
            offer_id = UUID(offer['id'])
            assert offer['state'] == 'open' and offer['counter_minor'] is None
            assert await refused('counter_not_higher', routes.counter(
                offer_id, CounterOffer(expected_revision=1, amount_minor=500000), request, seller, 'counter-low')) == 422
            with pytest.raises(AccessDenied):
                await routes.counter(offer_id, CounterOffer(expected_revision=1, amount_minor=550000), request,
                                     buyer, 'counter-by-buyer')
            body = CounterOffer(expected_revision=1, amount_minor=550000)
            countered = await routes.counter(offer_id, body, request, seller, 'counter-one')
            assert countered['offer']['state'] == 'open' and countered['offer']['counter_minor'] == 550000
            left = datetime.fromisoformat(countered['offer']['counter_expires_at']) - datetime.now(timezone.utc)
            assert timedelta(hours=47, minutes=59) < left <= timedelta(hours=48)
            assert await routes.counter(offer_id, body, request, seller, 'counter-one') == countered
            assert await refused('offer_countered', routes.counter(
                offer_id, CounterOffer(expected_revision=2, amount_minor=560000), request, seller, 'counter-two')) == 409
            for action in ('accept', 'reject'):
                assert await refused('offer_countered', routes.answer(
                    offer_id, AnswerOffer(expected_revision=2, action=action), request, seller,
                    f'{action}-countered')) == 409
            listed = next(item for item in (await routes.listing(request, buyer))['items'] if item['id'] == str(offer_id))
            assert listed['state'] == 'open' and listed['counter_minor'] == 550000
            assert listed['counter_expires_at'] == countered['offer']['counter_expires_at']
            with pytest.raises(AccessDenied):
                await routes.accept_counter(offer_id, AcceptCounter(expected_revision=2, fee_quote_id=uuid4()),
                                            request, seller, 'accept-by-seller')

            # Fees for another price do not carry the counter price.
            stale = await quote(agreed_listing, 500000)
            assert await refused('fee_review_required', routes.accept_counter(
                offer_id, AcceptCounter(expected_revision=2, fee_quote_id=stale), request, buyer, 'accept-stale')) == 409
            assert posted == []

            accept = AcceptCounter(expected_revision=2, fee_quote_id=await quote(agreed_listing, 550000))
            accepted = await routes.accept_counter(offer_id, accept, request, buyer, 'accept-counter')
            assert accepted['status'] == 'succeeded' and accepted['offer']['state'] == 'accepted'
            assert accepted['offer']['id'] != str(offer_id) and accepted['offer']['quote']['price_minor'] == 550000
            assert [(sent['total_minor'], sent['source_id']) for sent in posted] == [(566500, accepted['offer']['id'])]
            assert await routes.accept_counter(offer_id, accept, request, buyer, 'accept-counter') == accepted
            assert len(posted) == 1
            assert (await routes.read(offer_id, request, buyer))['state'] == 'closed'
            # The offer made by agreeing says so; the counter price itself was the seller's.
            marked = {item['id']: item.get('agreed_counter') for item in (await routes.listing(request, buyer))['items']}
            assert marked[accepted['offer']['id']] is True and marked[str(offer_id)] is None
            assert (await routes.read(UUID(accepted['offer']['id']), request, buyer))['agreed_counter'] is True

            # A buyer who has since joined the selling business cannot agree to its counter price.
            joined, business, joined_offer = uuid4(), uuid4(), uuid4()
            sent_quote = await quote(joined, 500000)
            snapshot = await owner.fetchval('SELECT snapshot FROM l07_quotes WHERE id=$1', sent_quote)
            await owner.execute('''INSERT INTO l14_offers(id,listing_id,listing_revision,watch_id,buyer_id,
                seller_id,seller_organization_id,quote_id,snapshot,expires_at) VALUES($1,$2,1,$3,$4,$5,$6,$7,
                $8::jsonb,clock_timestamp()+interval '1 hour')''',
                joined_offer, joined, UUID(watch(joined)), buyer_id, seller_id, business, sent_quote, snapshot)
            await owner.execute('INSERT INTO l14_offer_counters(offer_id,amount_minor,countered_by) VALUES($1,550000,$2)',
                                joined_offer, seller_id)
            member = buyer.model_copy(update={'organizations': [business]})
            assert await refused('self_offer', routes.accept_counter(
                joined_offer, AcceptCounter(expected_revision=1, fee_quote_id=await quote(joined, 550000)),
                request, member, 'accept-as-member')) == 409
            assert len(posted) == 1

            # A block stops agreeing to a counter price, never declining it.
            blocked_listing = uuid4()
            made_id = UUID((await send(blocked_listing, 'blocked-offer'))['offer']['id'])
            await routes.counter(made_id, CounterOffer(expected_revision=1, amount_minor=550000), request, seller,
                                 'blocked-counter')
            await routes.block(made_id, request, seller, 'blocked-block')
            assert await refused('offer_blocked', routes.accept_counter(
                made_id, AcceptCounter(expected_revision=2, fee_quote_id=await quote(blocked_listing, 550000)),
                request, buyer, 'blocked-accept')) == 409
            said_no = await routes.decline_counter(made_id, DeclineCounter(expected_revision=2), request, buyer,
                                                   'blocked-decline')
            assert said_no['offer']['state'] == 'closed'
            await routes.unblock(made_id, request, seller, 'blocked-unblock')

            # Declining a counter price closes the offer and does not use up one of the buyer's tries.
            declined_listing = uuid4()
            for attempt in range(4):
                made = (await send(declined_listing, f'decline-offer-{attempt}'))['offer']
                made_id = UUID(made['id'])
                await routes.counter(made_id, CounterOffer(expected_revision=1, amount_minor=550000), request,
                                     seller, f'decline-asked-{attempt}')
                closed = await routes.decline_counter(made_id, DeclineCounter(expected_revision=2), request, buyer,
                                                      f'decline-answered-{attempt}')
                assert closed['offer']['state'] == 'closed'

            # The first 48 hours may end while the counter price is still waiting for an answer.
            waiting, waiting_quote = uuid4(), await quote(uuid4(), 500000)
            snapshot = await owner.fetchval('SELECT snapshot FROM l07_quotes WHERE id=$1', waiting_quote)
            await owner.execute('''INSERT INTO l14_offers(id,listing_id,listing_revision,watch_id,buyer_id,seller_id,
                quote_id,snapshot,expires_at) VALUES($1,$2,1,$3,$4,$5,$6,$7::jsonb,clock_timestamp()-interval '1 hour')''',
                waiting, uuid4(), uuid4(), buyer_id, seller_id, waiting_quote, snapshot)
            await owner.execute('INSERT INTO l14_offer_counters(offer_id,amount_minor,countered_by) VALUES($1,550000,$2)',
                                waiting, seller_id)
            assert await current_workers.tick(app) == 0
            assert (await routes.read(waiting, request, buyer))['state'] == 'open'
            await owner.execute("UPDATE l14_offer_counters SET expires_at=clock_timestamp() WHERE offer_id=$1", waiting)
            assert await current_workers.tick(app) == 1
            assert (await routes.read(waiting, request, buyer))['state'] == 'expired'
    finally:
        await owner.close()
