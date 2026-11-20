"""Current authenticated refund commands and immutable recovery."""

from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from service_app.orders_dependencies import principal
from service_app.request_body import command_body

from bt_contracts.orders.refunds.v1 import Command
from .domain import Refused
from .journal import Journal
from .service import Refunds

router = APIRouter()


def facade(request):
    state = request.app.state
    return Refunds(Journal(state.pool, getattr(state, 'refund_current_provider', None),
                           getattr(state, 'money_policy_reader', None)), lambda: datetime.now(timezone.utc))


async def response(call):
    try:
        result = await call
        return JSONResponse(result.model_dump(mode='json') if result else None, headers={'Cache-Control': 'no-store'})
    except Refused as error:
        status = {'denied': 403, 'unavailable': 503, 'pending': 202}.get(error.code, 409)
        return JSONResponse({'state': error.code}, status_code=status, headers={'Cache-Control': 'no-store'})


async def read_command(request: Request):
    return await command_body(request, Command)


@router.post('/internal/v1/refunds')
@router.post('/v1/refunds')
async def submit(request: Request, body: Command = Depends(read_command), actor=Depends(principal)):
    if (body.actor_id, body.organization_id) != (actor.actor.subject_id, actor.actor.organization_id):
        return JSONResponse({'state': 'denied'}, status_code=403)
    return await response(facade(request).request(body))


@router.get('/internal/v1/refunds/{operation_id}')
@router.get('/v1/refunds/operations/{operation_id}')
async def lookup(operation_id: UUID, request: Request, actor=Depends(principal)):
    return await response(facade(request).lookup(operation_id, actor.actor.subject_id, actor.actor.organization_id))
