"""Complete the returned assessment through its original Orders journal."""

import asyncio
from pathlib import Path
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from bt_contracts.orders.journal.v2 import AcceptedMoney
from bt_contracts.orders.journal.v3 import Movement, MovementCallback, ReleaseAmounts
from bt_contracts.orders.payments.signatures import sign
from bt_contracts.orders.releases.v1 import Context
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from service_app.assessment_return import current_fee, fee_view, handback_projection
from service_app.orders_dependencies import principal, service
from service_app.orders_kernel import decoded, lock_order
from service_app.request_body import command_body
from .native import refuse
from .assessment import require_buyer

router = APIRouter()
module = Module(id='L13.journal', root=Path(__file__).resolve().parents[1] / 'journal', routes=(),
                migrations=(), authorization=None, fixtures={}, hooks={}, workers=())
reserve = module.load('movements.py:reserve')
settle = module.load('movements.py:settle')
recover_release = module.load('movements.py:recover_release')


class SavedRoute(Contract):
    assessment_order_id: UUID
    route: Literal['card','whish','omt']


def private(value):
    return JSONResponse(value, headers={'Cache-Control':'no-store'})


@router.post('/v1/maintenance-assessment-payment-method')
async def save(request: Request, actor=Depends(principal)):
    require_buyer(actor)
    body = await command_body(request, SavedRoute)
    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, body.assessment_order_id)
        require_buyer(actor, order)
        if not await tx.fetchval('SELECT 1 FROM l24_maintenance_assessments WHERE order_id=$1', order['id']):
            raise refuse('assessment_unknown', 404)
        await tx.execute('''INSERT INTO l24_saved_assessment_payment_routes VALUES($1,$2,$3)
           ON CONFLICT(buyer_id) DO UPDATE SET route=EXCLUDED.route,source_order_id=EXCLUDED.source_order_id''',
            actor.actor.subject_id, body.route, order['id'])
        return private({'route':body.route,'simulated':True})


@router.get('/v1/maintenance-assessments/{order_id}/fee')
async def current(order_id: UUID, request: Request, actor=Depends(principal)):
    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, order_id)
        require_buyer(actor, order)
        row = await current_fee(tx, order_id)
        if row is None:
            raise refuse('assessment_fee_unknown', 404)
        route = await tx.fetchval('SELECT route FROM l24_saved_assessment_payment_routes WHERE buyer_id=$1',order['buyer_id'])
        return private(fee_view(row) | {'order_revision':order['revision'],'quote_id':str(row['quote_id']),
                                       'quote_revision':row['quote_revision'],'saved_route':route})


@router.get('/internal/v1/maintenance-unrepaired-return/{order_id}')
async def return_status(order_id: UUID, request: Request):
    service(request, 'service-operations')
    async with unit_of_work(request.app.state.pool) as tx:
        order = await lock_order(tx, order_id)
        row = await handback_projection(tx,order)
        if row is None:
            raise refuse('unrepaired_handback_unknown',404)
        return private(row)


@router.post('/v1/maintenance-assessments/{order_id}/fee-settlement')
async def settlement(order_id: UUID, request: Request, actor=Depends(principal)):
    app = request.app.state
    recipient_provider = getattr(app, 'release_current_provider', None)
    reader = getattr(app, 'money_policy_reader', None)
    if reader is None or recipient_provider is None:
        raise refuse('assessment_fee_settlement_unavailable', 503)
    try:
        async with asyncio.timeout(4), unit_of_work(app.pool) as tx:
            order = await lock_order(tx, order_id)
            fee = await current_fee(tx, order_id)
            user = actor.actor.subject_id
            if (fee is None or user != fee['recovery_operator_id']
                    or actor.actor.organization_id not in (None,order['organization_id'])):
                raise PermissionError('assessment_fee_settlement_denied')
            context = Context(actor_id=user, organization_id=order['organization_id'])
            if fee['release_binding'] is not None:
                movement = Movement.model_validate(decoded(fee['release_binding']))
                await reader(tx, movement, 'service-operations')
            else:
                if fee_view(fee)['state'] != 'collected_held':
                    raise refuse('assessment_collection_required', 409)
                saved = await recipient_provider.payout_recipient(tx, context, order_id)
                if saved is None:
                    raise refuse('payout_recipient_required', 409)
                money = AcceptedMoney.model_validate({name: value for name,value in decoded(fee['snapshot']).items()
                                                      if name in AcceptedMoney.model_fields})
                mid = uuid5(NAMESPACE_URL, f'orders/assessment-fee-settlement/{order_id}')
                movement = Movement(operation_id=mid, order_id=order_id, watch_id=order['watch_id'], actor_id=user,
                    organization_id=order['organization_id'], expected_revision=order['revision'], quote_id=fee['quote_id'],
                    quote_revision=fee['quote_revision'], source_id=fee['handback_id'], source_revision=1, kind='release',
                    amount_minor=money.payable_minor, recipient_id=saved.owner_id, destination=saved,
                    release_amounts=ReleaseAmounts(gross_minor=money.payable_minor,business_fee_minor=money.seller_commission_minor,
                        buyer_fee_minor=0,shipping_minor=0,tax_minor=0,transfer_minor=money.seller_net_minor))
                await tx.execute('''UPDATE l24_assessment_fee_closures SET release_operation_id=$2,release_binding=$3::jsonb
                    WHERE assessment_order_id=$1''', order_id, mid, movement.model_dump_json())
                await reserve(tx, movement, reader, request_id=request.state.request_id, producer='service-operations')
                await recipient_provider.bind_transfer(tx, context, movement)
        async with asyncio.timeout(3), unit_of_work(app.pool) as tx:
            callback = MovementCallback(event_id=uuid5(NAMESPACE_URL, f'orders/assessment-fee-confirmed/{movement.operation_id}'),
                                        request=movement, outcome='confirmed', sequence=1)
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                             'l13-money-event:'+str(callback.event_id))
            order = await lock_order(tx,order_id)
            if await tx.fetchval('SELECT 1 FROM l13_money_callbacks WHERE event_id=$1',callback.event_id):
                await recover_release(tx,movement,order,actor_id=movement.actor_id,reader=reader,
                    release_guard=None,request_id=request.state.request_id)
            else:
                raw = callback.model_dump_json().encode()
                await settle(tx, raw, sign(raw), request.state.request_id, reader=reader)
            return private(fee_view(await current_fee(tx, order_id)))
    except PermissionError:
        raise refuse('assessment_fee_settlement_denied', 403) from None
    except (ConnectionError, TimeoutError, ValueError):
        raise refuse('assessment_fee_settlement_unavailable', 503) from None
