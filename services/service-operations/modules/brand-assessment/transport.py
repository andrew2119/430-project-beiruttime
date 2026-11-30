"""Transactional assessment commands and bounded current assessment producer."""
import json
from uuid import UUID
from contextlib import asynccontextmanager
from functools import partial
from fastapi import APIRouter, Depends, HTTPException, Request
from bt_runtime.app.db import unit_of_work
from bt_contracts.service.brand_assessment.v1 import Command
from service_app.sources import principal, service
from .database import Database
from .postgres import Store, Rejected, quote_ready
from .provider import Provider
from .recovery import recover

router = APIRouter()


@asynccontextmanager
async def store_for(request):
    provider = Provider(request)
    # Claims and operation identifiers are globally unique. Serialize their short
    # preparation transaction together so concurrent keys cannot replace claims.
    async with unit_of_work(request.app.state.pool, lock_key='brand-assessment:commands') as tx:
        yield Store(Database(tx), provider.resolve, provider.followup, provider.replacement)


def failure(error):
    code = str(error)
    status = {'unavailable': 503, 'denied': 403, 'assessment_scope_required': 422,
              'optional_scope_not_allowed': 422}.get(code, 409)
    raise HTTPException(status, detail={'code': code}) from None


async def deliver_correction(request, actor, subject_id, operation_id):
    stores = partial(store_for, request)

    async def authority(person, organization, subject):
        async with stores() as store:
            return await store.authority(person, organization, subject,
                                         correction_operation=operation_id)

    send = partial(Provider(request).request_correction, authority=authority)
    return await recover(stores, str(actor.actor.subject_id),
                         str(actor.actor.organization_id), subject_id, operation_id,
                         send)


@router.post('/v1/brand-assessments/{subject_id}/commands')
async def command(subject_id: str, body: Command, request: Request, actor=Depends(principal)):
    if (body.actor_id, body.organization_id, body.subject_id) != (str(actor.actor.subject_id), str(actor.actor.organization_id), subject_id):
        raise HTTPException(403)
    try:
        async with store_for(request) as store:
            result = await store.command(body)
        if body.kind == 'correct' and result.get('pending_reason'):
            progress = await deliver_correction(request, actor, subject_id, body.operation_id)
            if progress.get('operation_id') == body.operation_id:
                return progress
        return result
    except (TimeoutError, ConnectionError):
        raise HTTPException(503) from None
    except Rejected as error:
        failure(error)


@router.get('/v1/brand-assessments/{subject_id}')
async def record(subject_id: str, request: Request, actor=Depends(principal)):
    try:
        async with store_for(request) as store:
            return await store.read(str(actor.actor.subject_id), str(actor.actor.organization_id), subject_id)
    except (TimeoutError, ConnectionError):
        raise HTTPException(503) from None
    except Rejected as error:
        failure(error)


@router.get('/v1/brand-assessments/{subject_id}/operations/{operation_id}')
async def operation(subject_id: str, operation_id: str, request: Request, actor=Depends(principal)):
    try:
        async with store_for(request) as store:
            result = await store.lookup(str(actor.actor.subject_id), str(actor.actor.organization_id), subject_id, operation_id)
            if result is None:
                raise HTTPException(404)
        if result.get('kind') == 'correct' and result['state'] == 'correction_pending':
            progress = await deliver_correction(request, actor, subject_id, operation_id)
            if progress.get('operation_id') == operation_id:
                return progress
        return result
    except (TimeoutError, ConnectionError):
        raise HTTPException(503) from None
    except Rejected as error:
        failure(error)


@router.get('/internal/v1/brand-assessments/{assessment_id}/current')
async def current(assessment_id: str, request: Request):
    service(request, {'pricing', 'catalog'})
    try:
        async with store_for(request) as store:
            row = (await store.db.execute("""
                SELECT record.body FROM l17_records record
                JOIN l17_receipts receipt
                  ON receipt.operation = record.body::jsonb->>'operation_id'
                 AND receipt.body::jsonb = record.body::jsonb
                WHERE record.body::jsonb->>'assessment_id' = ?
                """, (assessment_id,))).fetchone()
            if not row:
                raise HTTPException(404)
            saved = json.loads(row[0])
            facts = await store.authority(saved['claimant'], saved['organization_id'], saved['subject_id'])
            if (facts['request_state'] != 'submitted'
                    or saved.get('source_assignment_revision') != facts['assignment_revision']
                    or any(saved.get(key) != facts.get(key) for key in ('base_id', 'caliber_id', 'option_snapshots'))):
                raise HTTPException(409)
            current = await store._read(saved['claimant'], saved['organization_id'], saved['subject_id'], facts)
            if current.get('assessment_id') != assessment_id or not quote_ready(current):
                raise HTTPException(409, detail={'code': 'assessment_not_quote_ready'})
            try:
                lines = [{**line, 'id': str(UUID(line['id']))} for line in current['lines']]
            except (KeyError, AttributeError, TypeError, ValueError):
                raise HTTPException(409) from None
            line_ids = [line['id'] for line in lines]
            if len(set(line_ids)) != len(line_ids):
                raise HTTPException(409)
            return {**{key: current[key] for key in (
                        'request_revision', 'watch_id', 'watch_revision', 'organization_id',
                        'assignment_revision', 'capability_revision', 'assessor_id', 'technical_summary',
                    )}, 'id': assessment_id, 'revision': current['assessment_revision'],
                    'request_id': current['subject_id'], 'buyer_id': facts['buyer_id'],
                    'brand_id': saved['organization_id'],
                    'source_assignment_revision': facts['assignment_revision'],
                    'current': True, 'currency': 'USD', 'status': 'feasible',
                    **{key: facts[key] for key in ('qualified', 'assignment_current',
                       'approver_id', 'approval_assignment_current')},
                    'lines': lines, 'line_ids': line_ids}
    except (TimeoutError, ConnectionError):
        raise HTTPException(503) from None
    except Rejected as error:
        failure(error)


@router.post('/v1/brand-assessments/{subject_id}/operations/{operation_id}/recovery')
async def recovery(subject_id: str, operation_id: str, request: Request, actor=Depends(principal)):
    try:
        return await deliver_correction(request, actor, subject_id, operation_id)
    except (TimeoutError, ConnectionError):
        raise HTTPException(503) from None
    except Rejected as error:
        failure(error)
