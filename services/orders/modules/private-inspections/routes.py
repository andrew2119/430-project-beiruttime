"""Orders answers Trust inspection for the signed-in assigned expert only.

Custody owns the assignment and the expert's receipt; this module only reads them through the
custody module's own functions, and a missing read is unavailable, never a pass.
Money comes from the retained exact quote. Decision 306 = 1: the 5% commission only, the
return trip is 0, and the return waits for support until a collection is confirmed.
"""
import importlib.util
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.orders_dependencies import principal
from service_app.orders_kernel import decoded, lock_order, paid_fact

PERFORM = 'private-inspection.perform'
VALID = timedelta(minutes=2)
PAGE = 50
CUSTODY = Path(__file__).resolve().parent.parent / 'custody' / 'received.py'
NO_STORE = {'Cache-Control': 'no-store'}

router = APIRouter(tags=['private-inspections-orders'])


class Refused(Exception):
    def __init__(self, status, code):
        self.status, self.code = status, code
        super().__init__(code)


def answer(body):
    return JSONResponse(body, headers=NO_STORE)


def refused(error):
    return JSONResponse({'error': {'code': error.code, 'message': error.code}}, status_code=error.status,
                        headers=NO_STORE)


def custody_reads():
    """Load the custody module's reads by path; absent or partial custody is unavailable."""
    name = 'orders_private_inspection_custody_reads'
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
    if not all(callable(getattr(module, read, None)) for read in ('expert_custody', 'expert_assignments')):
        return None
    return module


def reads(request):
    found = getattr(request.app.state, 'private_inspection_custody', None) or custody_reads()
    if found is None:
        raise Refused(503, 'custody_unavailable')
    return found


def expert(actor):
    # Trust checks the same permission; Orders refuses on its own so no other session reads custody.
    if PERFORM not in actor.permissions:
        raise Refused(403, 'scope_denied')
    return actor.actor.subject_id


def iso(value):
    if not isinstance(value, datetime) or value.utcoffset() != timedelta(0):
        raise Refused(503, 'custody_unavailable')
    return value.astimezone(timezone.utc).isoformat()


def uid(value):
    return str(UUID(str(value)))


async def assignment_for(tx, custody, subject_id, me):
    found = await custody.expert_custody(tx, subject_id)
    if found is None:
        raise Refused(404, 'not_found')
    if UUID(str(found['expert_id'])) != me:
        raise Refused(403, 'scope_denied')
    return found


async def payment(tx, order):
    """The confirmed simulated payment, under the order lock; anything else is not paid and held."""
    attempt = await tx.fetchrow(
        "SELECT id FROM l13_payment_attempts WHERE order_id=$1 AND state IN ('confirmed','held')"
        " ORDER BY created_at DESC,id LIMIT 1", order['id'])
    moved = await tx.fetchval(
        "SELECT 1 FROM l13_money_operations WHERE order_id=$1 AND kind IN ('refund','release') AND state<>'declined'",
        order['id'])
    review = await tx.fetchval('SELECT 1 FROM l13_money_reconciliations WHERE order_id=$1', order['id'])
    if order['state'] == 'paid_held' and attempt and not moved and not review:
        return 'paid_held', attempt['id']
    if order['state'] in {'payment_unknown', 'paid_held'} or attempt:
        return 'pending', attempt['id'] if attempt else None
    return 'unpaid', None


def money(fact):
    retained = fact.get('retained_economics')
    snapshot = fact.get('snapshot')
    if retained is None or retained.get('order_kind') != 'sale':
        raise Refused(409, 'retained_economics_required')
    policy = decoded(snapshot).get('policy_revision') if snapshot is not None else None
    if type(policy) is not int or policy < 1:
        raise Refused(409, 'retained_economics_required')
    return retained, policy


