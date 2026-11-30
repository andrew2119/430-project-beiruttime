"""Retain a seller's exclusive base-watch commitment and deliver its binding."""

import asyncio
import json
from typing import Literal
from uuid import UUID

from bt_bulkheads import Unavailable
from bt_contracts.catalog.request_drafts.bindings import CurrentBinding, WatchBinding
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import require_scope
from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import JSONResponse
from pydantic import Field, StrictInt

from service_app.consent_scope import require_consent_scope
from service_app.customization_return import SellerBaseObservation
from service_app.marketplace_admission import require_admission
from service_app.orders_dependencies import principal, require_marketplace_activity, service
from service_app.orders_kernel import decoded, lock_watch
from service_app.request_body import command_body
from service_app.seller_base import matches_watch
from .native import ROOT, catalog_client, catalog_request, refuse

router = APIRouter()


class Reserve(Contract):
    operation_id: UUID
    request_id: UUID
    request_revision: StrictInt = Field(ge=1, lt=2**31)
    binding_revision: StrictInt = Field(ge=0, lt=2**31-1)
    buyer_id: UUID
    brand_id: UUID
    watch_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    physical_condition: SellerBaseObservation | None = None


def private(value):
    return JSONResponse(value, headers={'Cache-Control': 'no-store'})


def seller_access(actor, watch):
    if watch['organization_id'] is None:
        if actor.actor.organization_id is not None or watch['seller_id'] != actor.actor.subject_id:
            raise PermissionError('seller_base_scope_denied')
    else:
        require_scope(actor, 'business.stock.write', watch['organization_id'])


