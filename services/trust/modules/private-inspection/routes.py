"""Served routes: the signed-in expert's assigned list, workspace, evidence and result; a public watch fact."""
import base64
import json
import os
import re
from uuid import UUID

import jwt

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from bt_bulkheads import DependencyClient, Unavailable
from bt_runtime.principal import current_principal

from .evidence import MAX_BYTES
from .service import Caller, Inspection, Refusal

COPY = {
    'en': 'The inspection could not be confirmed. Refresh the current record or retry the same action reference.',
    'ar': 'تعذّر تأكيد الفحص. حدّث السجل الحالي أو أعد المحاولة باستخدام مرجع الإجراء نفسه.',
}
NO_STORE = {'Cache-Control': 'no-store'}


class InspectionRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def validated(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                return failure(Refusal('invalid_request', 422))

        return validated


def failure(error):
    return JSONResponse(status_code=error.status, content={'error': {'code': error.code, 'message': COPY}},
                        headers=NO_STORE)


def clients(app):
    if not hasattr(app.state, 'inspection_clients'):
        app.state.inspection_clients = {
            name: DependencyClient(name, os.getenv('BT_' + name.upper() + '_URL', 'http://' + name + ':8000'),
                                   timeout=1.2, concurrency=8) for name in ('identity', 'orders')}
    return app.state.inspection_clients


class OrdersProvider:
    """Orders answers with the expert's own token, so Orders checks the assignment itself."""

    def __init__(self, app):
        self.app = app

    async def get(self, caller, path):
        response = await clients(self.app)['orders'].request('GET', path, headers={
            'Authorization': 'Bearer ' + caller.bearer, 'X-Request-ID': caller.request_id})
        if isinstance(response, Unavailable):
            raise Refusal('unavailable', 503)
        if response.status_code in (401, 403):
            raise Refusal('denied', 403)
        if response.status_code == 404:
            raise Refusal('not_found', 404)
        if response.status_code == 409:
            raise Refusal('prerequisites_required', 409)
        if response.status_code != 200:
            raise Refusal('unavailable', 503)
        return response.json()

    async def source(self, caller, subject):
        return await self.get(caller, f'/internal/v1/private-inspections/{subject}/source')

    async def assigned(self, caller, offset):
        return await self.get(caller, f'/internal/v1/private-inspections/assigned?offset={int(offset)}')

    async def collection(self, caller, operation):
        return await self.get(caller, f'/internal/v1/private-inspections/collections/{UUID(str(operation))}')


def service(app):
    if not hasattr(app.state, 'private_inspection'):
        app.state.private_inspection = Inspection(app.state.pool, OrdersProvider(app))
    return app.state.private_inspection


async def caller(request: Request):
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    try:
        principal = await current_principal(clients(request.app)['identity'], token, request.state.request_id)
    except (ValueError, TypeError, KeyError):
        raise HTTPException(503) from None
    if isinstance(principal, Unavailable):
        raise HTTPException(503)
    return Caller(principal.actor.subject_id, frozenset(principal.permissions), token, request.state.request_id)


router = APIRouter(tags=['private-inspections'], route_class=InspectionRoute)
BASE = '/v1/private-inspections'


async def invoke(call):
    try:
        return JSONResponse(content=await call, headers=NO_STORE)
    except Refusal as error:
        return failure(error)


@router.get(BASE + '/assigned')
async def assigned(request: Request, offset: int = 0, who=Depends(caller)):
    if not 0 <= offset <= 10000:
        return failure(Refusal('invalid_request', 422))
    return await invoke(service(request.app).assigned(who, offset))


@router.post(BASE + '/results')
async def submit(request: Request, who=Depends(caller)):
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > 16384:
            return failure(Refusal('request_limit', 413))
    try:
        body = json.loads(data)
        if not isinstance(body, dict):
            raise ValueError('object_required')
    except (ValueError, UnicodeError):
        return failure(Refusal('invalid_request', 422))
    return await invoke(service(request.app).submit(who, body))


@router.get(BASE + '/operations/{operation_id}')
async def lookup(request: Request, operation_id: UUID, subject_id: UUID, who=Depends(caller)):
    return await invoke(service(request.app).lookup(who, subject_id, operation_id))


@router.get(BASE + '/{subject_id}/workspace')
async def workspace(request: Request, subject_id: UUID, who=Depends(caller)):
    return await invoke(service(request.app).workspace(who, subject_id))


@router.get(BASE + '/{subject_id}/current')
async def current(request: Request, subject_id: UUID, who=Depends(caller)):
    return await invoke(service(request.app).current(who, subject_id))


@router.get(BASE + '/{subject_id}/return-readiness')
async def readiness(request: Request, subject_id: UUID, who=Depends(caller)):
    return await invoke(service(request.app).return_readiness(who, subject_id))


@router.post(BASE + '/{subject_id}/evidence')
async def stage(request: Request, subject_id: UUID, who=Depends(caller)):
    key = request.headers.get('Idempotency-Key', '')
    checksum = request.headers.get('X-Content-SHA256', '')
    media = request.headers.get('Content-Type', '').split(';')[0].strip()
    if not re.fullmatch(r'[A-Za-z0-9_-]{8,128}', key) or not re.fullmatch(r'[a-f0-9]{64}', checksum):
        return failure(Refusal('evidence_invalid', 422))
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > MAX_BYTES:
            return failure(Refusal('request_limit', 413))
    return await invoke(service(request.app).stage(who, subject_id, key, media, checksum, bytes(raw)))


@router.get(BASE + '/{subject_id}/evidence/{reference}')
async def download(request: Request, subject_id: UUID, reference: UUID, who=Depends(caller)):
    try:
        content, media = await service(request.app).download(who, subject_id, reference)
    except Refusal as error:
        return failure(error)
    return JSONResponse({'content_base64': base64.b64encode(content).decode(), 'media_type': media}, headers=NO_STORE)


@router.get('/v1/public/private-inspections/watches/{watch_id}')
async def public(request: Request, watch_id: UUID):
    return JSONResponse(await service(request.app).public(watch_id), headers={'Cache-Control': 'public, max-age=15'})


def orders_service(request: Request):
    """Only the Orders service, with a current signed service token addressed to Trust."""
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise Refusal('unavailable', 503)
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise Refusal('denied', 401)
    try:
        claims = jwt.decode(token, settings.service_auth_public_key, algorithms=['RS256'],
                            issuer=settings.auth_issuer, audience='trust',
                            options={'require': ['exp', 'iat', 'iss', 'aud', 'sub', 'type']})
    except jwt.InvalidTokenError:
        raise Refusal('denied', 401) from None
    if claims['type'] != 'service' or claims['sub'] != 'orders':
        raise Refusal('denied', 403)


@router.get('/internal/v1/private-inspections/{subject_id}/result')
async def assignment_result(request: Request, subject_id: UUID):
    try:
        orders_service(request)
        return JSONResponse(await service(request.app).assignment_result(subject_id), headers=NO_STORE)
    except Refusal as error:
        return failure(error)
