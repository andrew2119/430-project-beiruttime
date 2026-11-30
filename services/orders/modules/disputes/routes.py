"""Orders answers Trust disputes for the signed-in caller and applies each money binding once.

The order is the dispute subject. Trust records the case; Orders owns the hold on the seller payout,
the reviewer's refund reservation and the release. Every binding is applied under the order lock,
idempotently by its financial operation id, and answered confirmed, pending or denied.
The buyer's receipt comes from the custody module's own read, loaded by path; without it the
watch counts as not received, so no dispute can open before the buyer confirms receipt.
"""
import hashlib
import importlib.util
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Body, Depends, Query, Request
from fastapi.responses import JSONResponse
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.orders_dependencies import principal
from service_app.orders_kernel import decoded, lock_order, paid_fact

from .holds import dispute_hold, holds_ready

REVIEW = 'disputes.review'
RECORDS = frozenset({'business.records.read', 'orders.read'})
PAGE = 50
CUSTODY = Path(__file__).resolve().parent.parent / 'custody' / 'received.py'
NO_STORE = {'Cache-Control': 'no-store'}
BUSINESS = ('dealer', 'brand', 'business')
WINDOW = {'private_watch': 72, 'business_watch': 168}
BINDING = ('subject_id', 'watch_id', 'buyer_id', 'seller_id', 'organization_id', 'sale_kind', 'source_revision',
           'assignment_revision', 'reviewer_id', 'receipt_id', 'received_at', 'closing_at', 'quote_id',
           'quote_revision', 'policy_revision', 'payment_revision', 'principal_minor', 'buyer_fee_minor',
           'business_fee_minor', 'recipient_id', 'actor_id', 'operation_id', 'action', 'financial_operation_id',
           'amount_minor', 'request_hash', 'hold_operation_id')

router = APIRouter(tags=['disputes-orders'])


class Refused(Exception):
    def __init__(self, status, code):
        self.status, self.code = status, code
        super().__init__(code)


def answer(body):
    return JSONResponse(body, headers=NO_STORE)


def refused(error):
    return JSONResponse({'error': {'code': error.code, 'message': error.code}}, status_code=error.status,
                        headers=NO_STORE)


def receipts(request):
    """The custody module's buyer_received read, or None while custody has not shipped it."""
    found = getattr(request.app.state, 'dispute_receipts', None)
    if found is not None:
        return found
    name = 'orders_dispute_custody_reads'
    module = sys.modules.get(name)
    if module is None:
        if not CUSTODY.is_file():
            return None
        try:
            spec = importlib.util.spec_from_file_location(name, CUSTODY)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
        except Exception:
            return None
        sys.modules[name] = module
    return getattr(module, 'buyer_received', None) if callable(getattr(module, 'buyer_received', None)) else None


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def uid(value):
    return str(value) if value is None else str(UUID(str(value)))


def iso(value):
    if value is None:
        return None
    if not isinstance(value, datetime) or value.utcoffset() != timedelta(0):
        raise Refused(503, 'source_unavailable')
    return value.astimezone(timezone.utc).isoformat()


def answering(actor):
    """Businesses whose records this member may see, so may answer for."""
    return [grant.organization_id for grant in actor.organization_grants if RECORDS & set(grant.permissions)]


def role_of(actor, order):
    me = actor.actor.subject_id
    if me == order['buyer_id']:
        return 'buyer'
    if order['organization_id'] is None:
        if me == order['seller_id']:
            return 'seller'
    elif order['organization_id'] in actor.organizations:
        return 'responder' if order['organization_id'] in answering(actor) else None
    elif me == order['seller_id']:
        # Listed by someone who has since left the business.
        return None
    # A reviewer is never a party to the order they review.
    if REVIEW in actor.permissions:
        return 'reviewer'
    return None


def kind_of(seller_type):
    if seller_type == 'private':
        return 'private_watch'
    if seller_type in BUSINESS:
        return 'business_watch'
    raise Refused(503, 'source_unavailable')


async def paid_held(tx, order):
    """A confirmed simulated held payment with no refund, release or reconciliation on it."""
    attempt = await tx.fetchval(
        "SELECT 1 FROM l13_payment_attempts WHERE order_id=$1 AND state IN ('confirmed','held')", order['id'])
    moved = await tx.fetchval(
        "SELECT 1 FROM l13_money_operations WHERE order_id=$1 AND kind IN ('refund','release') AND state<>'declined'"
        " AND NOT (request ? 'dispute')", order['id'])
    review = await tx.fetchval('SELECT 1 FROM l13_money_reconciliations WHERE order_id=$1', order['id'])
    return order['state'] == 'paid_held' and bool(attempt) and not moved and not review


