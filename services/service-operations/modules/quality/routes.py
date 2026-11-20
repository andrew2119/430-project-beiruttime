"""Bounded private quality commands and current acknowledged evidence."""
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import ValidationError
from bt_contracts_core.errors import PublicError
import asyncio

from .core import contract, Refused
from .postgres import Store, acknowledgement, decoded
from .provider import check_job_scope, current, job_authority, reviewer_authority
from service_app.repair_scope import repair_scope_current
from service_app.sources import principal


# Authorized work supports at most 100 accepted lines. Each line has up to
# 33 checks with 2,120 characters each, at up to four UTF-8 bytes per
# printable character. Allow space for JSON structure and command fields.
MAX_RECORD_BYTES = 32 * 1024 * 1024
record_slot = asyncio.Semaphore(1)

router = APIRouter(prefix='/internal/v1/quality')


async def read_record(request):
    content = bytearray()
    try:
        async with asyncio.timeout(10):
            async for chunk in request.stream():
                if len(content) + len(chunk) > MAX_RECORD_BYTES:
                    raise HTTPException(413)
                content.extend(chunk)
    except TimeoutError:
        raise HTTPException(408) from None
    try:
        return contract.Record.model_validate_json(content)
    except ValidationError:
        raise HTTPException(422) from None


def refused(error):
    code = str(error)
    raise PublicError(code, 'The quality operation could not be completed.',
                      status=403 if code == 'denied' else 409) from None


@router.post('/records')
async def record(request: Request, actor=Depends(principal)):
    if record_slot.locked():
        raise HTTPException(503, headers={'Retry-After': '1'})
    async with record_slot:
        return await record_current(await read_record(request), request, actor)


async def record_current(body, request, actor):
    if (body.actor_id, body.organization_id) != (actor.actor.subject_id, actor.actor.organization_id):
        raise HTTPException(403)
    store = Store(request.app.state.pool)
    try:
        try:
            job = await job_authority(request, actor, body)
        except (TimeoutError, ConnectionError):
            deadline = await reviewer_authority(request, actor, body)
            return await store.pending(body, authority_deadline=deadline)
        try:
            facts = await current(request, actor, body.job_id, body.organization_id, job=job)
        except (TimeoutError, ConnectionError):
            deadline = check_job_scope(job, body)
            return await store.pending(body, authority_deadline=deadline)
        return await store.record(body, facts, datetime.now(timezone.utc))
    except (TimeoutError, ConnectionError):
        raise HTTPException(503) from None
    except Refused as error:
        refused(error)


@router.get('/jobs/{job_id}/current')
async def latest(job_id: UUID, request: Request, operation_id: UUID | None = None, actor=Depends(principal)):
    try:
        org = actor.actor.organization_id
        facts = await current(request, actor, job_id, org)
        return await Store(request.app.state.pool).current(
            job_id, org, facts, datetime.now(timezone.utc), operation_id=operation_id)
    except (TimeoutError, ConnectionError):
        raise HTTPException(503) from None
    except Refused as error:
        refused(error)


@router.get('/operations/{operation_id}')
async def operation(operation_id: UUID, request: Request, job_id: UUID | None = None, actor=Depends(principal)):
    org = actor.actor.organization_id
    # Follow-up is separate from the immutable acknowledgement.
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow('''SELECT o.job,o.command,o.receipt,f.body AS followup
            FROM quality_operations o LEFT JOIN quality_followups f
                ON f.operation=o.operation AND f.resolved_at IS NULL
            WHERE o.operation=$1 AND o.organization=$2 AND o.actor=$3''',
            operation_id, org, actor.actor.subject_id)
    if not row or (job_id is not None and job_id != row['job']):
        raise HTTPException(404)
    command = contract.Record.model_validate(decoded(row['command']))
    retained = decoded(row['receipt'])
    historical = retained['state'] != 'pending'
    try:
        try:
            await job_authority(request, actor, command, historical=historical)
        except (TimeoutError, ConnectionError):
            if historical and row['followup'] is None:
                raise
            await reviewer_authority(request, actor, command, historical=historical)
        await Store(request.app.state.pool).require_independent_reviewer(command)
        if row['followup'] is not None:
            return decoded(row['followup'])
        if historical:
            return acknowledgement(row['command'], retained)
        return retained
    except (TimeoutError, ConnectionError):
        raise HTTPException(503) from None
    except Refused as error:
        refused(error)


@router.get('/jobs/{job_id}/lines')
async def lines(job_id: UUID, request: Request, offset: int = 0, limit: int = 5, actor=Depends(principal)):
    if offset < 0 or offset > 1000 or limit != 5:
        raise HTTPException(422)
    facts, _ = await preparation(request, actor, job_id)
    return line_page(facts, offset, limit)


async def preparation(request, actor, job_id, *, include_revision=False):
    org = actor.actor.organization_id
    try:
        facts = await current(request, actor, job_id, org)
        if not contract.current_matches(facts, facts, datetime.now(timezone.utc)):
            raise HTTPException(403)
        revision = None
        if facts.repair_scope or include_revision:
            async with request.app.state.pool.acquire() as tx, tx.transaction(
                    isolation='repeatable_read', readonly=True):
                if facts.repair_scope and not await repair_scope_current(
                        tx, facts, facts.source_revision, facts.repair_scope, facts.required_line_ids):
                    raise Refused('stale_repair_scope')
                if include_revision:
                    revision = await tx.fetchval(
                        'SELECT revision FROM quality_records WHERE organization=$1 AND job=$2', org, job_id)
        if not contract.current_matches(facts, facts, datetime.now(timezone.utc)):
            raise HTTPException(403)
        return facts, revision
    except (TimeoutError, ConnectionError):
        raise HTTPException(503) from None
    except Refused as error:
        refused(error)


def line_page(facts, offset, limit):
    ordered = sorted(facts.required_line_ids, key=str)
    return {'schema_version': 'quality.v1', 'offset': offset, 'limit': limit,
            'scope_revision': facts.scope_revision, 'work_revision': facts.work_revision,
            'lines': [{'line_id': str(line), 'test_keys': sorted(facts.required_tests[line])}
                      for line in ordered[offset:offset+limit]], 'total': len(ordered)}


@router.get('/jobs/{job_id}/context')
async def context(job_id: UUID, request: Request, actor=Depends(principal)):
    facts, revision = await preparation(request, actor, job_id, include_revision=True)
    page = line_page(facts, 0, 5)
    return {**facts.model_dump(mode='json', include=set(contract.Binding.model_fields) | {'actor_id'}),
            'expected_revision': revision or 0, 'total': page['total'],
            'line_ids': [line['line_id'] for line in page['lines']],
            'test_keys': {line['line_id']: line['test_keys'] for line in page['lines']}}
