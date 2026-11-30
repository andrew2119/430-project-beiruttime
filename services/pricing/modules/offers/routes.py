"""Q02: Pricing owns agreement; Orders alone owns the physical reservation."""
import json
import re
from datetime import datetime, timezone, timedelta
from uuid import UUID, uuid4
from fastapi import APIRouter, Depends, Request, HTTPException, Query
from bt_contracts.pricing.offers.current import is_current, require_current
from bt_contracts.pricing.offers.models import (MakeOffer, LegacyMakeOffer, AnswerOffer, CounterOffer,
    AcceptCounter, DeclineCounter, PrivateMinimum)
from bt_contracts.pricing.offers.events import OfferFact
from bt_contracts.comms.inbox.v2 import OfferNoticeV1
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue
from bt_runtime.app.db import unit_of_work
from service_app import peers
from service_app.current import buyer, decoded, digest, replay, remember
from service_app.security import idempotency

router = APIRouter(prefix='/v1/offers', tags=['offers'])
CURRENT_TERMS = """snapshot @> '{"purpose":"offer","currency":"USD","schedule_id":"usd-v2","policy":{"revision":2}}'::jsonb
    AND snapshot #>> '{policy,revision}' = '2'"""
# A private minimum declines without a reason, so repeated guessing on one watch has to stop.
DECLINED_LIMIT = 3
COUNTER_SQL = 'SELECT offer_id,amount_minor,expires_at FROM l14_offer_counters WHERE offer_id=$1'
# One statement reads an offer with its counter offer, so both come from the same moment.
WITH_COUNTER = '''SELECT o.*,c.amount_minor AS counter_amount,c.expires_at AS counter_until,a.offer_id AS agreed_from
    FROM l14_offers o LEFT JOIN l14_offer_counters c ON c.offer_id=o.id
    LEFT JOIN l14_offer_counters a ON a.accepted_offer_id=o.id'''


def current_terms(row):
    return require_current(decoded(row['snapshot']), state=row['state'], has_intent=row.get('orders_command') is not None)


async def offer_replay(tx, principal, key, fingerprint):
    result = await replay(tx, principal, key, fingerprint)
    receipt = result.get('offer') if result else None
    if isinstance(receipt, dict) and not is_current(receipt.get('quote')):
        # A make receipt may still say open after an acceptance was admitted.
        live = await tx.fetchrow('SELECT state,orders_command FROM l14_offers WHERE id=$1', UUID(receipt['id']))
        require_current(receipt.get('quote'), state=live['state'] if live else receipt.get('state'),
                        has_intent=live is not None and live['orders_command'] is not None)
    return result


def seller_scope(row):
    return str(row['seller_organization_id'] or row['seller_id'])


def party(row, p):
    if row['buyer_id'] == p.actor.subject_id and p.actor.organization_id is None:
        buyer(p)
        return 'buyer'
    peers.seller(p, row['seller_id'], row['seller_organization_id'])
    return 'seller'


def project(row, counter=None):
    quote = current_terms(row)
    state = row['state']
    # A counter offer keeps the offer open for its own 48 hours.
    expires_at = counter['expires_at'] if counter else row['expires_at']
    if state == 'open' and datetime.now(timezone.utc) >= expires_at:
        state = 'expired'
    remote = decoded(row['orders_result']) if row['orders_result'] else None
    return {'id': str(row['id']), 'listing_id': str(row['listing_id']), 'listing_revision': row['listing_revision'],
            'revision': row['revision'], 'buyer_id': str(row['buyer_id']), 'seller_id': str(row['seller_id']),
            'organization_id': str(row['seller_organization_id']) if row['seller_organization_id'] else None,
            'state': state, 'expires_at': row['expires_at'].isoformat(), 'quote': quote,
            'order_id': str(remote['order']['id']) if remote and (remote.get('order') or {}).get('id') else None,
            'counter_minor': counter['amount_minor'] if counter else None,
            'counter_expires_at': counter['expires_at'].isoformat() if counter else None,
            # Present only on the offer the buyer made by agreeing to a counter price.
            **({'agreed_counter': True} if row.get('agreed_from') else {})}


def joined_counter(row):
    if not row['counter_until']:
        return None
    return {'amount_minor': row['counter_amount'], 'expires_at': row['counter_until']}


async def load(tx, offer_id, *, for_update=False):
    row = await tx.fetchrow('SELECT * FROM l14_offers WHERE id=$1' + (' FOR UPDATE' if for_update else ''), offer_id)
    if not row:
        raise PublicError('not_found', 'Offer not found.', status=404)
    return row