async def received(request, tx, order_id):
    read = receipts(request)
    found = await read(tx, order_id) if read is not None else None
    return found or {}


async def source(request, tx, order, actor):
    if role_of(actor, order) is None:
        # Not a party and not a reviewer: the order does not exist for this caller.
        raise Refused(404, 'not_found')
    fact = await paid_fact(tx, order['id'], version=2)
    retained = fact.get('retained_economics')
    if retained is None or retained.get('order_kind') != 'sale':
        raise Refused(409, 'retained_economics_required')
    snapshot = await tx.fetchval('SELECT snapshot FROM l13_order_quotes WHERE order_id=$1', order['id'])
    policy = decoded(snapshot).get('policy_revision') if snapshot is not None else None
    if type(policy) is not int or policy < 1 or fact.get('quote_revision') is None:
        raise Refused(409, 'retained_economics_required')
    kind = kind_of(fact.get('seller_type'))
    watch = await tx.fetchrow('SELECT listing_id FROM l08_watches WHERE id=$1', order['watch_id'])
    receipt = await received(request, tx, order['id'])
    hold = await dispute_hold(tx, order['id']) if await holds_ready(tx) else None
    revision = order['revision'] + (order.get('financial_revision') or 0)
    listing = order.get('listing_id') or (watch['listing_id'] if watch else None)
    return {
        'subject_id': uid(order['id']), 'watch_id': uid(order['watch_id']),
        'listing_id': str(listing) if listing is not None else None, 'watch_title': None,
        'buyer_id': uid(order['buyer_id']), 'seller_id': uid(order['seller_id']),
        'organization_id': uid(order['organization_id']) if order['organization_id'] else None,
        'kind': kind, 'revision': revision,
        'receipt_id': str(receipt['receipt_id']) if receipt.get('receipt_id') else None,
        'received_at': iso(receipt.get('received_at')),
        'quote_id': uid(order['quote_id']), 'quote_revision': int(fact['quote_revision']),
        'policy_revision': policy, 'payment_revision': revision,
        'principal_minor': retained['price_minor'], 'buyer_fee_minor': retained['buyer_fee_minor'],
        'business_fee_minor': retained['seller_commission_minor'] if kind == 'business_watch' else 0,
        'recipient_id': uid(order['buyer_id']), 'paid_held': await paid_held(tx, order),
        'hold_state': hold['state'] if hold else 'none',
        'window_hours': receipt.get('window_hours') or WINDOW[kind],
    }


async def guarded(call):
    try:
        return answer(await call)
    except Refused as error:
        return refused(error)
    except PublicError as error:
        status = getattr(error, 'status', 503)
        return refused(Refused(404 if status == 404 else 409 if status == 409 else 503,
                               'not_found' if status == 404 else 'source_unavailable'))
    except (KeyError, TypeError, ValueError):
        return refused(Refused(503, 'source_unavailable'))


@router.get('/internal/v1/disputes/orders')
async def orders(request: Request, role: str = Query(..., pattern='^(buyer|seller)$'),
                 offset: int = Query(0, ge=0, le=100_000), actor=Depends(principal)):
    async def run():
        me = actor.actor.subject_id
        async with unit_of_work(request.app.state.pool) as tx:
            if role == 'buyer':
                rows = await tx.fetch(
                    "SELECT id FROM l08_orders WHERE buyer_id=$1 AND state='paid_held'"
                    " ORDER BY created_at DESC, id LIMIT $2 OFFSET $3", me, PAGE + 1, offset)
            else:
                rows = await tx.fetch(
                    "SELECT id FROM l08_orders WHERE state='paid_held' AND ((seller_id=$1 AND organization_id IS NULL) OR organization_id=ANY($2::uuid[]))"
                    " ORDER BY created_at DESC, id LIMIT $3 OFFSET $4", me, answering(actor), PAGE + 1, offset)
            items = []
            for row in rows[:PAGE]:
                order = await tx.fetchrow('SELECT * FROM l08_orders WHERE id=$1', row['id'])
                try:
                    found = await source(request, tx, order, actor)
                except Refused:
                    # An order without retained money is not something a dispute can bind.
                    continue
                closes = None
                if found['received_at'] is not None:
                    floor = WINDOW[found['kind']]
                    closes = (datetime.fromisoformat(found['received_at'])
                              + timedelta(hours=max(floor, found['window_hours']))).isoformat()
                items.append({key: found[key] for key in ('subject_id', 'watch_id', 'listing_id', 'watch_title',
                                                          'kind', 'principal_minor', 'received_at')}
                             | {'role': role, 'closing_at': closes,
                                'organization_id': found['organization_id']
                                if role == 'seller' else None})
        return {'items': items, 'next_offset': offset + PAGE if len(rows) > PAGE else None}
    return await guarded(run())


