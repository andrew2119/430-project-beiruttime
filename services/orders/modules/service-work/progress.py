"""Fence native Order facts through the admitted service-work transaction."""

import asyncio
import hashlib
from datetime import timedelta
from typing import Annotated, Literal
from uuid import UUID

from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Request
from pydantic import AwareDatetime, Field, StrictInt, TypeAdapter, ValidationError

from service_app.cancellation_decisions import requested as cancellation_requested
from service_app.orders_dependencies import service
from service_app.orders_kernel import decoded, dispute_held, lock_watch
from service_app.service_work import active_hold, job_intake
from .native import actor_authority, error, load_job, private

router = APIRouter()
Revision = Annotated[StrictInt, Field(ge=1, lt=2**31)]


class Binding(Contract):
    operation_id: UUID
    job_id: UUID
    actor_id: UUID
    organization_id: UUID
    watch_id: UUID
    source_revision: Revision
    quote_id: UUID
    quote_revision: Revision
    policy_revision: Revision
    scope_revision: Revision
    assignment_revision: Revision
    kind: Literal['progress', 'material_change', 'loss', 'damage', 'waiting_parts', 'waiting_customer', 'declined_return']
    line_ids: list[UUID] = Field(max_length=100)


class RequestFence(Contract):
    schema_version: Literal[1]
    hold_until: AwareDatetime
    binding: Binding


def check_binding(body, order, job, allocation, receipt, watch):
    if ((job['watch_id'], job['quote_id'], job['quote_revision'], allocation['policy_revision'],
         receipt['expected_revision']) != (body.watch_id, body.quote_id, body.quote_revision,
                                           body.policy_revision, body.scope_revision)
            or watch['source_id'] != order['id'] or watch['status'] != 'reserved'):
        raise error('work_binding_changed', 409)
    submitted = {str(line) for line in body.line_ids}
    if len(submitted) != len(body.line_ids) or not submitted <= set(allocation['accepted_line_ids']):
        raise error('work_lines_invalid', 409)


@router.post('/internal/v1/service-work-incident-admissions')
async def admit_incident(request: Request):
    service(request, 'service-operations')
    from service_app.request_body import command_body
    body = await command_body(request, Binding)
    if body.kind not in ('loss', 'damage'):
        raise error('incident_binding_required', 422)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order, job, allocation, receipt = await load_job(tx, body.job_id, body.organization_id)
            watch = await lock_watch(tx, order['watch_id'])
            check_binding(body, order, job, allocation, receipt, watch)
            intake = await job_intake(tx, order, incident_access=True)
            if (not intake or intake.get('job_id') != str(body.job_id)
                    or intake.get('watch_revision') != watch['revision'] or not intake.get('receipt_source_id')):
                raise error('job_custody_unavailable', 409)
            submitted = body.model_dump(mode='json')
            proof = await actor_authority(request, tx, 'incident_admission', body.actor_id, order, job,
                allocation, receipt, incident=submitted, custody_receipt_id=intake['receipt_source_id'])
            if (proof.get('allowed') is not True
                    or any(type(proof.get(key)) is not int or proof[key] != submitted[key]
                           for key in ('assignment_revision', 'source_revision', 'scope_revision'))):
                raise error('incident_admission_denied', 403)
            deadline = TypeAdapter(AwareDatetime).validate_python(proof.get('valid_until'))
            responsible = proof.get('responsible_actor_id')
            if not isinstance(responsible, str) or str(UUID(responsible)) != responsible:
                raise ConnectionError('incident_responsibility_unconfirmed')
            assigned = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE',
                                         order['id'])
            if assigned is None or assigned != UUID(responsible):
                raise error('incident_responsibility_changed', 409)
            now = await tx.fetchval('SELECT clock_timestamp()')
            if not now < deadline <= now + timedelta(seconds=5):
                raise error('work_fence_deadline', 409)
            await tx.execute('DELETE FROM l24_service_work_incident_admissions WHERE valid_until<=clock_timestamp()')
            row = await tx.fetchrow('''INSERT INTO l24_service_work_incident_admissions
                VALUES($1,$2,$3::jsonb,$4,$5) ON CONFLICT(operation_id) DO UPDATE SET valid_until=EXCLUDED.valid_until
                WHERE l24_service_work_incident_admissions.binding=EXCLUDED.binding
                AND l24_service_work_incident_admissions.custody_receipt_id=EXCLUDED.custody_receipt_id
                RETURNING operation_id''', body.operation_id, body.job_id, body.model_dump_json(),
                intake['receipt_source_id'], deadline)
            if row is None:
                raise error('operation_conflict', 409)
            return private({'operation_id': str(body.operation_id), 'valid_until': deadline.isoformat(),
                            'responsible_actor_id': responsible})
    except PermissionError:
        raise error('incident_admission_denied', 403) from None
    except (ConnectionError, TimeoutError, ValueError, KeyError):
        raise error('incident_admission_unavailable', 503) from None