async def blocked(tx, row):
    if await tx.fetchval('SELECT EXISTS(SELECT 1 FROM l14_offer_blocks WHERE seller_scope=$1 AND buyer_id=$2)',
                          seller_scope(row), row['buyer_id']):
        raise PublicError('offer_blocked', 'Offers between these parties are blocked.', status=409)


async def notice(tx, request, row, kind):
    # This distinct destination is enabled only with the v2 subscribed receiver;
    # legacy quote relay cannot accidentally send unsupported new event types.
    await enqueue(tx, EventEnvelope(type='pricing.offer.' + kind + '.v1', source='pricing',
        subject=str(row['id']), request_id=request.state.request_id,
        data=OfferFact(offer_id=row['id'], listing_id=row['listing_id'], buyer_id=row['buyer_id'],
            seller_id=row['seller_id'], seller_organization_id=row['seller_organization_id'],
            revision=row['revision'], state=row['state']).model_dump(mode='json')), ['pricing-notices-v2'])
    await offer_news(tx, request, row, kind)


# The inbox notice each offer change gives, and to whom: the seller hears a new offer, the buyer its answer.
OFFER_NEWS = {'made': 'offer_received', 'accepted': 'offer_accepted', 'rejected': 'offer_declined',
              'countered': 'offer_countered'}


async def offer_news(tx, request, row, change):
    kind = OFFER_NEWS.get(change)
    if kind is None:
        return
    # The offer a buyer made by agreeing to a counter price is their own answer, not news for them.
    if kind == 'offer_accepted' and await tx.fetchval(
            'SELECT EXISTS(SELECT 1 FROM l14_offer_counters WHERE accepted_offer_id=$1)', row['id']):
        return
    # A shop's offer goes to the listing's own seller; the shop's staff also see it on the shop's offer list.
    recipient = row['seller_id'] if kind == 'offer_received' else row['buyer_id']
    notice = OfferNoticeV1(occurrence_id=f"offer:{row['id']}:{kind}:{row['revision']}", recipient_id=recipient,
        kind=kind, resource_id=row['id'], resource_revision=row['revision'], resource_owner_id=recipient,
        event_time=await tx.fetchval('SELECT clock_timestamp()'), sample=decoded(row['snapshot']).get('sample') is True)
    # Its own destination, so the quote events still waiting on the older one stay where they are.
    await enqueue(tx, EventEnvelope(type='pricing.offer-notice.v1', source='pricing', subject=str(row['id']),
        request_id=request.state.request_id, data=notice.model_dump(mode='json')), ['offer-notices-v1'])


async def recover_legacy_make(request, principal, key, body, fingerprint):
    async with request.app.state.pool.acquire() as tx:
        prior = await tx.fetchrow('SELECT organization_id,request_hash,result FROM l14_pricing_operations'
                                  ' WHERE actor_id=$1 AND operation_key=$2', principal.actor.subject_id, key)
        if not prior or prior['organization_id'] != principal.actor.organization_id:
            raise PublicError('fee_review_required', 'Review fresh USD terms before making a new offer.', status=409,
                              details={'next_action': 'review_current_quote'})
        if prior['request_hash'] != fingerprint:
            raise PublicError('idempotency_conflict', 'This operation key has different fields or scope.', status=409)
        receipt = decoded(prior['result']).get('offer')
        live = await tx.fetchrow('SELECT state,orders_command FROM l14_offers WHERE id=$1 AND buyer_id=$2 AND quote_id=$3',
                                 UUID(receipt['id']), principal.actor.subject_id, body.fee_quote_id) if receipt else None
        # This shape is recovery-only even if a receipt is missing or malformed.
        require_current(None, state=live['state'] if live else (receipt or {}).get('state'),
                        has_intent=live is not None and live['orders_command'] is not None)


