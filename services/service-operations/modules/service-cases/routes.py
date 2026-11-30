"""A care business writes its diagnosis of a customer's saved care request, and Pricing prices it.

Pricing holds a diagnosis for the moment its customer agrees to a price, so what is agreed cannot change underneath."""
import json
from typing import Literal
from uuid import UUID, uuid4, uuid5
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import require_scope
from .dependencies import member, pricing_service

WRITE = 'business.jobs.write'
READ = 'business.records.read'
HOLD_SECONDS = 60
LIST_LIMIT = 50
# The request as its customer has it saved now: the same business, at the same revision.
CURRENT = '''LEFT JOIN directory_choices c ON c.id=d.case_id AND c.organization_id=d.organization_id
    AND c.revision=d.case_revision AND c.purpose='servicing' '''
# Each business keeps its own. This is the one of the business that has the request now; when that business has
# written none, the newest, which never reads as current.
SOURCE = f'''SELECT d.*,c.id IS NOT NULL AS current FROM service_case_diagnoses d {CURRENT}
    LEFT JOIN directory_choices h ON h.id=d.case_id AND h.organization_id=d.organization_id AND h.purpose='servicing'
    WHERE d.case_id=$1 ORDER BY h.id IS NULL,d.updated_at DESC LIMIT 1'''

router = APIRouter(prefix='/v1/service-cases', tags=['service cases'])
internal = APIRouter(prefix='/internal/v1/service-cases', tags=['internal'], dependencies=[Depends(pricing_service)])


