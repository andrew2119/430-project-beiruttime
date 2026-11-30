"""Buyer acceptance and private native customization return terms."""

import asyncio
import json
from uuid import UUID

from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Depends, Header, Request

from service_app.customization_return import Acceptance, collection_site, current_return
from service_app.orders_dependencies import principal, service
from service_app.orders_kernel import decoded, lock_order, lock_watch
from service_app.request_body import command_body
from .assessment import require_buyer
from .native import refuse
from .assessment_fee_link import private

router = APIRouter()


@router.post('/v1/customization-job-return-terms')
async def accept(request: Request, actor=Depends(principal), idempotency_key: str=Header(default='')):
    body = await command_body(request,Acceptance)
    require_buyer(actor)
    if actor.actor.subject_id!=body.buyer_id or body.terms.recipient_id!=body.buyer_id:
        raise refuse('customization_terms_denied',403)
    if idempotency_key!=body.operation_key:
        raise refuse('operation_key_mismatch',422)
    exact = body.model_dump(mode='json')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool,
                lock_key=f'customization-terms:{body.buyer_id}:{body.operation_key}') as tx:
            prior = await tx.fetchval('''SELECT command FROM l24_customization_return_acceptances
                WHERE buyer_id=$1 AND operation_key=$2''',body.buyer_id,body.operation_key)
            if prior is None:
                site = None
                if body.terms.mode=='collect':
                    ports = getattr(request.app.state,'catalog_job_authority',None)
                    site = await collection_site(tx,getattr(ports,'transport',None),body)
                inserted = await tx.fetchval('''INSERT INTO l24_customization_return_acceptances
                    SELECT $1,$2,$3,$4::jsonb,$5::jsonb WHERE NOT EXISTS(SELECT 1 FROM l08_orders WHERE id=$3)
                    ON CONFLICT DO NOTHING RETURNING order_id''',body.buyer_id,body.operation_key,body.order_id,
                    body.model_dump_json(),json.dumps(site) if site is not None else None)
                if inserted is None:
                    raise refuse('customization_terms_unavailable',409)
            elif decoded(prior)!=exact:
                raise refuse('operation_conflict',409)
        return private({'schema_version':1,'state':'accepted',**exact})
    except PermissionError:
        raise refuse('customization_collection_site_changed',409) from None
    except (ConnectionError,TimeoutError,ValueError):
        raise refuse('customization_collection_site_unavailable',503) from None


@router.get('/internal/v1/customization-job-return-terms/{order_id}')
async def current(order_id: UUID, organization_id: UUID, watch_id: UUID, request: Request):
    service(request,'service-operations')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx,order_id)
            if (order['organization_id'],order['watch_id'])!=(organization_id,watch_id):
                raise refuse('customization_terms_unavailable',404)
            await lock_watch(tx,watch_id)
            result = await current_return(tx,order_id)
            if result is None:
                raise ConnectionError('customization_terms_unavailable')
            return private({'delivery_terms':result[0],'custody_anchor':result[1]})
    except (ConnectionError,TimeoutError,ValueError,KeyError):
        raise refuse('customization_terms_unavailable',503) from None