@router.post('', status_code=201)
async def make(body: MakeOffer | LegacyMakeOffer, request: Request, p=Depends(peers.principal), key=Depends(idempotency)):
    buyer(p)
    fingerprint = digest(['offer', body.model_dump(mode='json')])
    if isinstance(body, LegacyMakeOffer):
        return await recover_legacy_make(request, p, key, body, fingerprint)
    async with unit_of_work(request.app.state.pool) as tx:
        prior = await offer_replay(tx, p, key, fingerprint)
    if prior:
        return prior
    source = await peers.listing(request, body.listing_id, body.listing_revision)
    if source['seller_id'] == str(p.actor.subject_id) or (source['organization_id'] and
            UUID(source['organization_id']) in p.organizations):
        raise PublicError('self_offer', 'A seller or business member cannot make this offer.', status=409)
    if source['facts']['currency'] != body.currency:
        raise PublicError('currency_mismatch', 'Use the listing currency.', status=409)
    availability = await peers.call(request, 'orders', 'GET', f"/internal/v2/watches/{source['physical_watch_id']}", internal=True)
    if (availability.get('status') != 'available' or availability.get('listing_revision') != body.listing_revision
            or availability.get('watch_id') != source['physical_watch_id'] or availability.get('listing_id') != str(body.listing_id)):
        raise PublicError('watch_committed', 'This current watch is unavailable for offers.', status=409)
    async with unit_of_work(request.app.state.pool) as tx:
        prior = await offer_replay(tx, p, key, fingerprint)
        if prior:
            return prior
        now = await tx.fetchval('SELECT clock_timestamp()')
        expires_at = now + timedelta(hours=48)
        q = await tx.fetchrow('SELECT * FROM l07_quotes WHERE id=$1 AND owner_id=$2', body.fee_quote_id, p.actor.subject_id)
        if q is None:
            raise PublicError('fee_review_required', 'Review the exact offer fees first.', status=409)
        quote = decoded(q['snapshot'])
        if (not q['reviewed_at'] or q['expires_at'] <= now or quote['purpose'] != 'offer'
                or quote['subject_id'] != str(body.listing_id) or quote['subject_revision'] != body.listing_revision
                or quote['price_minor'] != body.amount_minor or quote['currency'] != body.currency
                or quote['schedule_id'] != body.schedule_id or not is_current(quote)):
            raise PublicError('fee_review_required', 'Review the exact current offer and fees first.', status=409)
        row_scope = {'seller_id': source['seller_id'], 'seller_organization_id': source['organization_id'], 'buyer_id': p.actor.subject_id}
        await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'offer-listing:' + str(body.listing_id))
        await blocked(tx, row_scope)
        if await tx.fetchval("SELECT EXISTS(SELECT 1 FROM l14_offers WHERE listing_id=$1 AND state='accepted')", body.listing_id):
            raise PublicError('watch_committed', 'This watch already has an accepted offer.', status=409)
        if await tx.fetchval('SELECT EXISTS(SELECT 1 FROM l14_offers WHERE quote_id=$1)', body.fee_quote_id):
            raise PublicError('offer_exists', 'This exact offer quote has already been sent.', status=409)
        # The 48 hours run from the decline itself, which its saved receipt dates.
        declined = await tx.fetchval("""SELECT count(*) FROM l14_offers o WHERE o.listing_id=$1 AND o.buyer_id=$2
            AND o.state='rejected' AND EXISTS(SELECT 1 FROM l14_pricing_operations d
            WHERE d.created_at>clock_timestamp()-interval '48 hours' AND d.result->'offer'->>'id'=o.id::text
            AND d.result->'offer'->>'state'='rejected')""", body.listing_id, p.actor.subject_id)
        if declined and declined >= DECLINED_LIMIT:
            raise PublicError('offer_limit', 'Wait before sending another offer on this watch.', status=409)
        minimum = await tx.fetchval('SELECT minimum_minor FROM l14_offer_minimums WHERE seller_scope=$1 AND listing_id=$2',
                                    seller_scope(row_scope), body.listing_id)
        row = await tx.fetchrow('''INSERT INTO l14_offers(id,listing_id,listing_revision,watch_id,buyer_id,seller_id,
            seller_organization_id,quote_id,snapshot,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING *''',
            uuid4(), body.listing_id, body.listing_revision, UUID(source['physical_watch_id']), p.actor.subject_id,
            UUID(source['seller_id']), UUID(source['organization_id']) if source['organization_id'] else None,
            body.fee_quote_id, json.dumps(quote), expires_at)
        if minimum and body.amount_minor < minimum:
            # The buyer sees an ordinary decline: neither the reason nor the amount is told.
            row = await tx.fetchrow("UPDATE l14_offers SET state='rejected',revision=revision+1 WHERE id=$1 RETURNING *",
                                    row['id'])
            await notice(tx, request, row, 'rejected')
        else:
            await notice(tx, request, row, 'made')
        return await remember(tx, p, key, fingerprint, {'status': 'succeeded', 'offer': project(row)})


