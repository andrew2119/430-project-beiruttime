"""Audit references Service Operations keeps for one business, read only from existing records."""
import json
import os
from uuid import UUID

import asyncpg
from fastapi import APIRouter, HTTPException, Query, Request, Response
from bt_bulkheads import DependencyClient, Unavailable
from bt_runtime.principal import current_principal
from bt_contracts.comms.audit_references.models import AuditReference
from bt_contracts.comms.audit_references.owner import may_read, owner_page, query_from, reference

router = APIRouter(prefix='/internal/v1/audit-references', tags=['audit references'])

# Each record below is written by a person for one business and only ever added.
# Reduction and fit operation ids come from the request, so one id could repeat across them; the first source keeps it.
REFS = r"""refs AS (
  SELECT DISTINCT ON (organization_id, operation_id) * FROM (
    SELECT 1 AS priority, a.id AS operation_id, i.order_id AS subject_id, NULL::uuid AS watch_id, a.actor_id,
           i.organization_id, a.revision - 1 AS expected_revision, 'accepted' AS state, a.revision,
           a.created_at AS occurred_at, 'record_changed' AS reason_code, a.record_id AS reason_reference,
           NULL::text AS pending_reason, NULL::uuid AS next_actor, NULL::timestamptz AS next_review_at
    FROM technical_intake_audit a
    JOIN technical_intakes i ON i.id = a.record_id
    UNION ALL
    SELECT 2, r.operation_id, (r.result->>'subject_id')::uuid, (r.result->>'watch_id')::uuid, r.actor_id,
           r.organization_id, (r.result->>'expected_revision')::bigint,
           CASE WHEN r.result->>'state' = 'unresolved' THEN 'pending' ELSE 'accepted' END,
           (r.result->>'revision')::bigint, r.created_at,
           CASE WHEN r.result->>'state' = 'unresolved' THEN 'awaiting_owner' ELSE 'record_changed' END,
           r.record_id,
           CASE WHEN r.result->>'state' = 'unresolved' THEN 'owner_pending' END,
           CASE WHEN r.result->>'state' = 'unresolved' THEN (r.result->>'next_actor')::uuid END,
           CASE WHEN r.result->>'state' = 'unresolved' THEN (r.result->>'next_review_at')::timestamptz END
    FROM reduction_operations r
    WHERE r.result->>'state' IN ('requested', 'recorded', 'unresolved')
    UNION ALL
    SELECT 3, f.operation_id, (f.result->>'subject_id')::uuid, (f.result->>'watch_id')::uuid, f.actor_id,
           f.organization_id, (f.result->>'expected_revision')::bigint, 'accepted', (f.result->>'revision')::bigint,
           o.created_at, 'record_changed', f.operation_id, NULL, NULL, NULL
    FROM l25_fit_operations f
    JOIN l25_fit_outbox o ON o.operation_id = f.operation_id
    WHERE f.result->>'state' = 'recorded'
  ) raw
  WHERE subject_id IS NOT NULL
    AND revision BETWEEN 1 AND 9007199254740991 AND expected_revision BETWEEN 0 AND 9007199254740991
    AND (state <> 'pending' OR (next_actor IS NOT NULL AND next_review_at IS NOT NULL))
  ORDER BY organization_id, operation_id, priority
)"""
SCOPE = """organization_id = $1 AND occurred_at >= $2 AND occurred_at < $3
  AND ($4::uuid IS NULL OR actor_id = $4) AND ($5::uuid IS NULL OR subject_id = $5)
  AND ($6::text IS NULL OR state = $6)"""
REVISION = 'WITH ' + REFS + ' SELECT 1 + count(*) FROM refs WHERE organization_id = $1'
TOTAL = 'WITH ' + REFS + ' SELECT count(*) FROM refs WHERE ' + SCOPE
PAGE = ('WITH ' + REFS + ' SELECT * FROM refs WHERE ' + SCOPE
        + ' ORDER BY occurred_at DESC, operation_id::text COLLATE "C" DESC LIMIT $7 OFFSET $8')
ONE = 'WITH ' + REFS + ' SELECT * FROM refs WHERE organization_id = $1 AND operation_id = $2'
FAILURES = (asyncpg.PostgresError, asyncpg.InterfaceError, OSError, TimeoutError)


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


def snapshot(connection):
    return connection.transaction(isolation='repeatable_read', readonly=True)


@router.get('')
async def listing(request: Request, response: Response):
    try:
        q = query_from(request.query_params)
    except ValueError:
        raise HTTPException(422) from None
    p = await reader(request, q.organization_id)
    scope = (q.organization_id, q.after, q.before, q.actor_id, q.resource_id, q.outcome)
    try:
        async with request.app.state.pool.acquire() as connection:
            async with snapshot(connection):
                await connection.execute("SET LOCAL statement_timeout = '400ms'")
                revision = await connection.fetchval(REVISION, q.organization_id)
                if q.expected_revision is not None and q.expected_revision != revision:
                    raise HTTPException(409)
                total = await connection.fetchval(TOTAL, *scope)
                rows = await connection.fetch(PAGE, *scope, q.limit, q.offset)
    except FAILURES:
        raise HTTPException(503) from None
    response.headers['Cache-Control'] = 'no-store'
    return owner_page(q, p.actor.subject_id, revision, total, [reference(row) for row in rows]).model_dump(mode='json')


@router.get('/operations/{operation_id}')
async def lookup(operation_id: UUID, request: Request, response: Response, organization_id: UUID,
                 expected_revision: int = Query(ge=1, le=9007199254740991)):
    await reader(request, organization_id)
    try:
        async with request.app.state.pool.acquire() as connection:
            async with snapshot(connection):
                await connection.execute("SET LOCAL statement_timeout = '400ms'")
                row = await connection.fetchrow(ONE, organization_id, operation_id)
    except FAILURES:
        raise HTTPException(503) from None
    if row is None:
        raise HTTPException(404)
    if row['revision'] != expected_revision:
        raise HTTPException(409)
    response.headers['Cache-Control'] = 'no-store'
    return AuditReference.model_validate_json(json.dumps(reference(row))).model_dump(mode='json')


async def run(app, stop):
    upstream = clients(app)
    try:
        await stop.wait()
    finally:
        for client in upstream.values():
            await client.aclose()
