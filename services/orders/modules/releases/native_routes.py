"""Orders release composition with current authenticated context."""

from uuid import UUID

from bt_contracts_core.errors import PublicError
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from service_app.orders_dependencies import principal
from service_app.request_body import command_body

from .contracts import Command, Context
from .journal import Journal
from .service import Denied, Releases, UnknownOperation

router = APIRouter()


async def current_context(organization_id: UUID | None = None, actor=Depends(principal)):
    if actor.actor.organization_id != organization_id:
        raise HTTPException(403, detail='release_denied')
    return Context(actor_id=actor.actor.subject_id, organization_id=organization_id)


def facade(request):
    return Releases(Journal(
        request.app.state.pool, request.app.state.release_current_provider, request.app.state.money_policy_reader,
    ))


async def respond(call, *, private_operation=False):
    try:
        result = await call
        return JSONResponse(result.model_dump(mode='json'), headers={'Cache-Control': 'no-store'})
    except UnknownOperation:
        raise HTTPException(404, detail='release_operation_unknown') from None
    except Denied:
        if private_operation:
            raise HTTPException(404, detail='release_operation_unknown') from None
        raise HTTPException(403, detail='release_denied') from None
    except PublicError as error:
        if private_operation and error.status in (403, 404):
            raise HTTPException(404, detail='release_operation_unknown') from None
        raise
    except (TimeoutError, ConnectionError):
        raise HTTPException(503, detail='release_unavailable') from None


@router.get('/v1/releases/operations/{operation_id}')
async def lookup(operation_id: UUID, request: Request, context=Depends(current_context)):
    return await respond(facade(request).lookup(context, operation_id), private_operation=True)


@router.post('/v1/releases/operations/{operation_id}/recover')
async def recover(operation_id: UUID, request: Request, context=Depends(current_context)):
    return await respond(facade(request).recover(context, operation_id), private_operation=True)


@router.get('/v1/releases/{order_id}')
async def current(order_id: UUID, request: Request, context=Depends(current_context)):
    return await respond(facade(request).current(context, order_id))


async def read_command(request: Request):
    return await command_body(request, Command)


@router.post('/v1/releases')
async def submit(request: Request, body: Command = Depends(read_command), context=Depends(current_context)):
    if body.actor_id != context.actor_id or body.organization_id != context.organization_id:
        raise HTTPException(403, detail='release_denied')
    return await respond(facade(request).submit(body))
