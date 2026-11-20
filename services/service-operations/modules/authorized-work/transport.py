"""Mounted work transport; every request resolves current scoped authority."""
import asyncio
from datetime import datetime, timezone
from uuid import UUID
from fastapi import APIRouter, Request, Depends, HTTPException, Query
from pydantic import ValidationError
from bt_contracts_core.errors import PublicError
from bt_contracts.service.authorized_work.v1 import Command
from service_app.sources import principal, records_principal
from .routes import read_command_body
from .postgres import Store
from .provider import Provider
from .store import Rejected

router = APIRouter(prefix='/internal/v1/authorized-work')
command_slot = asyncio.Semaphore(1)


async def call(request, actor, method, *args, **kwargs):
    store = Store(request.app.state.pool, Provider(request))
    try:
        return await getattr(store, method)(*args, actor.actor.subject_id,
            actor.actor.organization_id, datetime.now(timezone.utc), **kwargs)
    except Rejected as error:
        code = str(error)
        raise PublicError(
            code, 'The work operation could not be completed.',
            status=503 if code == 'unavailable' else 403 if code == 'denied' else 409,
            details={'not_applied': error.not_applied},
        ) from None


@router.post('/commands')
async def execute(request: Request, actor=Depends(principal)):
    if command_slot.locked():
        raise HTTPException(503, headers={'Retry-After': '1'})
    async with command_slot:
        try:
            body = Command.model_validate_json(await read_command_body(request))
        except ValidationError:
            raise HTTPException(422) from None
        return await call(request, actor, 'execute', body)


@router.get('/operations/{operation_id}')
async def lookup(operation_id: UUID, request: Request, actor=Depends(records_principal)):
    return await call(request, actor, 'lookup', operation_id)


@router.get('/subjects/{subject_id}')
async def context(subject_id: UUID, request: Request, actor=Depends(principal)):
    return await call(request, actor, 'context', subject_id)


@router.get('/subjects/{subject_id}/observations')
async def history(subject_id: UUID, request: Request, offset: int = Query(default=0, ge=0), actor=Depends(records_principal)):
    return await call(request, actor, 'history', subject_id, offset=offset)


@router.get('/subjects/{subject_id}/current')
async def current(subject_id: UUID, request: Request, actor=Depends(principal)):
    return await call(request, actor, 'history', subject_id, summary=True)
