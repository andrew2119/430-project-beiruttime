"""Current authenticated customization and paid service authorization."""

import asyncio
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from bt_contracts.orders.brand_jobs.contract import Command
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from fastapi.encoders import jsonable_encoder
from service_app.locked_facts import locked_facts
from service_app.orders_dependencies import principal, service
from service_app.request_body import command_body
from service_app.orders_kernel import decoded, lock_order

from .native import CurrentProviders, UnknownOperation

router = APIRouter()


@router.get('/internal/v1/customization-order-allocations/{order_id}')
async def customization_order_allocation(order_id: UUID, request: Request):
    service(request, 'catalog')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, order_id)
            if order['order_kind'] != 'customization_job':
                raise HTTPException(403, detail='customization_allocation_denied')
            facts = await locked_facts(tx, order)
            if facts['allocation'] is None:
                raise ConnectionError('customization_allocation_unavailable')
            return JSONResponse(jsonable_encoder(facts), headers={'Cache-Control': 'no-store'})
    except PublicError as error:
        if error.code == 'order_unknown':
            raise HTTPException(404, detail='customization_allocation_unknown') from None
        raise
    except (TimeoutError, ConnectionError):
        raise HTTPException(503, detail='customization_allocation_unavailable') from None


async def invoke(request, actor, command, *, create, recover=False):
    if command.organization_id != str(actor.actor.organization_id):
        raise HTTPException(403)
    recovery_actor = None
    if recover or command.actor_id != str(actor.actor.subject_id):
        if create and not recover:
            raise HTTPException(403)
        recovery_actor = actor.actor.subject_id
    provider = CurrentProviders(request.app.state.pool, getattr(request.app.state, 'brand_job_current_reader', None))
    try:
        result = await provider.resolve(command, create=create, request_id=request.state.request_id,
                                        recovery_actor=recovery_actor)
        status = {'authorized': 200, 'pending': 202, 'denied': 403, 'stale': 409}.get(result['state'], 503)
        return JSONResponse(result, status_code=status, headers={'Cache-Control': 'no-store'})
    except UnknownOperation:
        raise HTTPException(404, detail='job_operation_unknown') from None
    except PermissionError:
        if not create:
            raise HTTPException(404, detail='job_operation_unknown') from None
        raise HTTPException(403, detail='job_denied') from None
    except ValueError:
        raise HTTPException(409, detail='operation_conflict') from None
    except (TimeoutError, ConnectionError):
        raise HTTPException(503, detail='job_sources_unavailable') from None


async def read_command(request: Request):
    return await command_body(request, Command)


@router.post('/internal/v1/brand-jobs')
@router.post('/internal/v1/service-jobs/paid-scope')
async def authorize(request: Request, body: Command = Depends(read_command), actor=Depends(principal)):
    if request.url.path.endswith('/paid-scope') and body.kind != 'repair':
        raise HTTPException(422, detail='repair_binding_required')
    return await invoke(request, actor, body, create=True)


@router.post('/internal/v1/brand-jobs/operations/lookup')
async def lookup(request: Request, body: Command = Depends(read_command), actor=Depends(principal)):
    return await invoke(request, actor, body, create=False)


async def original_command(operation_id, request, actor):
    if not 1 <= len(operation_id) <= 100:
        raise HTTPException(422)
    try:
        async with asyncio.timeout(2):
            command = await request.app.state.pool.fetchval(
                """SELECT o.command FROM l21_brand_job_operations o
                   JOIN l21_brand_jobs j ON j.id=o.job_id
                   LEFT JOIN l13_payment_recovery_assignments a ON a.order_id=j.order_id
                   WHERE o.operation_id=$1 AND o.command->>'organization_id'=$3
                     AND (o.command->>'actor_id'=$2::uuid::text OR a.operator_id=$2)
                   UNION ALL
                   SELECT r.command FROM l21_brand_job_recovery r
                   LEFT JOIN l13_payment_recovery_assignments a ON a.order_id=r.order_id
                   WHERE r.operation_id=$1 AND r.command->>'organization_id'=$3
                     AND (r.command->>'actor_id'=$2::uuid::text OR a.operator_id=$2)
                   LIMIT 1""", operation_id, actor.actor.subject_id, str(actor.actor.organization_id),
            )
    except (TimeoutError, ConnectionError):
        raise HTTPException(503, detail='job_sources_unavailable') from None
    if command is None:
        raise HTTPException(404, detail='job_operation_unknown')
    return Command(**decoded(command))


@router.get('/internal/v1/brand-jobs/operations/{operation_id}')
async def original(operation_id: str, request: Request, actor=Depends(principal)):
    command = await original_command(operation_id, request, actor)
    return await invoke(request, actor, command, create=False)


@router.post('/internal/v1/brand-jobs/operations/{operation_id}/recover')
async def recover(operation_id: str, request: Request, actor=Depends(principal)):
    command = await original_command(operation_id, request, actor)
    return await invoke(request, actor, command, create=True, recover=True)
