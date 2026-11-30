"""Brand staff choose who assesses, approves, checks and recovers a customization request; Catalog keeps it."""
import hashlib
import json
from uuid import UUID, uuid4

from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from .dependencies import candidates, current_staff, request_facts
from .relay import PEOPLE, decoded, settle

router = APIRouter(tags=['customization-assignments'])


class Assignment(BaseModel):
    model_config = ConfigDict(extra='forbid')
    request_revision: StrictInt = Field(ge=1, le=2147483647)
    expected_binding_revision: StrictInt = Field(ge=0, le=2147483647)
    assessor_id: UUID
    approver_id: UUID
    quality_reviewer_id: UUID
    recovery_operator_id: UUID


REFUSALS = {
    'stale_revision': 'This request changed. Reload it and choose again.',
    'decision_pending': 'The brand is deciding on this request, so its people cannot change now.',
    'watch_binding': "The buyer's watch changed. Reload the request and choose again.",
}


def operation_key(value):
    if not value or len(value) > 100 or any(ord(c) < 33 or ord(c) > 126 for c in value):
        raise PublicError('idempotency_required', 'Provide one stable Idempotency-Key.', status=422)
    return value


def assignment_view(row):
    if row is None:
        return None
    return {'operation_id': str(row['operation_id']), 'request_id': str(row['request_id']), 'state': row['state'],
            'reason': row['reason'], **{name: str(row[name]) for name in PEOPLE},
            'binding': decoded(row['result']) if row['result'] is not None else None,
            'created_at': row['created_at'].isoformat()}


def answer(row):
    view = assignment_view(row)
    if row['state'] == 'refused':
        raise PublicError(row['reason'] if row['reason'] in REFUSALS else 'assignment_refused',
                          REFUSALS.get(row['reason'], 'These people could not be assigned to the request.'),
                          status=409, details={'operation_id': view['operation_id']})
    return JSONResponse(view, status_code=200 if row['state'] == 'assigned' else 202)


@router.get('/v1/customization-assignments/{request_id}')
async def current(request_id: UUID, request: Request, identity=current_staff):
    facts = await request_facts(request, identity, request_id)
    people = await candidates(request, identity, facts['buyer_id'])
    async with request.app.state.pool.acquire() as tx:
        latest = await tx.fetchrow(
            'SELECT * FROM l17_request_assignments WHERE request_id=$1 ORDER BY source_revision DESC LIMIT 1', request_id)
    return {**facts, 'candidates': people, 'assignment': assignment_view(latest)}


@router.post('/v1/customization-assignments/{request_id}')
async def assign(request_id: UUID, body: Assignment, request: Request, identity=current_staff,
                 idempotency_key: str | None = Header(None, alias='Idempotency-Key')):
    key = operation_key(idempotency_key)
    actor = UUID(str(identity.actor_id))
    digest = hashlib.sha256(json.dumps({'request_id': str(request_id), 'organization_id': str(identity.organization_id),
                                        **body.model_dump(mode='json')},
                                       sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    pool = request.app.state.pool

    async def prior(tx):
        row = await tx.fetchrow('SELECT * FROM l17_request_assignments WHERE actor_id=$1 AND idempotency_key=$2',
                                actor, key)
        if row is not None and row['digest'] != digest:
            raise PublicError('idempotency_conflict', 'This operation key has different content.', status=409)
        return row

    async with pool.acquire() as tx:
        retained = await prior(tx)
    if retained is None:
        facts = await request_facts(request, identity, request_id)
        reviewers = {body.assessor_id, body.approver_id, body.quality_reviewer_id}
        chosen = reviewers | {body.recovery_operator_id}
        if len(reviewers) != 3:
            raise PublicError('people_not_distinct',
                              'Choose three different people to assess, approve and check quality.', status=422)
        if facts['buyer_id'] in {str(person) for person in chosen}:
            raise PublicError('buyer_assigned', 'The buyer cannot handle their own request.', status=422)
        if facts['watch_id'] is None:
            raise PublicError('watch_required',
                              "The buyer's watch must be linked to the request before people are assigned.", status=409)
        if (facts['request_revision'] != body.request_revision
                or facts['binding_revision'] != body.expected_binding_revision):
            raise PublicError('stale_revision', REFUSALS['stale_revision'], status=409)
        staff = {person['subject_id'] for person in await candidates(request, identity, facts['buyer_id'])}
        if any(str(person) not in staff for person in chosen):
            raise PublicError('not_current_staff', 'Choose people who currently handle jobs for this brand.', status=422)
        async with unit_of_work(pool, lock_key=f'l17-assignment:{actor}:{key}') as tx:
            retained = await prior(tx)
            if retained is None:
                await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', f'l17-assignment-request:{request_id}')
                if await tx.fetchval(
                        "SELECT 1 FROM l17_request_assignments WHERE request_id=$1 AND state='pending'", request_id):
                    raise PublicError('assignment_pending',
                                      'An earlier choice is still being saved. Try again in a moment.', status=409)
                source = await tx.fetchval(
                    'SELECT coalesce(max(source_revision),0)+1 FROM l17_request_assignments WHERE request_id=$1',
                    request_id)
                retained = await tx.fetchrow(
                    """INSERT INTO l17_request_assignments(operation_id,actor_id,idempotency_key,digest,request_id,
                    organization_id,buyer_id,watch_id,request_revision,expected_binding_revision,source_revision,
                    assessor_id,approver_id,quality_reviewer_id,recovery_operator_id)
                    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *""",
                    uuid4(), actor, key, digest, request_id, identity.organization_id, UUID(facts['buyer_id']),
                    UUID(facts['watch_id']), body.request_revision, body.expected_binding_revision, source,
                    body.assessor_id, body.approver_id, body.quality_reviewer_id, body.recovery_operator_id)
    if retained['state'] == 'pending':
        await settle(request.app, retained['operation_id'])
        async with pool.acquire() as tx:
            retained = await tx.fetchrow('SELECT * FROM l17_request_assignments WHERE operation_id=$1',
                                         retained['operation_id'])
    return answer(retained)