async def source(tx, custody, subject_id, me, now):
    held = await assignment_for(tx, custody, subject_id, me)
    order = await lock_order(tx, UUID(str(held['order_id'])))
    # Read again under the order lock so the assignment and receipt share one revision.
    held = await assignment_for(tx, custody, subject_id, me)
    if held.get('receipt_id') is None:
        raise Refused(409, 'custody_required')
    watch = await tx.fetchrow('SELECT * FROM l08_watches WHERE id=$1', order['watch_id'])
    fact = await paid_fact(tx, order['id'], version=2)
    fact['snapshot'] = await tx.fetchval('SELECT snapshot FROM l13_order_quotes WHERE order_id=$1', order['id'])
    retained, policy = money(fact)
    state, attempt = await payment(tx, order)
    if attempt is None or fact.get('quote_revision') is None:
        raise Refused(409, 'payment_required')
    financial = order['revision'] + (order.get('financial_revision') or 0)
    return_fee = retained.get('return_fee_minor')
    return {
        'subject_id': uid(held['subject_id']), 'order_id': uid(order['id']), 'watch_id': uid(order['watch_id']),
        'watch_revision': watch['revision'], 'assignment_revision': held['revision'],
        'quote_id': uid(order['quote_id']), 'quote_revision': int(fact['quote_revision']),
        'policy_revision': policy, 'source_revision': financial + held['revision'],
        'seller_id': uid(order['seller_id']), 'buyer_id': uid(order['buyer_id']), 'expert_id': uid(held['expert_id']),
        'seller_kind': fact['seller_type'],
        'commitment_current': state == 'paid_held' and watch['status'] != 'available',
        'payment_state': state, 'payment_operation_id': uid(attempt), 'payment_revision': financial,
        'custody_receipt_id': uid(held['receipt_id']), 'custody_watch_revision': held['watch_revision'],
        'custody_to_actor': uid(held['holder_id']), 'authorized_recipient': uid(held['recipient_id']),
        'received_at': iso(held['received_at']),
        'custody_current': UUID(str(held['holder_id'])) == me,
        'incident_open': bool(held.get('problem_open')),
        'currency': retained['currency'], 'price_minor': retained['price_minor'],
        'buyer_fee_minor': retained['buyer_fee_minor'],
        'seller_commission_minor': retained['seller_commission_minor'],
        # Decision 306 = 1: the return trip is 0. A sale quote discloses no return line, so there is
        # nothing else for the seller to accept; any other amount stays refused.
        'return_trip_minor': return_fee or 0, 'return_line_accepted': return_fee in (None, 0),
        # Orders stores no saved seller method yet, so no collection can bind one.
        'saved_simulated_method_id': None,
        'checked_at': now.isoformat(), 'valid_until': (now + VALID).isoformat(),
    }


async def guarded(call):
    try:
        return answer(await call)
    except Refused as error:
        return refused(error)
    except PublicError as error:
        status = getattr(error, 'status', 503)
        return refused(Refused(409 if status == 409 else 404 if status == 404 else 503, 'source_unavailable'))
    except (KeyError, TypeError, ValueError):
        return refused(Refused(503, 'source_unavailable'))


@router.get('/internal/v1/private-inspections/assigned')
async def assigned(request: Request, offset: int = Query(0, ge=0, le=100_000), actor=Depends(principal)):
    async def run():
        me = expert(actor)
        custody = reads(request)
        async with request.app.state.pool.acquire(timeout=2) as tx:
            rows = list(await custody.expert_assignments(tx, me, offset) or [])
            listings = {str(found['id']): uid(found['listing_id']) for found in await tx.fetch(
                'SELECT id,listing_id FROM l08_watches WHERE id=ANY($1::uuid[])',
                [UUID(str(row['watch_id'])) for row in rows[:PAGE]])}
        items = [{'subject_id': uid(row['subject_id']), 'order_id': uid(row['order_id']),
                  'watch_id': uid(row['watch_id']), 'listing_id': listings.get(uid(row['watch_id'])), 'watch_title': None,
                  'custody_state': row['custody_state'], 'assigned_at': iso(row['assigned_at'])}
                 # A watch that has left the expert has no custody state and is not listed.
                 for row in rows[:PAGE] if row.get('custody_state') is not None]
        return {'items': items, 'next_offset': offset + PAGE if len(rows) >= PAGE else None}
    return await guarded(run())


@router.get('/internal/v1/private-inspections/collections/{operation_id}')
async def collection(operation_id: UUID, request: Request, actor=Depends(principal)):
    async def run():
        me = expert(actor)
        custody = reads(request)
        now = datetime.now(timezone.utc)
        async with unit_of_work(request.app.state.pool) as tx:
            row = await tx.fetchrow(
                "SELECT * FROM l13_money_operations WHERE id=$1 AND kind='failed_authentication'", operation_id)
            inspection = (decoded(row['request']) or {}).get('inspection') if row else None
            if not isinstance(inspection, dict):
                # No collection has started; Trust keeps the return with support (306 = 1).
                raise Refused(404, 'not_found')
            await assignment_for(tx, custody, UUID(str(inspection['subject_id'])), me)
            method = (decoded(row['request']).get('method') or {}).get('id')
            return {
                'operation_id': uid(row['id']), 'watch_id': uid(inspection['watch_id']),
                'watch_revision': inspection['watch_revision'], 'source_revision': inspection['source_revision'],
                # The bindings the collection was started under, never today's custody row.
                'result_revision': inspection['result_revision'],
                'assignment_revision': inspection['assignment_revision'],
                'custody_receipt_id': uid(inspection['custody_receipt_id']),
                'subject_id': uid(inspection['subject_id']),
                'seller_id': uid(inspection['seller_id']), 'method_id': uid(method), 'currency': 'USD',
                'amount_minor': row['amount_minor'],
                'state': row['state'] if row['state'] in {'pending', 'confirmed', 'declined'} else 'unknown',
                'custody_instruction_id': inspection.get('custody_instruction_id'),
                'checked_at': now.isoformat(), 'valid_until': (now + VALID).isoformat(),
            }
    return await guarded(run())


@router.get('/internal/v1/private-inspections/{subject_id}/source')
async def inspection_source(subject_id: UUID, request: Request, actor=Depends(principal)):
    async def run():
        me = expert(actor)
        custody = reads(request)
        async with unit_of_work(request.app.state.pool) as tx:
            return await source(tx, custody, subject_id, me, datetime.now(timezone.utc))
    return await guarded(run())