@router.get('')
async def listing(request: Request, p=Depends(peers.principal)):
    org = p.actor.organization_id
    if org:
        from bt_runtime.principal import require_scope
        require_scope(p, 'identity.listings.publish', org)
    async with request.app.state.pool.acquire() as tx:
        rows = await tx.fetch(f'''{WITH_COUNTER} WHERE
            (($2::uuid IS NULL AND (o.buyer_id=$1 OR (o.seller_id=$1 AND o.seller_organization_id IS NULL)))
            OR ($2::uuid IS NOT NULL AND o.seller_organization_id=$2)) AND {CURRENT_TERMS}
            ORDER BY o.created_at DESC,o.id DESC LIMIT 50''',
            p.actor.subject_id, org)
    for row in rows:
        party(row, p)
    return {'items': [project(row, joined_counter(row)) for row in rows]}


@router.get('/{offer_id}')
async def read(offer_id: UUID, request: Request, p=Depends(peers.principal)):
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow(WITH_COUNTER + ' WHERE o.id=$1', offer_id)
    if not row:
        raise PublicError('not_found', 'Offer not found.', status=404)
    side = party(row, p)
    return {**project(row, joined_counter(row)), 'party': side}


async def reconcile(request, offer_id, p):
    async with request.app.state.pool.acquire() as tx:
        row = await load(tx, offer_id)
        if party(row, p) != 'seller':
            raise AccessDenied('Only actual seller reconciles acceptance')
    return await reconcile_intent(request, offer_id)


def matches_order_success(remote, command):
    # Orders returns the same recorded envelope for allocation and operation lookup.
    if remote.keys() != {'id', 'request_id', 'status', 'resource_id', 'order'}:
        return False
    if not isinstance(remote['id'], str) or not isinstance(remote['request_id'], str):
        return False
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', remote['request_id']):
        return False
    order = remote['order']
    if not isinstance(order, dict) or not isinstance(order.get('id'), str) or remote['resource_id'] != order['id']:
        return False
    try:
        UUID(remote['id'])
        UUID(order['id'])
        return (type(order.get('quote_revision')) is int and type(order.get('total_minor')) is int
                and all(order.get(field) == command[field] for field in
                        ('watch_id', 'listing_id', 'buyer_id', 'quote_id', 'quote_revision', 'currency', 'total_minor')))
    except (KeyError, ValueError):
        return False


async def with_retained_revision(request, remote):
    # Orders' recorded allocation names the quote but not its revision. The order's commitment is
    # Orders' own record of the exact revision it kept, and it answers for older recorded results too.
    order = remote.get('order')
    if not isinstance(order, dict) or 'quote_revision' in order:
        return remote
    try:
        order_id = str(UUID(order['id']))
    except (KeyError, TypeError, ValueError, AttributeError):
        return remote
    kept = await peers.call(request, 'orders', 'GET', f'/internal/v3/orders/{order_id}/commitment', internal=True)
    if kept.get('order_id') != order_id or kept.get('quote_id') != order.get('quote_id'):
        return remote
    return {**remote, 'order': {**order, 'quote_revision': kept.get('quote_revision')}}


async def reconcile_intent(request, offer_id):
    # Only called after current-party authorization above, or by the leased
    # worker for an already authorized, immutable durable acceptance intent.
    async with request.app.state.pool.acquire() as tx:
        row = await load(tx, offer_id)
    current_terms(row)
    if row['state'] != 'acceptance_pending':
        return {'status': 'succeeded' if row['state'] == 'accepted' else 'denied', 'offer': project(row)}
    command = decoded(row['orders_command'])
    try:
        remote = await peers.call(request, 'orders', 'GET', '/internal/v2/operations/' + command['operation_key'],
                                  internal=True, missing=True)
        if remote is None:
            # A missing operation is not release. Retry precisely the retained
            # command with precisely the same remote identity.
            remote = await peers.call(request, 'orders', 'POST', '/internal/v2/allocations', internal=True,
                headers={'Idempotency-Key': command['operation_key']}, json=command)
        if isinstance(remote, dict) and remote.get('status') == 'succeeded':
            remote = await with_retained_revision(request, remote)
    except (PublicError, AccessDenied, HTTPException):
        # After intent, an HTTP error (including auth/configuration or a lost
        # conflict body) is NOT a durable denied operation. Keep it reconcilable.
        return {'status': 'pending', 'code': 'reservation_unknown', 'offer': project(row)}
    if not isinstance(remote, dict) or remote.get('status') not in ('succeeded', 'denied'):
        return {'status': 'pending', 'code': 'reservation_unknown', 'offer': project(row)}
    if remote['status'] == 'succeeded' and not matches_order_success(remote, command):
        return {'status': 'pending', 'code': 'reservation_unknown', 'offer': project(row)}
    async with unit_of_work(request.app.state.pool, lock_key='offer-listing:' + str(row['listing_id'])) as tx:
        row = await load(tx, offer_id)
        current_terms(row)
        if row['state'] == 'acceptance_pending':
            state = 'accepted' if remote['status'] == 'succeeded' else 'lost'
            row = await tx.fetchrow('UPDATE l14_offers SET state=$2,orders_result=$3::jsonb,revision=revision+1 WHERE id=$1 RETURNING *',
                                     offer_id, state, json.dumps(remote))
            await notice(tx, request, row, state)
            if state == 'accepted':
                others = await tx.fetch(f"UPDATE l14_offers SET state='closed',revision=revision+1 WHERE watch_id=$1 AND id<>$2 AND state='open' AND {CURRENT_TERMS} RETURNING *",
                                         row['watch_id'], offer_id)
                for other in others:
                    await notice(tx, request, other, 'closed')
            result = {'status': remote['status'], 'offer': project(row)}
            await tx.execute("UPDATE l14_pricing_operations SET result=result || $2::jsonb WHERE id=$1",
                             row['acceptance_operation_id'], json.dumps(result))
        return {'status': ('succeeded' if row['state'] == 'accepted' else
                           'pending' if row['state'] == 'acceptance_pending' else 'denied'), 'offer': project(row)}