@router.post('/v1/customization-seller-bases/reserve')
async def reserve(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    body = await command_body(request, Reserve)
    if idempotency_key != str(body.operation_id):
        raise refuse('operation_key_mismatch', 422)
    absent = {'physical_condition'} if body.physical_condition is None else set()
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool,
            lock_key='owned-watch-request:' + str(body.request_id)) as tx:
            watch = await lock_watch(tx, body.watch_id)
            seller_access(actor, watch)
            if body.physical_condition is not None and body.physical_condition.custodian_id!=actor.actor.subject_id:
                raise PermissionError('seller_base_custody_denied')
            previous = await tx.fetchrow('SELECT * FROM l24_customization_seller_bases WHERE operation_id=$1', body.operation_id)
            if previous:
                if (previous['seller_actor_id'] != actor.actor.subject_id
                        or decoded(previous['request']) != body.model_dump(mode='json',exclude=absent)):
                    raise refuse('operation_conflict', 409)
                return private({'operation_id': str(body.operation_id), 'state':
                    'denied' if previous['rejected'] else 'bound' if previous['catalog_ack'] is not None else 'pending'})
            require_marketplace_activity(actor)
            if (watch['status'], watch['sale_mode'], watch['revision']) != ('available', 'seller_base', body.watch_revision):
                raise refuse('seller_base_not_available', 409)
            if body.buyer_id in (watch['seller_id'], actor.actor.subject_id):
                raise PermissionError('seller_base_scope_denied')
            await require_consent_scope(tx, body.request_id, body.request_revision, body.buyer_id, body.brand_id)
            await require_admission(tx, request, actor)
            ports = getattr(request.app.state, 'catalog_job_authority', None)
            if ports is None:
                raise ConnectionError('seller_base_authority_unavailable')
            allowed = await ports.transport.request_fence(tx, 'catalog', '/internal/v1/customization-seller-base/hold',
                {'command': body.model_dump(exclude={'physical_condition'}), 'listing_id': watch['listing_id'],
                 'listing_revision': watch['listing_revision'],
                 'seller_id': watch['seller_id'], 'seller_organization_id': watch['organization_id']})
            if allowed is not True:
                raise PermissionError('seller_base_scope_denied')
            source_revision = await tx.fetchval('''SELECT GREATEST(
                COALESCE((SELECT max(source_revision) FROM l24_customization_seller_bases WHERE request_id=$1),0),
                COALESCE((SELECT max(source_revision) FROM l24_owned_watch_operations WHERE request_id=$1),0))+1''', body.request_id)
            command = WatchBinding(operation_id=body.operation_id, source_revision=source_revision,
                expected_binding_revision=body.binding_revision, request_revision=body.request_revision,
                watch_id=body.watch_id, buyer_id=body.buyer_id, brand_id=body.brand_id)
            stored = await tx.fetchval('''INSERT INTO l24_customization_seller_bases(operation_id,request_id,request_revision,
                buyer_id,brand_id,watch_id,watch_revision,source_revision,seller_actor_id,request,command)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb) ON CONFLICT DO NOTHING RETURNING operation_id''',
                body.operation_id, body.request_id, body.request_revision, body.buyer_id, body.brand_id, body.watch_id,
                watch['revision']+1,source_revision,actor.actor.subject_id,body.model_dump_json(exclude=absent),command.model_dump_json())
            if stored is None:
                raise refuse('operation_conflict', 409)
            await tx.execute('''UPDATE l08_watches SET status='fenced',source_kind='customization_seller_base',
                source_id=$2,revision=revision+1 WHERE id=$1''', body.watch_id, body.operation_id)
            return private({'operation_id': str(body.operation_id), 'state': 'pending'})
    except PermissionError:
        raise refuse('seller_base_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('seller_base_unavailable', 503) from None


@router.get('/internal/v1/customization-seller-bases/{watch_id}')
async def current(watch_id: UUID, request: Request, request_id: UUID, buyer_id: UUID, brand_id: UUID,
                  request_revision: int = Query(ge=1, lt=2**31), source_revision: int = Query(ge=1, lt=2**31)):
    service(request, 'catalog')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            watch = await lock_watch(tx, watch_id)
            row = await tx.fetchrow('''SELECT * FROM l24_customization_seller_bases WHERE request_id=$1 AND request_revision=$2
                AND buyer_id=$3 AND brand_id=$4 AND watch_id=$5 AND source_revision=$6''', request_id, request_revision,
                buyer_id, brand_id, watch_id, source_revision)
            if not row or row['catalog_ack'] is None:
                raise refuse('seller_base_scope_denied', 403)
            exact = matches_watch(row, watch) and not row['rejected']
            return private({'request_id': str(request_id), 'request_revision': request_revision, 'watch_id': str(watch_id),
                'buyer_id': str(buyer_id), 'brand_id': str(brand_id), 'source_revision': source_revision,
                'watch_revision': watch['revision'], 'current': exact, 'commitment_current': exact})
    except (ConnectionError, TimeoutError):
        raise refuse('seller_base_unavailable', 503) from None


async def deliver(tx, client):
    row = await tx.fetchrow('''SELECT * FROM l24_customization_seller_bases WHERE catalog_ack IS NULL AND NOT rejected
        AND retry_at<=clock_timestamp() ORDER BY retry_at,operation_id LIMIT 1 FOR UPDATE SKIP LOCKED''')
    if row is None:
        return
    command = WatchBinding.model_validate(decoded(row['command']))
    try:
        response = await catalog_request(client, 'POST', ROOT + str(row['request_id']) + '/owned-watch',
                                         json=command.model_dump(mode='json'))
        if isinstance(response, Unavailable) or response.status_code != 200:
            raise ConnectionError('seller_base_delivery_pending')
        ack = CurrentBinding.model_validate(response.json())
        if (ack.request_id, ack.request_revision, ack.binding_revision, ack.watch_id) != (
            row['request_id'], row['request_revision'], command.expected_binding_revision+1, row['watch_id'],
        ):
            raise ConnectionError('seller_base_delivery_changed')
        await tx.execute('UPDATE l24_customization_seller_bases SET catalog_ack=$2::jsonb WHERE operation_id=$1',
                         row['operation_id'], ack.model_dump_json())
    except (ConnectionError, TimeoutError, ValueError):
        await tx.execute('UPDATE l24_customization_seller_bases SET retry_at=clock_timestamp()+interval \'10 seconds\' '
                         'WHERE operation_id=$1', row['operation_id'])


async def relay(app, stop):
    client = catalog_client()
    try:
        while not stop.is_set():
            async with unit_of_work(app.state.pool) as tx:
                await deliver(tx, client)
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass
    finally:
        await client.aclose()


class Release(Contract):
    operation_id: UUID
    reservation_id: UUID
    request_id: UUID
    request_revision: StrictInt = Field(ge=1)
    watch_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    buyer_id: UUID
    brand_id: UUID
    decision_id: UUID
    decision_revision: StrictInt = Field(ge=1)
    reason: Literal['brand_declined', 'buyer_declined', 'quote_expired', 'buyer_cancelled']


@router.post('/internal/v1/customization-seller-base-releases')
async def release(request: Request, idempotency_key: str = Header(default='')):
    service(request, 'catalog')
    body = await command_body(request, Release)
    if idempotency_key != str(body.operation_id) or body.operation_id == body.reservation_id:
        raise refuse('operation_key_mismatch', 422)
    submitted = body.model_dump(mode='json')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool,
               lock_key='owned-watch-request:' + str(body.request_id)) as tx:
            watch = await lock_watch(tx, body.watch_id)
            row = await tx.fetchrow('SELECT * FROM l24_customization_seller_bases WHERE operation_id=$1 FOR UPDATE', body.reservation_id)
            keys = ('request_id','request_revision','watch_id','watch_revision','buyer_id','brand_id')
            if not row or any(row[name] != getattr(body, name) for name in keys):
                raise refuse('seller_base_scope_denied', 403)
            prior = await tx.fetchrow('SELECT command,receipt FROM l24_seller_base_releases WHERE reservation_id=$1', body.reservation_id)
            if prior:
                if decoded(prior['command']) != submitted:
                    raise refuse('operation_conflict', 409)
                return private(decoded(prior['receipt']))
            if not matches_watch(row, watch) or row['rejected']:
                raise refuse('seller_base_commitment_changed', 409)
            receipt = {'operation_id': str(body.operation_id), 'reservation_id': str(body.reservation_id),
                       'request_id': str(body.request_id), 'watch_id': str(body.watch_id),
                       'watch_revision': watch['revision'] + 1, 'state': 'released'}
            stored = await tx.fetchval('''INSERT INTO l24_seller_base_releases VALUES($1,$2,$3,$4::jsonb,$5::jsonb)
                            ON CONFLICT DO NOTHING RETURNING operation_id''', body.operation_id, body.reservation_id,
                            body.decision_id, body.model_dump_json(), json.dumps(receipt))
            if stored is None:
                raise refuse('operation_conflict', 409)
            await tx.execute('UPDATE l24_customization_seller_bases SET rejected=true WHERE operation_id=$1', body.reservation_id)
            await tx.execute('''UPDATE l08_watches SET status='available',source_kind=NULL,source_id=NULL,
                revision=revision+1 WHERE id=$1''', body.watch_id)
            return private(receipt)
    except (ConnectionError, TimeoutError):
        raise refuse('seller_base_release_unavailable', 503) from None
