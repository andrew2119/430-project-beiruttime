"""Keep attributable service-watch evidence inside the native custody boundary."""

import asyncio
from hashlib import sha256
from uuid import UUID

from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import Module
from bt_runtime.principal import require_scope
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pathlib import Path

from service_app.orders_dependencies import principal, service
from service_app.orders_kernel import decoded, lock_order, lock_watch
from service_app.physical_attestations import HandoffAttestation, PhysicalEvidence, read_handoff
from service_app.request_body import command_body
from .native import refuse

router = APIRouter()
module = Module(id='L24.custody', root=Path(__file__).resolve().parents[1] / 'custody', routes=(),
                migrations=(), authorization=None, fixtures={}, hooks={}, workers=())
validate = module.load('domain.py:validate')
context_type = module.load('domain.py:Context')
proof_digest = module.load('domain.py:proof_digest')
instant = module.load('domain.py:instant')
CustodyError = module.load('domain.py:CustodyError')


def private(value):
    return JSONResponse(value, headers={'Cache-Control': 'no-store'})


@router.post('/v1/service-job-handoff-attestations')
async def attest(request: Request, actor=Depends(principal)):
    body = await command_body(request, dict, limit=16384)
    user, org = actor.actor.subject_id, actor.actor.organization_id
    try:
        validate(body, context_type(str(user), str(org) if org else None))
        order_id = UUID(body['subject_id'])
        p = body['proof']
        if p['signed_handoff'] is not True or p['source'] != 'approved_proof' or p['recipient'] != str(user):
            raise PermissionError('receipt_signer_required')
        proof = HandoffAttestation(operation_id=body['operation_id'], order_id=order_id,
            watch_id=UUID(p['watch_id']), watch_revision=body['watch_revision'], custody_revision=body['expected_revision'],
            action=body['action'], signer_id=user, recipient_id=user, proof_sha256=proof_digest(p), received_at=instant(p['received_at']))
    except (ValueError, TypeError, KeyError, CustodyError):
        raise refuse('handoff_invalid', 422) from None
    except PermissionError:
        raise refuse('handoff_denied', 403) from None
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await lock_order(tx, order_id)
            if order['order_kind'] not in ('service_job','customization_job') or order['watch_id'] != proof.watch_id:
                raise PermissionError('handoff_scope_denied')
            watch = await lock_watch(tx, proof.watch_id)
            if proof.action == 'job_intake':
                require_scope(actor, 'orders.intake', order['organization_id'])
                assigned = await tx.fetchval('SELECT assignee_id FROM l21_brand_jobs WHERE order_id=$1', order_id)
                if assigned != str(user):
                    raise PermissionError('handoff_scope_denied')
            elif user != order['buyer_id'] or org is not None:
                raise PermissionError('handoff_scope_denied')
            original = await read_handoff(tx, order_id, proof.watch_id, proof.operation_id)
            if original is not None:
                if original != proof:
                    raise refuse('operation_conflict', 409)
                return private(original.model_dump(mode='json'))
            current = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(order_id))) or {}
            if (watch['status'], watch['source_id'], watch['revision'], current.get('revision', 0)) != (
                'reserved', order_id, proof.watch_revision, proof.custody_revision,
            ) or proof.received_at > await tx.fetchval('SELECT clock_timestamp()'):
                raise refuse('handoff_stale', 409)
            saved = await tx.fetchval('''INSERT INTO l24_service_handoff_attestations VALUES($1,$2,$3,$4::jsonb)
               ON CONFLICT DO NOTHING RETURNING operation_id''', proof.operation_id, order_id, proof.watch_id, proof.model_dump_json())
            if saved is None:
                raise refuse('operation_conflict', 409)
            return private(proof.model_dump(mode='json'))
    except PermissionError:
        raise refuse('handoff_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('handoff_unavailable', 503) from None


@router.get('/internal/v1/service-job-handoff-attestations/{operation_id}')
async def lookup(operation_id: str, request: Request, order_id: UUID, watch_id: UUID):
    service(request, 'service-operations')
    if not 1 <= len(operation_id) <= 100:
        raise refuse('handoff_unknown', 404)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            proof = await read_handoff(tx, order_id, watch_id, operation_id)
            if proof is None:
                raise refuse('handoff_unknown', 404)
            return private(proof.model_dump(mode='json'))
    except (TimeoutError, ConnectionError, ValueError):
        raise refuse('handoff_unavailable', 503) from None


@router.post('/v1/service-watch-evidence')
async def record(request: Request, actor=Depends(principal)):
    body = await command_body(request, PhysicalEvidence)
    user = actor.actor.subject_id
    buyer_return = body.kind == 'unrepaired_handback'
    if buyer_return:
        if actor.actor.organization_id is not None or user != body.buyer_id:
            raise refuse('physical_evidence_denied', 403)
    else:
        require_scope(actor, 'orders.intake', body.organization_id)
    if (not buyer_return and user == body.buyer_id or len(body.observation.strip()) < 3
            or (body.kind == 'outside_intake') != (body.order_id is None)
            or (body.physical_condition is not None and body.kind!='outside_intake')):
        raise refuse('physical_evidence_denied', 403)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            if body.received_at > await tx.fetchval('SELECT clock_timestamp()'):
                raise refuse('physical_evidence_invalid', 422)
            if body.order_id is not None:
                order = await lock_order(tx, body.order_id)
                watch = await lock_watch(tx, body.watch_id)
                expected_source = order['commitment_successor_id'] or order['id'] if buyer_return else order['id']
                if ((order['watch_id'],order['organization_id'],order['buyer_id'],watch['source_id'],watch['revision']) !=
                     (body.watch_id,body.organization_id,body.buyer_id,expected_source,body.watch_revision)):
                    raise refuse('physical_evidence_denied', 403)
            absent = {'physical_condition'} if body.physical_condition is None else set()
            raw = body.model_dump_json(exclude=absent)
            value = body.model_dump(mode='json',exclude={'observation'} | absent) | {
                'signer_id':str(user),'recipient_id':str(user),'proof_sha256':sha256(raw.encode()).hexdigest()}
            import json
            row = await tx.fetchval('''INSERT INTO l24_service_watch_evidence AS prior VALUES($1,$2,$3::jsonb,$4)
                ON CONFLICT DO NOTHING RETURNING evidence_id''', body.evidence_id, body.operation_id, json.dumps(value), user)
            if row is None and decoded(await tx.fetchval('SELECT evidence FROM l24_service_watch_evidence WHERE evidence_id=$1', body.evidence_id)) != value:
                raise refuse('operation_conflict', 409)
            return private(value)
    except (TimeoutError, ConnectionError):
        raise refuse('physical_evidence_unavailable', 503) from None