@router.post('/{offer_id}/answer')
async def answer(offer_id: UUID, body: AnswerOffer, request: Request, p=Depends(peers.principal), key=Depends(idempotency)):
    fingerprint = digest(['answer', str(offer_id), body.model_dump(mode='json')])
    async with unit_of_work(request.app.state.pool) as tx:
        before = await load(tx, offer_id)
        if party(before, p) != 'seller':
            raise AccessDenied('Only the actual seller answers')
        current_terms(before)
        prior = await offer_replay(tx, p, key, fingerprint)
    if prior:
        if prior['status'] == 'pending':
            await reconcile(request, offer_id, p)
            async with request.app.state.pool.acquire() as tx:
                op = await tx.fetchrow('SELECT result FROM l14_pricing_operations WHERE actor_id=$1 AND operation_key=$2', p.actor.subject_id, key)
            return decoded(op['result'])
        return prior
    await peers.listing(request, before['listing_id'], before['listing_revision'])
    remote = None
    if body.action == 'accept':
        remote = await peers.call(request, 'orders', 'GET', f"/internal/v2/watches/{before['watch_id']}", internal=True)
        if remote.get('watch_id') != str(before['watch_id']) or remote.get('listing_id') != str(before['listing_id']):
            raise PublicError('dependency_unavailable', 'The watch commitment cannot be verified.', status=503)
    async with unit_of_work(request.app.state.pool) as tx:
        prior = await offer_replay(tx, p, key, fingerprint)
        if prior:
            return prior
        await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'offer-listing:' + str(before['listing_id']))
        row = await load(tx, offer_id, for_update=True)
        party(row, p)
        quote = current_terms(row)
        await blocked(tx, row)
        now = await tx.fetchval('SELECT clock_timestamp()')
        counter_until = await countered(tx, offer_id)
        if row['state'] != 'open' or row['revision'] != body.expected_revision or (counter_until or row['expires_at']) <= now:
            raise PublicError('offer_not_current', 'Reload the current unexpired offer.', status=409)
        # A counter offer stays with the buyer for its 48 hours: the seller can neither take it back nor close it.
        if counter_until:
            raise PublicError('offer_countered', 'Wait for the buyer to answer your counter offer.', status=409)
        if body.action == 'reject':
            row = await tx.fetchrow("UPDATE l14_offers SET state='rejected',revision=revision+1 WHERE id=$1 RETURNING *", offer_id)
            await notice(tx, request, row, 'rejected')
            return await remember(tx, p, key, fingerprint, {'status': 'succeeded', 'offer': project(row)})
        command = {'operation_key': 'offer:' + str(offer_id), 'watch_id': str(row['watch_id']),
                   'listing_id': str(row['listing_id']), 'listing_revision': row['listing_revision'],
                   'expected_revision': remote['revision'], 'source_id': str(offer_id), 'kind': 'offer',
                   'buyer_id': str(row['buyer_id']), 'quote_id': str(row['quote_id']), 'quote_revision': quote['revision'],
                   'currency': quote['currency'], 'total_minor': quote['payable_minor']}
        outcome = await remember(tx, p, key, fingerprint, {'status': 'pending', 'offer': project(row)})
        row = await tx.fetchrow("""UPDATE l14_offers SET state='acceptance_pending',accepted_by=$2,
            acceptance_operation_id=$3,orders_command=$4::jsonb,accepted_at=clock_timestamp(),accepted_revision=revision+1,revision=revision+1 WHERE id=$1 RETURNING *""",
            offer_id, p.actor.subject_id, UUID(outcome['operation_id']), json.dumps(command))
        await tx.execute('UPDATE l14_pricing_operations SET result=$2::jsonb WHERE id=$1', UUID(outcome['operation_id']),
                         json.dumps({**outcome, 'offer': project(row)}))
    await reconcile(request, offer_id, p)
    async with request.app.state.pool.acquire() as tx:
        result = await tx.fetchval('SELECT result FROM l14_pricing_operations WHERE id=$1', UUID(outcome['operation_id']))
    return decoded(result)