class Line(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    label: str = Field(min_length=1, max_length=160)
    kind: Literal['part', 'labor']
    mandatory: StrictBool


class Diagnosis(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    case_revision: int = Field(ge=1, strict=True)
    expected_revision: int = Field(ge=0, strict=True)
    diagnosis: str = Field(min_length=1, max_length=2000)
    lines: list[Line] = Field(min_length=1, max_length=40)


class Operation(BaseModel):
    model_config = ConfigDict(extra='forbid')
    operation: str = Field(min_length=8, max_length=200)


class Hold(Operation):
    assessment_id: UUID
    revision: int = Field(ge=1, strict=True)


def changed():
    return PublicError('source_changed', 'This request or its diagnosis changed. Reload it.', status=409)


def held():
    return PublicError('diagnosis_held', 'The customer is agreeing to a price for this diagnosis. Try again in a minute.',
                       status=409)


def record(row):
    return {'case_id': str(row['case_id']), 'case_revision': row['case_revision'],
            'assessment_id': str(row['assessment_id']), 'revision': row['revision'], 'diagnosis': row['diagnosis'],
            'lines': json.loads(row['lines']), 'updated_at': row['updated_at'].isoformat()}


def content(lines):
    return [{key: line[key] for key in ('label', 'kind', 'mandatory')} for line in lines]


@router.get('')
async def diagnoses(organization_id: UUID, request: Request,
                    case_id: list[UUID] = Query(default=[], max_length=LIST_LIMIT)):
    p = await member(request, organization_id)
    try:
        require_scope(p, READ, organization_id)
    except AccessDenied:
        require_scope(p, WRITE, organization_id)
    async with request.app.state.pool.acquire() as tx:
        # Requests still with this business. One its customer saved again since is marked, not hidden.
        rows = await tx.fetch('''SELECT d.*,c.revision=d.case_revision AS current FROM service_case_diagnoses d
            JOIN directory_choices c ON c.id=d.case_id AND c.organization_id=d.organization_id AND c.purpose='servicing'
            WHERE d.organization_id=$1 AND (cardinality($3::uuid[])=0 OR d.case_id=ANY($3::uuid[]))
            ORDER BY d.updated_at DESC,d.case_id LIMIT $2''',
            organization_id, LIST_LIMIT, case_id)
    # Never who the customer is.
    return {'items': [record(row) | {'current': row['current']} for row in rows]}


@router.put('/{case_id}/diagnosis')
async def diagnose(case_id: UUID, organization_id: UUID, body: Diagnosis, request: Request):
    p = await member(request, organization_id)
    require_scope(p, WRITE, organization_id)
    if not any(line.mandatory for line in body.lines):
        raise PublicError('required_line', 'Mark at least one line as required for the work.', status=422)
    actor = p.actor.subject_id
    lines = [line.model_dump() for line in body.lines]
    async with unit_of_work(request.app.state.pool, lock_key=f'service-case:{case_id}') as tx:
        choice = await tx.fetchrow('''SELECT actor_id,revision FROM directory_choices
            WHERE id=$1 AND organization_id=$2 AND purpose='servicing' FOR SHARE''', case_id, organization_id)
        if not choice:
            raise HTTPException(404)
        if choice['actor_id'] == actor:
            raise AccessDenied('A customer never writes the diagnosis of their own request')
        # It is saved against the request its writer saw, never one the customer has changed since.
        if body.case_revision != choice['revision']:
            raise changed()
        own = await tx.fetchrow('''SELECT *,held_until > clock_timestamp() AS held FROM service_case_diagnoses
            WHERE case_id=$1 AND organization_id=$2 FOR UPDATE''', case_id, organization_id)
        current = own['revision'] if own else 0
        stands = bool(own and own['case_revision'] == choice['revision']
                      and own['diagnosis'] == body.diagnosis and content(json.loads(own['lines'])) == lines)
        if body.expected_revision != current:
            # The same entry sent again answers with what it saved.
            if stands and current == body.expected_revision + 1 and own['author_id'] == actor:
                return record(own)
            raise changed()
        # Nothing differs from what stands, so it stays as it is: a new revision would read as new work.
        if stands:
            return record(own)
        if own and own['held']:
            raise held()
        assessment = own['assessment_id'] if own else uuid4()
        # The same list keeps its references, so work already agreed on it is still known as the same work.
        kept = json.loads(own['lines']) if own else []
        numbered = kept if content(kept) == lines else [
            {'id': str(uuid5(assessment, f'{current + 1}:{index}')), **line} for index, line in enumerate(lines)]
        saved = await tx.fetchrow('''INSERT INTO service_case_diagnoses(case_id,case_revision,assessment_id,revision,
            organization_id,buyer_id,author_id,diagnosis,lines) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
            ON CONFLICT(case_id,organization_id) DO UPDATE SET case_revision=$2,assessment_id=$3,revision=$4,
            buyer_id=$6,author_id=$7,diagnosis=$8,lines=$9::jsonb,held_operation=NULL,held_until=NULL,updated_at=clock_timestamp()
            RETURNING *''', case_id, choice['revision'], assessment, current + 1, organization_id, choice['actor_id'],
            actor, body.diagnosis, json.dumps(numbered))
    return record(saved)


@internal.get('/{case_id}/diagnosis')
async def priced_source(case_id: UUID, request: Request):
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow(SOURCE, case_id)
    if not row:
        raise HTTPException(404)
    lines = json.loads(row['lines'])
    return {'case_id': str(row['case_id']), 'case_revision': row['case_revision'], 'diagnosis_allowed': row['current'],
            'status': 'diagnosed', 'id': str(row['assessment_id']), 'revision': row['revision'],
            'current': row['current'], 'lines': lines, 'line_ids': [line['id'] for line in lines],
            'buyer_id': str(row['buyer_id']), 'organization_id': str(row['organization_id']), 'currency': 'USD',
            'diagnosis': row['diagnosis']}


@internal.post('/{case_id}/hold')
async def hold(case_id: UUID, body: Hold, request: Request):
    async with unit_of_work(request.app.state.pool) as tx:
        row = await tx.fetchrow('''SELECT *,held_until > clock_timestamp() AS held FROM service_case_diagnoses
            WHERE case_id=$1 AND assessment_id=$2 FOR UPDATE''', case_id, body.assessment_id)
        if not row or row['revision'] != body.revision:
            raise changed()
        if not await tx.fetchval(f'''SELECT c.id IS NOT NULL FROM service_case_diagnoses d {CURRENT}
                WHERE d.assessment_id=$1''', body.assessment_id):
            raise changed()
        if row['held'] and row['held_operation'] != body.operation:
            raise held()
        until = await tx.fetchval('''UPDATE service_case_diagnoses SET held_operation=$2,
            held_until=clock_timestamp()+make_interval(secs=>$3) WHERE assessment_id=$1 RETURNING held_until''',
            body.assessment_id, body.operation, float(HOLD_SECONDS))
    return {'case_id': str(case_id), 'held_until': until.isoformat()}


@internal.post('/{case_id}/release')
async def release(case_id: UUID, body: Operation, request: Request):
    async with unit_of_work(request.app.state.pool) as tx:
        released = await tx.fetchval('''UPDATE service_case_diagnoses SET held_operation=NULL,held_until=NULL
            WHERE case_id=$1 AND held_operation=$2 RETURNING true''', case_id, body.operation)
    return {'released': bool(released)}
