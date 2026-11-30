"""Retain the buyer's exact delivery selection against the accepted listing."""

import asyncio
from uuid import UUID

from bt_runtime.app.db import unit_of_work
from bt_contracts.orders.releases.v1 import Context
from bt_runtime.principal import require_scope
from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse

from service_app.current_sources import qualify_sale
from service_app.locked_facts import locked_facts
from service_app.orders_dependencies import principal
from service_app.orders_kernel import decoded, lock_order
from service_app.request_body import command_body
from service_app.sale_delivery_terms import DeliveryTerms, ExpertDestination, Listing
from .native import refuse

router = APIRouter()


def buyer_scope(actor, order):
    if (actor.actor.organization_id is not None or 'buyer' not in actor.roles
            or actor.actor.subject_id != order['buyer_id'] or order['order_kind'] != 'sale'):
        raise refuse('delivery_terms_denied', 403)


@router.post('/v1/private-inspection-intake-destinations')
async def declare_expert_intake(request: Request, actor=Depends(principal), idempotency_key: str=Header(default='')):
    body = await command_body(request,ExpertDestination)
    user,org = actor.actor.subject_id,actor.actor.organization_id
    if idempotency_key!=str(body.operation_id):
        raise refuse('operation_key_mismatch',422)
    if org is None:
        raise refuse('expert_destination_denied',403)
    require_scope(actor,'custody.expert.receive',org)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx,body.order_id)
            if order['order_kind']!='sale' or order['watch_id']!=body.watch_id:
                raise PermissionError('expert_destination_denied')
            local = await locked_facts(tx,order)
            port = getattr(request.app.state,'inspection_assignment',None)
            if port is None:
                raise ConnectionError('expert_destination_unavailable')
            scope = await qualify_sale(port,tx,Context(actor_id=user,organization_id=org),local,'custody_current',
                                       session_id=actor.actor.session_id)
            if local['seller_kind']!='private' or scope.expert_id!=user or scope.assignment_revision!=body.assignment_revision:
                raise PermissionError('expert_destination_denied')
            saved = await tx.fetchrow('''SELECT operation_id,expert_id,address FROM l24_expert_intake_destinations
                WHERE order_id=$1 AND assignment_revision=$2''',body.order_id,body.assignment_revision)
            if saved is not None:
                if (saved['operation_id'],saved['expert_id'],saved['address'])!=(body.operation_id,user,body.address):
                    raise refuse('operation_conflict',409)
            elif (not local['commitment_current'] or local['original_expert_receipt'] is not None or not await tx.fetchval(
                    '''INSERT INTO l24_expert_intake_destinations VALUES($1,$2,$3,$4,$5,$6)
                       ON CONFLICT DO NOTHING RETURNING operation_id''',body.order_id,body.watch_id,user,
                    body.assignment_revision,body.operation_id,body.address)):
                raise refuse('expert_destination_changed',409)
            return JSONResponse({'order_id':str(body.order_id),'operation_id':str(body.operation_id),
                                 'assignment_revision':body.assignment_revision,'state':'recorded'},headers={'Cache-Control':'no-store'})
    except PermissionError:
        raise refuse('expert_destination_denied',403) from None
    except (ConnectionError,TimeoutError,ValueError):
        raise refuse('expert_destination_unavailable',503) from None