async def countered(tx, offer_id):
    """When the counter offer on this offer ends, or nothing when there is none."""
    return await tx.fetchval('SELECT expires_at FROM l14_offer_counters WHERE offer_id=$1', offer_id) or None


async def open_for_answer(tx, offer_id, p, side, expected_revision, *, closing=False):
    """Lock one offer for a change by one side, and prove it is still the offer they saw.
    A block stops new prices and agreement; closing an offer stays open to the side it belongs to."""
    listing_id = await tx.fetchval('SELECT listing_id FROM l14_offers WHERE id=$1', offer_id)
    await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'offer-listing:' + str(listing_id))
    row = await load(tx, offer_id, for_update=True)
    if party(row, p) != side:
        raise AccessDenied('Wrong side of this offer')
    quote = current_terms(row)
    if not closing:
        await blocked(tx, row)
    saved = await tx.fetchrow(COUNTER_SQL, offer_id)
    now = await tx.fetchval('SELECT clock_timestamp()')
    if (row['state'] != 'open' or row['revision'] != expected_revision
            or (saved['expires_at'] if saved else row['expires_at']) <= now):
        raise PublicError('offer_not_current', 'Reload the current unexpired offer.', status=409)
    return row, quote, saved, now


async def admit(request, offer_id, p, side, key, fingerprint):
    """Check the person's side before replaying their earlier answer."""
    async with unit_of_work(request.app.state.pool) as tx:
        row = await load(tx, offer_id)
        if party(row, p) != side:
            raise AccessDenied('Wrong side of this offer')
        current_terms(row)
        return row, await offer_replay(tx, p, key, fingerprint)


@router.post('/{offer_id}/counter')
async def counter(offer_id: UUID, body: CounterOffer, request: Request, p=Depends(peers.principal), key=Depends(idempotency)):
    fingerprint = digest(['counter', str(offer_id), body.model_dump(mode='json')])
    before, prior = await admit(request, offer_id, p, 'seller', key, fingerprint)
    if prior:
        return prior
    await peers.listing(request, before['listing_id'], before['listing_revision'])
    async with unit_of_work(request.app.state.pool) as tx:
        prior = await offer_replay(tx, p, key, fingerprint)
        if prior:
            return prior
        row, quote, earlier, _ = await open_for_answer(tx, offer_id, p, 'seller', body.expected_revision)
        if earlier:
            raise PublicError('offer_countered', 'This offer already has a counter offer.', status=409)
        if body.amount_minor <= quote['price_minor']:
            raise PublicError('counter_not_higher', 'A counter offer is higher than the offer it answers.', status=422)
        saved = await tx.fetchrow('''INSERT INTO l14_offer_counters(offer_id,amount_minor,countered_by)
            VALUES($1,$2,$3) RETURNING offer_id,amount_minor,expires_at''', offer_id, body.amount_minor, p.actor.subject_id)
        row = await tx.fetchrow('UPDATE l14_offers SET revision=revision+1 WHERE id=$1 RETURNING *', offer_id)
        await offer_news(tx, request, row, 'countered')
        return await remember(tx, p, key, fingerprint, {'status': 'succeeded', 'offer': project(row, saved)})


@router.post('/{offer_id}/counter/decline')
async def decline_counter(offer_id: UUID, body: DeclineCounter, request: Request, p=Depends(peers.principal),
                          key=Depends(idempotency)):
    fingerprint = digest(['decline-counter', str(offer_id), body.model_dump(mode='json')])
    _, prior = await admit(request, offer_id, p, 'buyer', key, fingerprint)
    if prior:
        return prior
    async with unit_of_work(request.app.state.pool) as tx:
        prior = await offer_replay(tx, p, key, fingerprint)
        if prior:
            return prior
        _, _, saved, _ = await open_for_answer(tx, offer_id, p, 'buyer', body.expected_revision, closing=True)
        if not saved:
            raise PublicError('offer_not_current', 'There is no counter offer to decline.', status=409)
        # Closed, not rejected: turning down a counter does not count against the buyer's tries.
        row = await tx.fetchrow("UPDATE l14_offers SET state='closed',revision=revision+1 WHERE id=$1 RETURNING *", offer_id)
        await notice(tx, request, row, 'closed')
        return await remember(tx, p, key, fingerprint, {'status': 'succeeded', 'offer': project(row, saved)})


