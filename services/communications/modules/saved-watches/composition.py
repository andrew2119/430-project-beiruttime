"""The running service: signed-in buyers' saved watches and the pass that raises their chosen alerts."""
import asyncio
import logging
from typing import Literal
from uuid import UUID

from bt_contracts_core.errors import PublicError
from fastapi import APIRouter, Depends, Path, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from service_app.listing_facts import every, public_facts
from service_app.security import actor

from .records import VERSION, SavedWatches, fail
from .routes import Command

router = APIRouter(prefix='/v1/saved-watches', tags=['saved-watches'])
Listing = Path(min_length=1, max_length=128, pattern=r'^[A-Za-z0-9-]+$')


class AlertCommand(BaseModel):
    model_config = ConfigDict(extra='forbid')
    schema_version: Literal['communications.saved-watches.v1']
    operation_id: str = Field(min_length=1, max_length=128)
    expected_revision: int = Field(strict=True, ge=1)
    action: Literal['read', 'clear']


async def buyer(request: Request, owner=Depends(actor)):
    if 'buyer' not in request.state.principal.roles:
        fail('denied')
    return owner


def records(app):
    return SavedWatches(app.state.pool, public_facts(app))


@router.get('')
async def listing(request: Request, owner=Depends(buyer), offset: int = Query(0, ge=0, le=100000),
                  limit: int = Query(20, ge=1, le=50)):
    return await records(request.app).listing(owner, offset, limit)


@router.get('/alerts')
async def alerts(request: Request, owner=Depends(buyer), offset: int = Query(0, ge=0, le=100000),
                 limit: int = Query(20, ge=1, le=50)):
    return await records(request.app).alerts(owner, offset, limit)


@router.post('/alerts/{alert_id}')
async def mark(alert_id: UUID, body: AlertCommand, request: Request, owner=Depends(buyer)):
    return await records(request.app).mark(owner, alert_id, body.model_dump())


@router.get('/operations/{operation_id}')
async def operation(request: Request, operation_id: str = Path(min_length=1, max_length=128), owner=Depends(buyer)):
    result = await records(request.app).lookup(owner, operation_id)
    if result is None:
        raise PublicError('pending', 'Retry the original action. / أعد محاولة الإجراء الأصلي.', status=404)
    return result


@router.put('/{watch_id}')
async def save(body: Command, request: Request, watch_id: str = Listing, owner=Depends(buyer)):
    if body.schema_version != VERSION:
        fail('invalid')
    return await records(request.app).save(owner, watch_id, body.model_dump())


@router.get('/{watch_id}')
async def record(request: Request, watch_id: str = Listing, owner=Depends(buyer)):
    return await records(request.app).record(owner, watch_id)


async def saved_lists(app, stop):
    """The three saved lists and device alerts share this one worker, because a service supervises at most eight."""
    passes = [(20, records(app).check_due, logging.getLogger('communications.saved-watches'))]
    hooks = ('saved-searches.pass.v1', 'seller-follows.pass.v1', 'browser-push.pass.v1')
    passes += [app.state.hooks[name](app) for name in hooks]
    await asyncio.gather(*(every(stop, *one) for one in passes))