@router.get('/internal/v1/disputes/{subject_id}/source')
async def dispute_source(subject_id: UUID, request: Request, actor=Depends(principal)):
    async def run():
        async with unit_of_work(request.app.state.pool) as tx:
            order = await tx.fetchrow('SELECT * FROM l08_orders WHERE id=$1', subject_id)
            if order is None:
                raise Refused(404, 'not_found')
            return await source(request, tx, order, actor)
    return await guarded(run())


def checked(binding, subject_id, actor):
    """The binding must be exactly what Trust hashed, for this order and this caller."""
    if not isinstance(binding, dict) or set(binding) != set(BINDING) | {'binding_hash'}:
        raise Refused(422, 'binding_invalid')
    if digest({key: binding[key] for key in BINDING}) != binding['binding_hash']:
        raise Refused(422, 'binding_invalid')
    if binding['subject_id'] != str(subject_id) or binding['action'] not in ('open', 'refund', 'release'):
        raise Refused(422, 'binding_invalid')
    fin = binding['financial_operation_id']
    if not isinstance(fin, str) or not 8 <= len(fin) <= 160:
        raise Refused(422, 'binding_invalid')
    if binding['actor_id'] != str(actor.actor.subject_id):
        raise Refused(403, 'scope_denied')
    return binding


async def record(tx, order_id, binding, state, reason):
    await tx.execute(
        'INSERT INTO l13_dispute_applications(financial_operation_id,order_id,action,binding_hash,actor_id,state,reason)'
        ' VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (financial_operation_id) DO UPDATE'
        ' SET state=EXCLUDED.state, reason=EXCLUDED.reason, updated_at=clock_timestamp()',
        binding['financial_operation_id'], order_id, binding['action'], binding['binding_hash'],
        UUID(binding['actor_id']), state, reason)
    return {'financial_operation_id': binding['financial_operation_id'], 'binding_hash': binding['binding_hash'],
            'state': state}


def stale(binding, current):
    pairs = (('watch_id', 'watch_id'), ('buyer_id', 'buyer_id'), ('seller_id', 'seller_id'),
             ('organization_id', 'organization_id'), ('sale_kind', 'kind'), ('quote_id', 'quote_id'),
             ('quote_revision', 'quote_revision'), ('policy_revision', 'policy_revision'),
             ('principal_minor', 'principal_minor'), ('buyer_fee_minor', 'buyer_fee_minor'),
             ('business_fee_minor', 'business_fee_minor'), ('recipient_id', 'recipient_id'),
             ('receipt_id', 'receipt_id'), ('source_revision', 'revision'), ('payment_revision', 'payment_revision'))
    return any(binding[mine] != current[theirs] for mine, theirs in pairs)


async def refund_outcome(tx, order_id, fin):
    """The money step that pays a reserved refund, matched by the dispute's financial operation id."""
    return await tx.fetchval(
        "SELECT state FROM l13_money_operations WHERE order_id=$1 AND kind='refund'"
        " AND request->'dispute'->>'financial_operation_id'=$2 ORDER BY created_at DESC LIMIT 1", order_id, fin)


async def apply_open(tx, order, binding, current, role):
    if role not in ('buyer', 'seller', 'responder'):
        return await record(tx, order['id'], binding, 'denied', 'not_a_party')
    release = await tx.fetchval(
        "SELECT state FROM l13_money_operations WHERE order_id=$1 AND kind='release' AND state<>'declined'"
        " ORDER BY created_at DESC LIMIT 1", order['id'])
    if release == 'pending':
        # The payout is already moving; Trust keeps the case pending and asks again.
        return {'financial_operation_id': binding['financial_operation_id'],
                'binding_hash': binding['binding_hash'], 'state': 'pending'}
    if release == 'confirmed':
        return await record(tx, order['id'], binding, 'denied', 'payout_released')
    if not current['paid_held'] or current['received_at'] is None:
        return await record(tx, order['id'], binding, 'denied', 'not_held')
    if await dispute_hold(tx, order['id']) is not None:
        return await record(tx, order['id'], binding, 'denied', 'already_disputed')
    await tx.execute('INSERT INTO l13_dispute_holds(order_id,subject_id,hold_operation_id,state) VALUES($1,$2,$3,$4)',
                     order['id'], binding['subject_id'], binding['financial_operation_id'], 'held')
    return await record(tx, order['id'], binding, 'confirmed', 'held')