async def settle(request, p, key, offer_id):
    """Ask Orders now, then answer with whatever the saved operation says."""
    await reconcile_intent(request, offer_id)
    async with request.app.state.pool.acquire() as tx:
        result = await tx.fetchval('SELECT result FROM l14_pricing_operations WHERE actor_id=$1 AND operation_key=$2',
                                   p.actor.subject_id, key)
    return decoded(result)


@router.post('/{offer_id}/counter/accept')
async def accept_counter(offer_id: UUID, body: AcceptCounter, request: Request, p=Depends(peers.principal),
                         key=Depends(idempotency)):
    """The buyer agrees to the seller's price: a new accepted offer carries it to Orders."""
    buyer(p)
    fingerprint = digest(['accept-counter', str(offer_id), body.model_dump(mode='json')])
    before, prior = await admit(request, offer_id, p, 'buyer', key, fingerprint)
    if prior:
        return await settle(request, p, key, UUID(prior['offer']['id'])) if prior['status'] == 'pending' else prior
    await peers.listing(request, before['listing_id'], before['listing_revision'])
    remote = await peers.call(request, 'orders', 'GET', f"/internal/v2/watches/{before['watch_id']}", internal=True)
    if remote.get('watch_id') != str(before['watch_id']) or remote.get('listing_id') != str(before['listing_id']):
        raise PublicError('dependency_unavailable', 'The watch commitment cannot be verified.', status=503)
    async with unit_of_work(request.app.state.pool) as tx:
        prior = await offer_replay(tx, p, key, fingerprint)
        if prior:
            return prior
        row, _, saved, now = await open_for_answer(tx, offer_id, p, 'buyer', body.expected_revision)
        if not saved:
            raise PublicError('offer_not_current', 'There is no counter offer to accept.', status=409)
        if row['seller_organization_id'] and row['seller_organization_id'] in p.organizations:
            raise PublicError('self_offer', 'A seller or business member cannot accept this counter price.', status=409)
        q = await tx.fetchrow('SELECT * FROM l07_quotes WHERE id=$1 AND owner_id=$2', body.fee_quote_id, p.actor.subject_id)
        if q is None:
            raise PublicError('fee_review_required', 'Review the exact counter offer fees first.', status=409)
        quote = decoded(q['snapshot'])
        if (not q['reviewed_at'] or q['expires_at'] <= now or quote['purpose'] != 'offer'
                or quote['subject_id'] != str(row['listing_id']) or quote['subject_revision'] != row['listing_revision']
                or quote['price_minor'] != saved['amount_minor'] or quote['currency'] != 'USD' or not is_current(quote)):
            raise PublicError('fee_review_required', 'Review the exact counter offer and fees first.', status=409)
        if await tx.fetchval("SELECT EXISTS(SELECT 1 FROM l14_offers WHERE listing_id=$1 AND state='accepted')",
                             row['listing_id']):
            raise PublicError('watch_committed', 'This watch already has an accepted offer.', status=409)
        if await tx.fetchval('SELECT EXISTS(SELECT 1 FROM l14_offers WHERE quote_id=$1)', body.fee_quote_id):
            raise PublicError('offer_exists', 'This exact offer quote has already been sent.', status=409)
        agreed = uuid4()
        command = {'operation_key': 'offer:' + str(agreed), 'watch_id': str(row['watch_id']),
                   'listing_id': str(row['listing_id']), 'listing_revision': row['listing_revision'],
                   'expected_revision': remote['revision'], 'source_id': str(agreed), 'kind': 'offer',
                   'buyer_id': str(row['buyer_id']), 'quote_id': str(body.fee_quote_id),
                   'quote_revision': quote['revision'], 'currency': quote['currency'],
                   'total_minor': quote['payable_minor']}
        outcome = await remember(tx, p, key, fingerprint, {'status': 'pending'})
        new = await tx.fetchrow('''INSERT INTO l14_offers(id,listing_id,listing_revision,watch_id,buyer_id,seller_id,
            seller_organization_id,quote_id,snapshot,expires_at,state,revision,accepted_by,acceptance_operation_id,
            orders_command,accepted_at,accepted_revision)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,'acceptance_pending',2,$11,$12,$13::jsonb,clock_timestamp(),2)
            RETURNING *''', agreed, row['listing_id'], row['listing_revision'], row['watch_id'], row['buyer_id'],
            row['seller_id'], row['seller_organization_id'], body.fee_quote_id, json.dumps(quote), saved['expires_at'],
            p.actor.subject_id, UUID(outcome['operation_id']), json.dumps(command))
        await tx.execute('UPDATE l14_offer_counters SET accepted_offer_id=$2 WHERE offer_id=$1', offer_id, agreed)
        old = await tx.fetchrow("UPDATE l14_offers SET state='closed',revision=revision+1 WHERE id=$1 RETURNING *", offer_id)
        await notice(tx, request, old, 'closed')
        await tx.execute('UPDATE l14_pricing_operations SET result=$2::jsonb WHERE id=$1', UUID(outcome['operation_id']),
                         json.dumps({**outcome, 'offer': project(new)}))
    return await settle(request, p, key, agreed)


