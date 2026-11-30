"""Authenticated transport for the canonical custody repository."""

import asyncio

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from service_app.orders_dependencies import principal

from .domain import Context, CustodyError
from .postgres import PostgresCustody
from .adapter import STATUS

router = APIRouter()


async def invoke(request, actor, method, **parameters):
    context = Context(str(actor.actor.subject_id),
                      str(actor.actor.organization_id) if actor.actor.organization_id else None)
    custody = PostgresCustody(
        request.app.state.pool, getattr(request.app.state, 'custody_current_reader', None),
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
    return await invoke(request, actor, 'execute', command=body)
