"""A team inbox for a business: one notice per business, read and cleared by whoever may act for it."""
import hashlib
import json
from uuid import UUID, NAMESPACE_URL, uuid5
import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import ValidationError
from bt_bulkheads import Unavailable
from bt_contracts.comms.inbox.models import NoticeMutation
from bt_contracts.service.directory.events import BusinessChoiceEventData, BUSINESS_NOTICE_PRODUCERS
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_contracts_core.models import EventEnvelope
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import CurrentPrincipal, require_scope
from service_app.security import idempotency

# The permission business staff already need to act on care jobs for that business.
PERMISSION = 'business.jobs.write'
KINDS = {'service.directory-choice-saved.v2': 'business_chosen'}

router = APIRouter()


def authorize(request, source):
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise HTTPException(503)
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    try:
        claims = jwt.decode(token, settings.service_auth_public_key, algorithms=['RS256'],
            issuer=settings.auth_issuer, audience='communications',
            options={'require': ['exp', 'iat', 'iss', 'aud', 'sub', 'type']})
    except jwt.InvalidTokenError:
        raise HTTPException(401) from None
    if claims['type'] != 'service' or claims['sub'] != source:
        raise HTTPException(403)


def conflict():
    raise PublicError('notice_conflict', 'Notice facts differ. Review the original record.', status=409,
        details={'en': 'Review the original notice.', 'ar': 'راجع الإشعار الأصلي.'})


@router.post('/internal/v1/inbox/business-notices/events')
async def receive(event: EventEnvelope, request: Request):
    authorize(request, event.source)
    if BUSINESS_NOTICE_PRODUCERS.get(event.type) != event.source:
        raise HTTPException(403)
    try:
        data = BusinessChoiceEventData.model_validate(event.data)
    except ValidationError:
        raise PublicError('invalid_notice', 'Notice fields are invalid.', status=422,
            details={'en': 'Reload the current record.', 'ar': 'أعد تحميل السجل الحالي.'}) from None
    # The chosen business is the only recipient, and the envelope must name the same business.
    if event.subject != str(data.organization_id):
        conflict()
    # Delivery request identifiers can vary; the event facts cannot.
    facts = event.model_dump(mode='json', exclude={'request_id'})
    fingerprint = hashlib.sha256(json.dumps(facts, sort_keys=True).encode()).hexdigest()
    # One envelope id is one occurrence for one business, so the same id naming another business is a conflict.
    async with unit_of_work(request.app.state.pool, lock_key='business-notice-events') as tx:
        prior = await tx.fetchval('''SELECT request_hash FROM l07_business_notices
            WHERE source=$1 AND occurrence_id=$2''', event.source, str(event.id))
        if prior is not None:
            if prior != fingerprint:
                conflict()
            return {'accepted': False}
        notice_id = uuid5(NAMESPACE_URL, f'business-notice:{event.source}:{event.id}:{data.organization_id}')
        await tx.execute('''INSERT INTO l07_business_notices(id,organization_id,source,occurrence_id,kind,request_hash,
            resource_id,resource_revision,event_time) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)''',
            notice_id, data.organization_id, event.source, str(event.id), KINDS[event.type], fingerprint,
            data.resource_id, data.revision, event.time)
    return {'accepted': True}


