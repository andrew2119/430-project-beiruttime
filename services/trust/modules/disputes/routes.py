"""Served routes: the caller's orders and cases, one case, commands, evidence, and the reviewer queue and claim."""
import base64
import importlib.util
import json
import os
import re
from pathlib import Path
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from bt_bulkheads import DependencyClient, Unavailable
from bt_runtime.principal import current_principal

from .service import RECORDS, Caller, Disputes, Refusal

# One photo and PDF sanitizer for Trust: the same checks and metadata removal as the inspection evidence.
_sanitizer_path = Path(__file__).resolve().parents[1] / 'private-inspection' / 'evidence.py'
_spec = importlib.util.spec_from_file_location('trust_dispute_evidence', _sanitizer_path)
_sanitizer = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_sanitizer)
accepted_bytes, MAX_BYTES = _sanitizer.accepted_bytes, _sanitizer.MAX_BYTES

COPY = {
    'en': 'The dispute could not be confirmed. Refresh the current case or retry the same action reference.',
    'ar': 'تعذّر تأكيد النزاع. حدّث الحالة الحالية أو أعد المحاولة باستخدام مرجع الإجراء نفسه.',
}
NO_STORE = {'Cache-Control': 'no-store'}
SUBJECT = r'[a-zA-Z0-9_-]{1,128}'


class DisputeRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def validated(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                return failure(Refusal('invalid'))

        return validated


def failure(error):
    body = {'code': error.code, 'message': COPY}
    if error.closing_at:
        body['closing_at'] = error.closing_at
    return JSONResponse(status_code=error.status, content={'error': body}, headers=NO_STORE)


def clients(app):
    if not hasattr(app.state, 'dispute_clients'):
        app.state.dispute_clients = {
            name: DependencyClient(name, os.getenv('BT_' + name.upper() + '_URL', 'http://' + name + ':8000'),
                                   timeout=1.2, concurrency=8) for name in ('identity', 'orders')}
    return app.state.dispute_clients


class OrdersProvider:
    """Orders answers with the caller's own token, so Orders checks the buyer, seller or reviewer itself."""

    def __init__(self, app):
        self.app = app

    async def call(self, caller, method, path, body=None):
        headers = {'Authorization': 'Bearer ' + caller.bearer, 'X-Request-ID': caller.request_id}
        response = await clients(self.app)['orders'].request(method, path, headers=headers, json=body)
        if isinstance(response, Unavailable):
            raise Refusal('unavailable')
        if response.status_code in (401, 403):
            raise Refusal('denied')
        if response.status_code == 404:
            raise Refusal('not_found')
        if response.status_code != 200:
            raise Refusal('unavailable')
        return response.json()

    async def source(self, caller, subject):
        return await self.call(caller, 'GET', f'/internal/v1/disputes/{subject}/source')

    async def choices(self, caller, role, offset):
        return await self.call(caller, 'GET', f'/internal/v1/disputes/orders?role={role}&offset={int(offset)}')

    async def apply(self, caller, subject, binding):
        return await self.call(caller, 'POST', f'/internal/v1/disputes/{subject}/apply', binding)


def service(app):
    if not hasattr(app.state, 'disputes'):
        app.state.disputes = Disputes(app.state.pool, OrdersProvider(app))
    return app.state.disputes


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
    organizations = {str(item) for item in principal.organizations}
    organizations |= {str(grant.organization_id) for grant in principal.organization_grants}
    answers = frozenset(str(grant.organization_id) for grant in principal.organization_grants
                        if RECORDS & set(grant.permissions))
    return Caller(str(principal.actor.subject_id), frozenset(principal.permissions), frozenset(organizations), token,
                  request.state.request_id, answers)


router = APIRouter(tags=['disputes'], route_class=DisputeRoute)
BASE = '/v1/disputes'


async def invoke(call):
    try:
        return JSONResponse(content=await call, headers=NO_STORE)
    except Refusal as error:
        return failure(error)


def subject_or_refuse(subject_id):
    if not re.fullmatch(SUBJECT, subject_id):
        raise Refusal('invalid')
    return subject_id


@router.get(BASE)
async def mine(request: Request, offset: int = 0, who=Depends(caller)):
    if not 0 <= offset <= 10000:
        return failure(Refusal('invalid'))
    return await invoke(service(request.app).mine(who, offset))


@router.get(BASE + '/orders')
async def orders(request: Request, role: Literal['buyer', 'seller'] = 'buyer', offset: int = 0, who=Depends(caller)):
    if not 0 <= offset <= 10000:
        return failure(Refusal('invalid'))
    return await invoke(service(request.app).choices(who, role, offset))


@router.get(BASE + '/queue')
async def queue(request: Request, offset: int = 0, who=Depends(caller)):
    if not 0 <= offset <= 10000:
        return failure(Refusal('invalid'))
    return await invoke(service(request.app).queue(who, offset))


@router.post(BASE + '/commands')
async def command(request: Request, who=Depends(caller)):
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > 40_000:
            return failure(Refusal('request_limit'))
    try:
        body = json.loads(data)
        if not isinstance(body, dict):
            raise ValueError('object_required')
    except (ValueError, UnicodeError):
        return failure(Refusal('invalid'))
    return await invoke(service(request.app).command(who, body))


@router.get(BASE + '/operations/{operation_id}')
async def lookup(request: Request, operation_id: str, subject_id: str, who=Depends(caller)):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{8,128}', operation_id):
        return failure(Refusal('invalid'))
    try:
        subject = subject_or_refuse(subject_id)
    except Refusal as error:
        return failure(error)
    return await invoke(service(request.app).lookup(who, subject, operation_id))


@router.post(BASE + '/evidence/{subject_id}')
async def stage(request: Request, subject_id: str, who=Depends(caller)):
    key = request.headers.get('Idempotency-Key', '')
    checksum = request.headers.get('X-Content-SHA256', '')
    media = request.headers.get('Content-Type', '').split(';')[0].strip()
    if not re.fullmatch(SUBJECT, subject_id) or not re.fullmatch(r'[A-Za-z0-9_-]{8,128}', key) \
            or not re.fullmatch(r'[a-f0-9]{64}', checksum):
        return failure(Refusal('evidence'))
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > MAX_BYTES:
            return failure(Refusal('request_limit'))
    return await invoke(service(request.app).stage(who, subject_id, key, media, checksum, bytes(raw), accepted_bytes))


@router.get(BASE + '/evidence/{subject_id}/{reference}')
async def download(request: Request, subject_id: str, reference: UUID, who=Depends(caller)):
    try:
        content, media = await service(request.app).download(who, subject_or_refuse(subject_id), reference)
    except Refusal as error:
        return failure(error)
    return JSONResponse({'content_base64': base64.b64encode(content).decode(), 'media_type': media}, headers=NO_STORE)


@router.get(BASE + '/{subject_id}/context')
async def context(request: Request, subject_id: str, who=Depends(caller)):
    try:
        subject = subject_or_refuse(subject_id)
    except Refusal as error:
        return failure(error)
    return await invoke(service(request.app).context(who, subject))


@router.post(BASE + '/{subject_id}/claim')
async def claim(request: Request, subject_id: str, who=Depends(caller)):
    try:
        subject = subject_or_refuse(subject_id)
    except Refusal as error:
        return failure(error)
    return await invoke(service(request.app).claim(who, subject))


@router.get(BASE + '/{subject_id}')
async def case(request: Request, subject_id: str, who=Depends(caller)):
    try:
        subject = subject_or_refuse(subject_id)
    except Refusal as error:
        return failure(error)
    return await invoke(service(request.app).read(who, subject))