async def apply_decision(tx, order, binding, actor, role):
    me = actor.actor.subject_id
    if role != 'reviewer' or binding['reviewer_id'] != str(me):
        return await record(tx, order['id'], binding, 'denied', 'not_the_reviewer')
    hold = await dispute_hold(tx, order['id'])
    if hold is None or hold['hold_operation_id'] != binding['hold_operation_id'] or hold['state'] != 'held':
        return await record(tx, order['id'], binding, 'denied', 'hold_not_open')
    if binding['action'] == 'release':
        if binding['amount_minor']:
            return await record(tx, order['id'], binding, 'denied', 'invalid_amount')
        await tx.execute("UPDATE l13_dispute_holds SET state='released',reviewer_id=$2,revision=revision+1,"
                         'updated_at=clock_timestamp() WHERE order_id=$1', order['id'], me)
        return await record(tx, order['id'], binding, 'confirmed', 'released')
    amount = binding['amount_minor']
    if type(amount) is not int or not 0 < amount <= binding['principal_minor']:
        return await record(tx, order['id'], binding, 'denied', 'invalid_amount')
    # The watch price only: the buyer fee and the business fee are never refunded by a dispute.
    await tx.execute("UPDATE l13_dispute_holds SET state='refund_reserved',reviewer_id=$2,permitted_minor=$3,"
                     'revision=revision+1,updated_at=clock_timestamp() WHERE order_id=$1', order['id'], me, amount)
    return await record(tx, order['id'], binding, 'pending', 'refund_reserved')


async def settle_refund(tx, order, binding):
    """A reserved refund stays pending until its money step confirms or declines."""
    outcome = await refund_outcome(tx, order['id'], binding['financial_operation_id'])
    if outcome == 'confirmed':
        await tx.execute("UPDATE l13_dispute_holds SET state='refunded',revision=revision+1,"
                         "updated_at=clock_timestamp() WHERE order_id=$1 AND state='refund_reserved'", order['id'])
        return await record(tx, order['id'], binding, 'confirmed', 'refunded')
    if outcome == 'declined':
        await tx.execute("UPDATE l13_dispute_holds SET state='held',permitted_minor=0,revision=revision+1,"
                         "updated_at=clock_timestamp() WHERE order_id=$1 AND state='refund_reserved'", order['id'])
        return await record(tx, order['id'], binding, 'denied', 'refund_declined')
    return {'financial_operation_id': binding['financial_operation_id'], 'binding_hash': binding['binding_hash'],
            'state': 'pending'}


@router.post('/internal/v1/disputes/{subject_id}/apply')
async def apply(subject_id: UUID, request: Request, binding: dict = Body(...), actor=Depends(principal)):
    async def run():
        found = checked(binding, subject_id, actor)
        # One financial operation id is bound once, even when two orders send it at the same moment.
        lock = 'l13-dispute:' + found['financial_operation_id']
        async with unit_of_work(request.app.state.pool, lock_key=lock) as tx:
            if not await holds_ready(tx):
                raise Refused(503, 'holds_unavailable')
            order = await lock_order(tx, subject_id)
            prior = await tx.fetchrow('SELECT * FROM l13_dispute_applications WHERE financial_operation_id=$1',
                                      found['financial_operation_id'])
            if prior is not None:
                if prior['binding_hash'] != found['binding_hash'] or prior['order_id'] != order['id']:
                    raise Refused(409, 'operation_conflict')
                if prior['state'] == 'pending' and prior['action'] == 'refund':
                    return await settle_refund(tx, order, found)
                return {'financial_operation_id': prior['financial_operation_id'],
                        'binding_hash': prior['binding_hash'], 'state': prior['state']}
            current = await source(request, tx, order, actor)
            role = role_of(actor, order)
            if stale(found, current):
                return await record(tx, order['id'], found, 'denied', 'stale_source')
            if found['action'] == 'open':
                return await apply_open(tx, order, found, current, role)
            return await apply_decision(tx, order, found, actor, role)
    return await guarded(run())