async def business_staff(request: Request, organization_id: UUID):
    """Check, at read time, that the caller holds the business permission for this business."""
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    response = await request.app.state.identity.request('GET', '/internal/v1/principal',
        params={'organization_id': str(organization_id)},
        headers={'Authorization': 'Bearer ' + token, 'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable):
        raise HTTPException(503)
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code == 403:
        raise AccessDenied('Current organization membership could not be established')
    if response.status_code != 200:
        raise HTTPException(503)
    try:
        principal = CurrentPrincipal.model_validate(response.json())
    except (ValidationError, ValueError):
        raise HTTPException(503) from None
    require_scope(principal, PERMISSION, organization_id)
    return organization_id


def project(row):
    return {'id': str(row['id']), 'organization_id': str(row['organization_id']), 'kind': row['kind'],
            'resource_id': str(row['resource_id']), 'resource_revision': row['resource_revision'],
            'event_time': row['event_time'], 'read_at': row['read_at'], 'cleared_at': row['cleared_at'],
            'revision': row['revision']}


@router.get('/v1/inbox/businesses/{organization_id}')
async def listing(organization_id: UUID, request: Request, limit: int = Query(20, ge=1, le=50), cursor: UUID | None = None):
    business = await business_staff(request, organization_id)
    async with request.app.state.pool.acquire() as tx:
        boundary = None
        if cursor:
            boundary = await tx.fetchrow('SELECT event_time,id FROM l07_business_notices WHERE id=$1 AND organization_id=$2',
                cursor, business)
            if boundary is None:
                raise PublicError('invalid_cursor', 'Restart the inbox list.', status=400)
        rows = await tx.fetch('''SELECT * FROM l07_business_notices WHERE organization_id=$1 AND cleared_at IS NULL
            AND ($2::timestamptz IS NULL OR (event_time,id)<($2,$3::uuid)) ORDER BY event_time DESC,id DESC LIMIT $4''',
            business, boundary['event_time'] if boundary else None, cursor, limit + 1)
        counts = await tx.fetchrow('''SELECT count(*) AS total, count(*) FILTER (WHERE read_at IS NULL) AS unread
            FROM l07_business_notices WHERE organization_id=$1 AND cleared_at IS NULL''', business)
    return {'organization_id': str(business), 'items': [project(row) for row in rows[:limit]],
            'unread_count': counts['unread'], 'total_count': counts['total'],
            'next_cursor': str(rows[limit - 1]['id']) if len(rows) > limit else None}


async def mutate(organization_id, notice_id, action, body, request, key):
    business = await business_staff(request, organization_id)
    fingerprint = hashlib.sha256(f'{business}:{notice_id}:{action}:{body.expected_revision}'.encode()).hexdigest()
    # Read and clear belong to the whole business, like a team inbox: one person's action shows for every colleague.
    async with unit_of_work(request.app.state.pool, lock_key='business-notice-operation:' + str(business)) as tx:
        prior = await tx.fetchrow('''SELECT request_hash,result FROM l07_business_notice_operations
            WHERE organization_id=$1 AND idempotency_key=$2''', business, key)
        if prior:
            if prior['request_hash'] != fingerprint:
                raise PublicError('idempotency_conflict', 'Request key fields differ.', status=409,
                    details={'en': 'Use the original action reference.', 'ar': 'استخدم مرجع الإجراء الأصلي.'})
            return json.loads(prior['result'])
        row = await tx.fetchrow('SELECT revision FROM l07_business_notices WHERE id=$1 AND organization_id=$2 FOR UPDATE',
            notice_id, business)
        if row is None:
            raise PublicError('not_found', 'Notice not found.', status=404)
        if row['revision'] != body.expected_revision:
            raise PublicError('stale_revision', 'Reload the current notice.', status=409)
        column = 'read_at' if action == 'read' else 'cleared_at'
        updated = await tx.fetchrow(f'''UPDATE l07_business_notices SET {column}=COALESCE({column},now()),revision=revision+1
            WHERE id=$1 RETURNING *''', notice_id)
        encoded = json.dumps(project(updated), default=lambda value: value.isoformat())
        await tx.execute('INSERT INTO l07_business_notice_operations VALUES($1,$2,$3,$4::jsonb)',
            business, key, fingerprint, encoded)
        return json.loads(encoded)


@router.post('/v1/inbox/businesses/{organization_id}/{notice_id}/read')
async def mark_read(organization_id: UUID, notice_id: UUID, body: NoticeMutation, request: Request, key=Depends(idempotency)):
    return await mutate(organization_id, notice_id, 'read', body, request, key)


@router.post('/v1/inbox/businesses/{organization_id}/{notice_id}/clear')
async def clear(organization_id: UUID, notice_id: UUID, body: NoticeMutation, request: Request, key=Depends(idempotency)):
    return await mutate(organization_id, notice_id, 'clear', body, request, key)
