"""Authenticated transport for the canonical custody repository."""

import asyncio

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import require_scope
from bt_contracts_core.errors import PublicError
from service_app.orders_dependencies import principal, service
from service_app.orders_kernel import decoded, lock_order, lock_watch
from service_app.service_work import active_hold
from uuid import UUID

from .domain import Context, CustodyError, proof_digest
from .postgres import PostgresCustody
from .adapter import STATUS

router = APIRouter()


async def invoke(request, actor, method, **parameters):
    context = Context(str(actor.actor.subject_id),
                      str(actor.actor.organization_id) if actor.actor.organization_id else None)
    custody = PostgresCustody(
        request.app.state.pool, getattr(request.app.state, 'custody_current_reader', None),
        current_buyer='buyer' in getattr(actor,'roles',()),
    )
    try:
        async with asyncio.timeout(4):
            result = await getattr(custody, method)(context, **parameters)
        return JSONResponse({'schema_version': 'custody.v1', 'result': result},
                            headers={'Cache-Control': 'no-store'})
    except CustodyError as error:
        body = {'schema_version': 'custody.v1', 'state': error.code}
        if error.code in {'pending', 'unavailable'}:
            body['retry_same_operation'] = True
        if error.code == 'stale':
            body['code'] = 'stale_revision'
        return JSONResponse(body,
                            status_code=STATUS[error.code], headers={'Cache-Control': 'no-store'})
    except (TimeoutError, ConnectionError):
        return JSONResponse({'schema_version': 'custody.v1', 'state': 'unavailable',
                             'retry_same_operation': True}, status_code=503,
                            headers={'Cache-Control': 'no-store'})


@router.get('/v1/custody/{order_id}')
async def read(order_id: str, request: Request, actor=Depends(principal)):
    return await invoke(request, actor, 'read', order_id=order_id)


@router.get('/v1/custody/{order_id}/history')
async def history(order_id: str, request: Request, offset: int = 0, limit: int = 25, actor=Depends(principal)):
    return await invoke(request, actor, 'history', order_id=order_id, offset=offset, limit=limit)


@router.get('/internal/v1/custody/{order_id}/operations/{operation_id}')
async def lookup(order_id: str, operation_id: str, request: Request, actor=Depends(principal)):
    return await invoke(request, actor, 'lookup', order_id=order_id, operation_id=operation_id)


@router.post('/internal/v1/custody/commands')
@router.post('/v1/custody/{order_id}/buyer-receipts')
async def execute(request: Request, order_id: str | None = None, actor=Depends(principal)):
    from .routes import decode_command
    body = await decode_command(request)
    if body is None or (order_id is not None and (
        body.get('subject_id') != order_id or body.get('action') != 'buyer_receipt'
    )):
        return JSONResponse({'schema_version': 'custody.v1', 'state': 'invalid'}, status_code=422)
    if body.get('action') == 'job_intake':
        organization = actor.actor.organization_id
        if organization is None:
            raise PublicError('custody_scope_denied', 'Current business intake authority is required.', status=403)
        require_scope(actor, 'orders.intake', organization)
        return await invoke(request, actor, 'execute', command=body, technical_recipient=True)
    return await invoke(request, actor, 'execute', command=body)


@router.get('/internal/v1/service-watch-handoffs/{order_id}/{operation_id}')
async def service_handoff(order_id: UUID, operation_id: str, request: Request):
    service(request, 'service-operations')
    if not 1 <= len(operation_id) <= 100:
        raise PublicError('handoff_unknown', 'The recorded handoff is not available.', status=404)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, order_id)
            if order['order_kind'] not in ('service_job','customization_job'):
                raise PublicError('handoff_unknown', 'The recorded handoff is not available.', status=404)
            watch = await lock_watch(tx, order['watch_id'])
            row = await tx.fetchrow('''SELECT r.request,r.result FROM l24_custody_operations r
                JOIN l24_custody_origins s USING(operation_id) WHERE r.order_id=$1 AND r.operation_id=$2''', str(order_id), operation_id)
            if row is None:
                raise PublicError('handoff_unknown', 'The recorded handoff is not available.', status=404)
            command, original = decoded(row['request']), decoded(row['result'])
            action = command['action']
            states = {'job_intake': 'job_received', 'buyer_receipt': 'received', 'return_receipt': 'returned'}
            if (action not in states or original.get('state') != states[action]
                    or original.get('receipt_id') != operation_id or not original.get('proof')):
                raise PublicError('handoff_unknown', 'The recorded handoff is not available.', status=404)
            current = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(order_id))) or {}
            value = {'order_id': str(order_id), 'operation_id': operation_id, 'action': action,
                     'watch_id': str(watch['id']), 'watch_revision': original['watch_revision'],
                     'organization_id': str(order['organization_id']), 'signer_id': command['actor_id'],
                     'recipient_id': original['to_actor'], 'custody_revision': original['revision'],
                     'incident_revision': original['incident_revision'], 'received_at': original['last_receipt_at'],
                     'proof_digest': proof_digest(command['proof']),
                     'current': (current.get('receipt_id') == operation_id and not current.get('held')
                         and watch['revision'] == original['watch_revision'] and watch['source_id'] == order_id
                         and current.get('incident_revision') == original['incident_revision'] and not await active_hold(tx, order_id))}
            return JSONResponse(value, headers={'Cache-Control':'no-store'})
    except (ConnectionError, TimeoutError, KeyError, ValueError):
        raise PublicError('handoff_unavailable', 'The recorded handoff cannot be verified.', status=503) from None
