"""Clear one exact Order hold only from its current reasoned decision."""

import asyncio
import hashlib
import json
import os
from typing import Annotated, Literal
from uuid import UUID

from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Header, Request
from pydantic import Field, StrictInt, StringConstraints

from service_app.orders_dependencies import delivery_headers, service
from service_app.orders_kernel import decoded
from service_app.request_body import command_body

from .native import actor_authority, error, load_job, private

router = APIRouter()
Revision = Annotated[StrictInt, Field(ge=1, lt=2**31)]


class Renewal(Contract):
    kind: Literal['scope_renewed']
    scope_id: UUID
    scope_revision: Revision
    quote_id: UUID
    quote_revision: Revision


class IncidentResolution(Contract):
    kind: Literal['incident_resolved']
    resolution_id: UUID
    incident_revision: Revision


class Resolution(Contract):
    operation_id: UUID
    hold_operation_id: UUID
    expected_hold_revision: Revision
    job_id: UUID
    order_id: UUID
    organization_id: UUID
    watch_id: UUID
    actor_id: UUID
    assignment_revision: Revision
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=10, max_length=500)]
    decision: Annotated[Renewal | IncidentResolution, Field(discriminator='kind')]


@router.post('/internal/v1/service-work-holds/{hold_operation_id}/resolve')
async def resolve(hold_operation_id: UUID, request: Request, idempotency_key: str = Header(default='')):
    service(request, 'service-operations')
    body = await command_body(request, Resolution)
    if (hold_operation_id != body.hold_operation_id or idempotency_key != str(body.operation_id)
            or body.operation_id == body.hold_operation_id):
        raise error('operation_key_mismatch', 422)
    submitted = body.model_dump(mode='json')
    digest = hashlib.sha256(json.dumps(submitted, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    try:
        async with asyncio.timeout(3), unit_of_work(
            request.app.state.pool, lock_key='service-work-resolution:' + str(body.operation_id),
        ) as tx:
            order, job, allocation, job_receipt = await load_job(tx, body.job_id, body.organization_id)
            if (order['id'], order['watch_id']) != (body.order_id, body.watch_id):
                raise error('hold_unknown', 404)
            hold = await tx.fetchrow('SELECT * FROM l24_service_work_holds WHERE operation_id=$1 AND order_id=$2',
                                     hold_operation_id, order['id'])
            if hold is None:
                raise error('hold_unknown', 404)
            previous = decoded(hold['receipt'])
            if (previous['subject_id'], previous['organization_id'], previous['watch_id'], previous['hold_revision']) != (
                str(body.job_id), str(body.organization_id), str(body.watch_id), body.expected_hold_revision,
            ):
                raise error('stale_revision', 409)
            if not hold['hold_kind'] or (isinstance(body.decision, Renewal) and hold['hold_kind'] != 'material_change') or (
                isinstance(body.decision, IncidentResolution) and hold['hold_kind'] not in ('loss', 'damage')
            ):
                raise error('hold_decision_mismatch', 409)
            assigned = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR UPDATE',
                                         order['id'])
            if assigned != body.actor_id:
                raise error('hold_resolution_denied', 403)
            prior = await tx.fetchrow('SELECT * FROM l24_service_work_hold_resolutions WHERE operation_id=$1', body.operation_id)
            if prior and (prior['order_id'], prior['hold_operation_id'], prior['request_digest']) != (order['id'], hold_operation_id, digest):
                raise error('operation_conflict', 409)
            if not prior and await tx.fetchval('SELECT 1 FROM l24_service_work_hold_resolutions WHERE hold_operation_id=$1', hold_operation_id):
                raise error('stale_revision', 409)
            proof = await actor_authority(request, tx, 'hold_resolution_lookup' if prior else 'hold_resolution',
                                          body.actor_id, order, job, allocation, job_receipt,
                                          resolution=submitted, original_hold=previous)
            if proof.get('allowed') is not True:
                raise error('hold_resolution_denied', 403)
            if prior:
                return private(decoded(prior['receipt']))
            result = {key: submitted[key] for key in ('operation_id', 'hold_operation_id', 'order_id', 'job_id',
                      'organization_id', 'watch_id', 'actor_id', 'decision', 'expected_hold_revision')}
            result |= {'schema_version': 1, 'hold_revision': body.expected_hold_revision + 1, 'state': 'resolved'}
            await tx.execute('''INSERT INTO l24_service_work_hold_resolutions(operation_id,hold_operation_id,order_id,request_digest,receipt,command)
                                VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)''', body.operation_id, hold_operation_id, order['id'], digest,
                             json.dumps(result), json.dumps(submitted))
            await tx.execute('UPDATE l08_orders SET financial_revision=financial_revision+1 WHERE id=$1', order['id'])
            return private(result)
    except PermissionError:
        raise error('hold_resolution_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise error('hold_resolution_unavailable', 503) from None


@router.get('/internal/v1/service-work-hold-resolutions/{operation_id}')
async def lookup(operation_id: UUID, request: Request):
    service(request, 'service-operations')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            row = await tx.fetchrow('SELECT receipt,command FROM l24_service_work_hold_resolutions WHERE operation_id=$1', operation_id)
            if row is None:
                raise error('operation_unknown', 404)
            if row['command'] is None:
                raise ConnectionError('hold_resolution_binding_unavailable')
            retained = decoded(row['receipt'])
            submitted = decoded(row['command'])
            body = Resolution.model_validate(submitted)
            order, job, allocation, job_receipt = await load_job(tx, body.job_id, body.organization_id)
            if (order['id'], order['watch_id']) != (body.order_id, body.watch_id):
                raise error('hold_resolution_denied', 403)
            assigned = await tx.fetchval('SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR UPDATE',
                                         order['id'])
            if assigned != body.actor_id:
                raise error('hold_resolution_denied', 403)
            hold = decoded(await tx.fetchval('SELECT receipt FROM l24_service_work_holds WHERE operation_id=$1 AND order_id=$2',
                                            body.hold_operation_id, order['id']))
            if hold is None:
                raise ConnectionError('original_hold_unavailable')
            proof = await actor_authority(request, tx, 'hold_resolution_lookup', body.actor_id, order, job, allocation,
                                          job_receipt, resolution=submitted, original_hold=hold)
            if proof.get('allowed') is not True:
                raise error('hold_resolution_denied', 403)
            return private(retained)
    except PermissionError:
        raise error('hold_resolution_denied', 403) from None
    except (ConnectionError, TimeoutError, ValueError):
        raise error('hold_resolution_unavailable', 503) from None


async def deliver_one(pool, client):
    async with unit_of_work(pool) as tx:
        row = await tx.fetchrow('''SELECT operation_id,receipt FROM l24_service_work_hold_resolutions
             WHERE NOT delivered AND next_try_at<=clock_timestamp() ORDER BY next_try_at,operation_id
             LIMIT 1 FOR UPDATE SKIP LOCKED''')
        if row is None:
            return
        try:
            response = await client.request('POST', '/internal/v1/authorized-work/hold-resolutions',
                                            headers=delivery_headers('service-operations'), json=decoded(row['receipt']))
            acknowledged = (not isinstance(response, Unavailable) and response.status_code == 200
                            and (value := response.json()).get('operation_id') == str(row['operation_id'])
                            and type(value.get('work_revision')) is int and value['work_revision'] >= 1
                            and type(value.get('paused')) is bool)
        except (ConnectionError, TimeoutError, RuntimeError, ValueError, AttributeError):
            acknowledged = False
        await tx.execute('''UPDATE l24_service_work_hold_resolutions SET delivered=$2,
                            next_try_at=clock_timestamp()+interval '10 seconds' WHERE operation_id=$1''',
                         row['operation_id'], acknowledged)


async def relay(app, stop):
    client = DependencyClient('service-operations', os.environ.get('BT_SERVICE_OPERATIONS_URL', 'http://service-operations:8000'),
                              timeout=0.8, concurrency=2)
    try:
        while not stop.is_set():
            await deliver_one(app.state.pool, client)
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass
    finally:
        await client.aclose()