@router.post('/internal/v1/service-work-fences')
async def fence(request: Request):
    service(request, 'service-operations')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 8192:
            raise error('work_fence_too_large', 413)
        raw.extend(chunk)
    try:
        intent = TypeAdapter(RequestFence).validate_json(raw)
    except ValidationError:
        raise error('work_fence_invalid', 422) from None
    body = intent.binding
    if body.kind == 'declined_return':
        # The paid-work path cannot attest a declined service decision or an approved return.
        raise error('declined_scope_unavailable', 503)
    fingerprint = hashlib.sha256(raw).hexdigest()
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order, job, allocation, receipt = await load_job(tx, body.job_id, body.organization_id)
            watch = await lock_watch(tx, order['watch_id'])
            check_binding(body, order, job, allocation, receipt, watch)
            incident = body.kind in ('loss', 'damage')
            received = body.model_dump(mode='json')
            if incident:
                admission = await tx.fetchrow('''SELECT valid_until,binding,custody_receipt_id
                    FROM l24_service_work_incident_admissions WHERE job_id=$1 AND operation_id=$2''',
                    body.job_id, body.operation_id)
                if admission is None:
                    raise error('incident_admission_unavailable', 503)
                if decoded(admission['binding']) != received:
                    raise error('work_assignment_changed', 409)
                custody_receipt_id = admission['custody_receipt_id']
            else:
                admission = await tx.fetchrow('''SELECT valid_until,binding FROM l24_service_work_admissions
                    WHERE job_id=$1 AND actor_id=$2''', body.job_id, body.actor_id)
                if admission is None:
                    raise error('work_assignment_unavailable', 503)
                expected = decoded(admission['binding'])
                fields = ('watch_id','organization_id','source_revision','quote_id','quote_revision',
                          'policy_revision','scope_revision','assignment_revision')
                if any(expected.get(key) != received[key] for key in fields):
                    raise error('work_assignment_changed', 409)
                custody_receipt_id = expected['custody_receipt_id']
            intake = await job_intake(tx, order, incident_access=incident)
            if (intake is None or (intake.get('job_id'), intake.get('watch_revision'), intake.get('receipt_source_id')) != (
                str(body.job_id), watch['revision'], custody_receipt_id,
            )):
                raise error('job_custody_unavailable', 409)
            if not incident:
                if (await cancellation_requested(tx,order['id']) or await active_hold(tx, order['id'])
                        or await dispute_held(tx, order['id'])):
                    raise error('job_held', 409)
                paid = await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l13_journal_groups g
                    JOIN l13_payment_origins p ON p.posting_id=g.id WHERE g.order_id=$1 AND g.attempt_id=$2
                      AND NOT EXISTS(SELECT 1 FROM l13_money_operations m WHERE m.order_id=g.order_id
                        AND m.kind IN ('release','refund') AND m.state<>'declined')
                      AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations_active r WHERE r.order_id=g.order_id))''',
                    order['id'], UUID(receipt['payment_operation_id']))
                if not paid or order['state'] != 'paid_held' or order['currency'] != 'USD':
                    raise error('job_payment_unavailable', 409)
            now = await tx.fetchval('SELECT clock_timestamp()')
            if not now < intent.hold_until <= min(now + timedelta(seconds=5), admission['valid_until']):
                raise error('work_fence_deadline', 409)
            await tx.execute('DELETE FROM l24_eligibility_watch_fences WHERE watch_id=$1 AND held_until<=clock_timestamp()', body.watch_id)
            await tx.execute('INSERT INTO l24_eligibility_watch_fences VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
                             body.watch_id, fingerprint, intent.hold_until)
        return private({'binding_hash': fingerprint, 'held_until': intent.hold_until.isoformat()})
    except (ConnectionError, TimeoutError, ValueError, KeyError):
        raise error('work_fence_unavailable', 503) from None
