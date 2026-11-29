"""Audit references Trust keeps for one business: none, since no trust record names a business."""
import os
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response
from bt_bulkheads import DependencyClient, Unavailable
from bt_runtime.principal import current_principal
from bt_contracts.comms.audit_references.owner import may_read, owner_page, query_from

router = APIRouter(prefix='/internal/v1/audit-references', tags=['audit references'])

# Moderation cases are kept per listing, and a listing's business is kept by catalog, so trust reports
# an empty page at its first revision rather than guess a business for any of its records.
REVISION = 1


def clients(app):
    if not hasattr(app.state, 'audit_owner_clients'):
        app.state.audit_owner_clients = {'identity': DependencyClient(
            'identity', os.getenv('BT_IDENTITY_URL', 'http://identity:8000'), timeout=0.4, concurrency=4)}
    return app.state.audit_owner_clients


def bearer(request):
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    return token


async def reader(request, organization_id):
    try:
        p = await current_principal(clients(request.app)['identity'], bearer(request), request.state.request_id)
    except (ValueError, TypeError, KeyError):
        raise HTTPException(503) from None
    if isinstance(p, Unavailable):
        raise HTTPException(503)
    if not may_read(p, organization_id):
        raise HTTPException(403)
    return p


@router.get('')
async def listing(request: Request, response: Response):
    try:
        q = query_from(request.query_params)
    except ValueError:
        raise HTTPException(422) from None
    p = await reader(request, q.organization_id)
    if q.expected_revision is not None and q.expected_revision != REVISION:
        raise HTTPException(409)
    response.headers['Cache-Control'] = 'no-store'
    return owner_page(q, p.actor.subject_id, REVISION, 0, []).model_dump(mode='json')


@router.get('/operations/{operation_id}')
async def lookup(operation_id: UUID, request: Request, organization_id: UUID,
                 expected_revision: int = Query(ge=1, le=9007199254740991)):
    await reader(request, organization_id)
    raise HTTPException(404)


async def run(app, stop):
    upstream = clients(app)
    try:
        await stop.wait()
    finally:
        for client in upstream.values():
            await client.aclose()