@router.get('/v1/sale-delivery-terms/{order_id}')
async def read(order_id: UUID, request: Request, actor=Depends(principal)):
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, order_id)
            buyer_scope(actor, order)
            prior = await tx.fetchrow('SELECT command,source_revision FROM l24_sale_delivery_terms WHERE order_id=$1', order_id)
            if prior is not None:
                return JSONResponse({'state':'accepted','order_id':str(order_id), 'source_revision':prior['source_revision'],
                                     'terms': decoded(prior['command'])}, headers={'Cache-Control':'no-store'})
            if not order.get('delivery_terms_required'):
                return JSONResponse({'state':'not_required','order_id':str(order_id),'terms':None},headers={'Cache-Control':'no-store'})
            facts = await locked_facts(tx, order)
            revision = await tx.fetchval('SELECT listing_revision FROM l13_order_quotes WHERE order_id=$1', order_id)
            terms = {'order_id':order_id,'watch_id':facts['watch_id'],'listing_id':order['listing_id'],
                     'listing_revision':revision,'quote_id':facts['quote_id'],'quote_revision':facts['quote_revision'],
                     'policy_revision':facts['policy_revision'],'authorized_recipient':order['buyer_id'],
                     'accepted_window_hours':72 if facts['seller_kind']=='private' else 168}
            available = (facts['commitment_current'] and facts['custody'] is None and order['state'] in (
                'awaiting_notification','awaiting_payment','payment_unknown') and facts['payment_operation_id'] is None)
            return JSONResponse({'state':'required' if available else 'unavailable','order_id':str(order_id),
                'terms': {key:str(value) if isinstance(value,UUID) else value for key,value in terms.items()} if available else None},
                headers={'Cache-Control':'no-store'})
    except (ConnectionError, TimeoutError, ValueError):
        raise refuse('delivery_terms_unavailable', 503) from None


@router.post('/v1/sale-delivery-terms')
async def accept(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    body = await command_body(request, DeliveryTerms)
    if idempotency_key != str(body.operation_id):
        raise refuse('operation_key_mismatch', 422)
    buyer = actor.actor.subject_id
    if actor.actor.organization_id is not None or 'buyer' not in actor.roles or body.authorized_recipient != buyer:
        raise refuse('delivery_terms_denied', 403)
    submitted = body.model_dump(mode='json')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, body.order_id)
            buyer_scope(actor, order)
            prior = await tx.fetchrow('SELECT * FROM l24_sale_delivery_terms WHERE order_id=$1', body.order_id)
            if prior:
                if decoded(prior['command']) != submitted:
                    raise refuse('operation_conflict', 409)
                revision = prior['source_revision']
            else:
                facts = await locked_facts(tx, order)
                quote_listing_revision = await tx.fetchval('SELECT listing_revision FROM l13_order_quotes WHERE order_id=$1', body.order_id)
                if ((body.watch_id, body.listing_id, body.listing_revision, body.quote_id, body.quote_revision, body.policy_revision) != (
                        facts['watch_id'], order['listing_id'], quote_listing_revision, facts['quote_id'], facts['quote_revision'], facts['policy_revision'])
                        or not facts['commitment_current'] or facts['custody'] is not None
                        or order['state'] not in ('awaiting_notification','awaiting_payment','payment_unknown')
                        or facts['payment_operation_id'] is not None
                        or body.accepted_window_hours != (72 if facts['seller_kind'] == 'private' else 168)):
                    raise refuse('delivery_terms_changed', 409)
                port = getattr(request.app.state, 'sale_custody_terms', None)
                if port is None:
                    raise ConnectionError('delivery_terms_unavailable')
                claim = {'listing_id': body.listing_id, 'watch_id': body.watch_id, 'revision': body.listing_revision}
                binding = {'listing': claim, 'purpose': 'retain_delivery_terms'}
                value = await port.read('sale_listing_claim', Listing, tx, binding, binding=binding)
                if (value.listing_id,value.watch_id,value.revision) != (body.listing_id,body.watch_id,body.listing_revision):
                    raise ConnectionError('accepted_listing_changed')
                revision = await tx.fetchval('''INSERT INTO l24_sale_delivery_terms VALUES($1,$2,$3,1,$4::jsonb,$5::jsonb)
                    ON CONFLICT DO NOTHING RETURNING source_revision''', body.order_id, body.operation_id,
                    buyer, body.model_dump_json(), value.model_dump_json())
                if revision is None:
                    raise refuse('operation_conflict', 409)
            return JSONResponse({'operation_id': str(body.operation_id), 'order_id': str(body.order_id),
                'source_revision': revision, 'state': 'accepted'}, headers={'Cache-Control':'no-store'})
    except PermissionError:
        raise refuse('delivery_terms_denied', 403) from None
    except (ConnectionError, TimeoutError, ValueError):
        raise refuse('delivery_terms_unavailable', 503) from None