async def own_listing(request, p, listing_id, revision):
    source = await peers.listing(request, listing_id, revision)
    peers.seller(p, source['seller_id'], source['organization_id'])
    return str(source['organization_id'] or source['seller_id'])


@router.get('/minimum/{listing_id}')
async def read_minimum(listing_id: UUID, request: Request, listing_revision: int = Query(ge=1),
                       p=Depends(peers.principal)):
    scope = await own_listing(request, p, listing_id, listing_revision)
    async with request.app.state.pool.acquire() as tx:
        value = await tx.fetchval('SELECT minimum_minor FROM l14_offer_minimums WHERE seller_scope=$1 AND listing_id=$2',
                                  scope, listing_id)
    return {'listing_id': str(listing_id), 'minimum_minor': value}


@router.put('/minimum/{listing_id}')
async def save_minimum(listing_id: UUID, body: PrivateMinimum, request: Request, p=Depends(peers.principal),
                       key=Depends(idempotency)):
    fingerprint = digest(['minimum', str(listing_id), body.model_dump(mode='json')])
    scope = await own_listing(request, p, listing_id, body.listing_revision)
    async with unit_of_work(request.app.state.pool) as tx:
        prior = await replay(tx, p, key, fingerprint)
        if prior:
            return prior
        await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'offer-listing:' + str(listing_id))
        if body.minimum_minor is None:
            await tx.execute('DELETE FROM l14_offer_minimums WHERE seller_scope=$1 AND listing_id=$2', scope, listing_id)
        else:
            await tx.execute('''INSERT INTO l14_offer_minimums(seller_scope,listing_id,minimum_minor,updated_by)
                VALUES($1,$2,$3,$4) ON CONFLICT(seller_scope,listing_id) DO UPDATE
                SET minimum_minor=EXCLUDED.minimum_minor,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()''',
                scope, listing_id, body.minimum_minor, p.actor.subject_id)
        # The receipt names the outcome only; the private amount stays in its own table.
        return await remember(tx, p, key, fingerprint, {'status': 'succeeded',
                              'code': 'minimum_removed' if body.minimum_minor is None else 'minimum_saved'})


@router.post('/{offer_id}/reconcile')
async def recover(offer_id: UUID, request: Request, p=Depends(peers.principal)):
    return await reconcile(request, offer_id, p)


@router.post('/{offer_id}/block')
async def block(offer_id: UUID, request: Request, p=Depends(peers.principal), key=Depends(idempotency)):
    return await set_block(offer_id, request, p, key, remove=False)


@router.post('/{offer_id}/unblock')
async def unblock(offer_id: UUID, request: Request, p=Depends(peers.principal), key=Depends(idempotency)):
    return await set_block(offer_id, request, p, key, remove=True)


async def set_block(offer_id, request, p, key, *, remove):
    fingerprint = digest(['unblock' if remove else 'block', str(offer_id)])
    async with unit_of_work(request.app.state.pool) as tx:
        prior = await replay(tx, p, key, fingerprint)
        row = await load(tx, offer_id)
        side = party(row, p)
        if prior:
            return prior
        await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'offer-listing:' + str(row['listing_id']))
        scope = str(p.actor.subject_id) if side == 'buyer' else seller_scope(row)
        if remove:
            await tx.execute('DELETE FROM l14_offer_blocks WHERE seller_scope=$1 AND buyer_id=$2 AND blocker_scope=$3',
                             seller_scope(row), row['buyer_id'], scope)
        else:
            await tx.execute('INSERT INTO l14_offer_blocks(seller_scope,buyer_id,blocker_scope) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
                             seller_scope(row), row['buyer_id'], scope)
        return await remember(tx, p, key, fingerprint, {'status': 'succeeded', 'code': 'own_block_removed' if remove else 'offers_blocked'})
