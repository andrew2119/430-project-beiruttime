"""Assigned technical intake producer reads; no diagnosed or received outcome is inferred."""

import asyncio
from datetime import datetime, timedelta
from hashlib import sha256
from typing import Annotated, Literal
from uuid import UUID

from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Request
from pydantic import AwareDatetime, Field, StrictInt, ValidationError

from service_app.carried_custody import carried_custody
from service_app.custody_receipts import journal_source_id
from service_app.locked_facts import locked_facts
from service_app.maintenance_assessment import assessment, physical_receipt
from service_app.orders_dependencies import service
from service_app.orders_kernel import decoded, dispute_held, lock_order, lock_watch
from service_app.service_work import active_hold
from .native import error, private

router = APIRouter()
Permission = Literal['read', 'write', 'assess']
Revision = Annotated[StrictInt, Field(ge=1, lt=2**63)]


class FinishCustodyBinding(Contract):
    assessment_order_id: UUID
    assessment_receipt_id: UUID
    assessment_receipt_revision: Revision
    assessment_watch_revision: Revision
    assessment_incident_revision: Annotated[StrictInt, Field(ge=0, lt=2**63)]
    watch_id: UUID
    buyer_id: UUID
    organization_id: UUID


class FinishCustodyFence(Contract):
    schema_version: Literal[1]
    hold_until: AwareDatetime
    binding: FinishCustodyBinding


async def finish_custody(tx, claim):
    previous = await local_order(tx, claim.assessment_order_id, claim.organization_id)
    if previous['watch_id'] != claim.watch_id or previous['buyer_id'] != claim.buyer_id:
        raise error('intake_access_denied', 403)
    successor = previous['commitment_successor_id']
    current = await local_order(tx, successor, claim.organization_id) if successor else previous
    watch = await lock_watch(tx, claim.watch_id)
    receipt = await physical_receipt(tx, previous)
    if (receipt is None or (receipt['receipt_id'], receipt['receipt_revision'], receipt['watch_revision'],
            receipt['incident_revision']) != (claim.assessment_receipt_id, claim.assessment_receipt_revision,
            claim.assessment_watch_revision, claim.assessment_incident_revision)
            or current['watch_id'] != claim.watch_id or current['buyer_id'] != claim.buyer_id
            or (watch['status'], watch['source_id']) != ('reserved', current['id'])
            or previous['buyer_returned_at'] is not None or current['buyer_returned_at'] is not None
            or await tx.fetchval('SELECT 1 FROM l24_unrepaired_returns WHERE assessment_order_id=$1', previous['id'])):
        raise error('finish_custody_changed', 409)
    physical = None
    if successor:
        physical = await carried_custody(tx, successor, claim.watch_id, watch['revision'])
        if physical is None or physical['assessment_receipt_id'] != str(claim.assessment_receipt_id):
            raise error('finish_custody_changed', 409)
    elif watch['revision'] != claim.assessment_watch_revision:
        raise error('finish_custody_changed', 409)
    for order_id in dict.fromkeys((previous['id'], current['id'])):
        state = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(order_id)))
        if (await active_hold(tx, order_id) or await dispute_held(tx, order_id)
                or state is not None and (physical is None or order_id != successor
                    or state.get('carried_custody') != physical or state.get('custodian') != physical['custodian_id']
                    or state.get('state') != 'job_received' or state.get('held')
                    or state.get('incident_revision') != claim.assessment_incident_revision)):
            raise error('finish_custody_held', 409)


@router.post('/internal/v1/service-finish-custody-fences')
async def finish_fence(request: Request):
    service(request, 'service-operations')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 8192:
            raise error('finish_custody_fence_too_large', 413)
        raw.extend(chunk)
    try:
        intent = FinishCustodyFence.model_validate_json(raw)
    except ValidationError:
        raise error('finish_custody_fence_invalid', 422) from None
    fingerprint = sha256(raw).hexdigest()
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            await finish_custody(tx, intent.binding)
            now = await tx.fetchval('SELECT clock_timestamp()')
            if not now < intent.hold_until <= now + timedelta(seconds=5):
                raise error('finish_custody_fence_deadline', 409)
            await tx.execute('DELETE FROM l24_eligibility_watch_fences WHERE watch_id=$1 AND held_until<=clock_timestamp()',
                             intent.binding.watch_id)
            await tx.execute('INSERT INTO l24_eligibility_watch_fences VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
                             intent.binding.watch_id, fingerprint, intent.hold_until)
        return private({'binding_hash': fingerprint, 'held_until': intent.hold_until.isoformat()})
    except (ConnectionError, TimeoutError, ValueError, KeyError):
        raise error('finish_custody_unavailable', 503) from None


async def source(request, tx, method, binding):
    provider = getattr(request.app.state, 'intake_authority', None)
    if provider is None:
        raise ConnectionError('intake_assignment_unavailable')
    return await provider.read(method, dict, tx, binding, binding=binding)


async def local_order(tx, order_id, organization_id):
    order = await lock_order(tx, order_id)
    if order['organization_id'] != organization_id:
        raise error('intake_access_denied', 403)
    return order


async def access(request, tx, actor_id, organization_id, order, permission):
    scope = {'actor_id': str(actor_id), 'organization_id': str(organization_id),
             'order_id': str(order['id']), 'watch_id': str(order['watch_id']), 'permission': permission}
    proof = await source(request, tx, 'orders_intake_access', scope)
    if proof.get('allowed') is not True:
        raise error('intake_access_denied', 403)
    revision = proof.get('assignment_revision')
    if type(revision) is not int or revision < 1:
        raise ConnectionError('intake_assignment_unavailable')
    return {'actor_id': scope['actor_id'], 'organization_id': scope['organization_id'],
            'order_id': scope['order_id'], 'permission': permission, 'assignment_revision': revision, 'allowed': True}


async def current_receipt(tx, order, local):
    current = local['custody'] or {}
    handoff = local['original_job_intake_receipt']
    if current and (current.get('held') or current.get('state') in ('returned', 'received')):
        return None
    if (handoff is not None and current.get('state') == 'job_received' and handoff.get('state') == 'job_received'
            and handoff.get('watch_id') == str(order['watch_id']) and handoff.get('watch_revision') == local['watch_revision']):
        return {'receipt_id': str(journal_source_id(order['id'], handoff['receipt_id'])),
                'receipt_revision': handoff['revision'], 'received_at': handoff['last_receipt_at'],
                'watch_id': handoff['watch_id'], 'watch_revision': handoff['watch_revision'],
                'incident_revision': handoff['incident_revision']}
    return None


@router.get('/internal/v1/intake-readable-orders')
async def readable_orders(request: Request, actor_id: UUID, organization_id: UUID):
    service(request, 'service-operations')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            scope = dict(actor_id=str(actor_id), organization_id=str(organization_id))
            proof = await source(request, tx, 'orders_intake_readable_orders', scope)
            revision = proof.get('assignment_revision')
            ids = proof.get('order_ids')
            if type(revision) is not int or revision < 1 or not isinstance(ids, list) or len(ids) > 10000:
                raise ConnectionError('intake_assignment_unavailable')
            selected = {UUID(value) for value in ids}
            rows = await tx.fetch('''SELECT id FROM l08_orders WHERE organization_id=$1 AND id=ANY($2::uuid[])
                                   ORDER BY id''', organization_id, list(selected))
            if len(rows) != len(selected):
                raise error('intake_access_denied', 403)
            return private(scope | {'assignment_revision': revision, 'order_ids': [str(row['id']) for row in rows]})
    except PermissionError:
        raise error('intake_access_denied', 403) from None
    except (TimeoutError, ConnectionError, ValueError, TypeError):
        raise error('intake_assignment_unavailable', 503) from None


@router.get('/internal/v1/intake-record-access')
async def record_access(request: Request, actor_id: UUID, organization_id: UUID, order_id: UUID, permission: Permission):
    service(request, 'service-operations')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order = await local_order(tx, order_id, organization_id)
            return private(await access(request, tx, actor_id, organization_id, order, permission))
    except PermissionError:
        raise error('intake_access_denied', 403) from None
    except (TimeoutError, ConnectionError):
        raise error('intake_assignment_unavailable', 503) from None


async def received(request, actor_id, organization_id, order_id, *, opening=False, original_receipt_id=None):
    service(request, 'service-operations')
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            order = await local_order(tx, order_id, organization_id)
            scope = await access(request, tx, actor_id, organization_id, order, 'assess' if opening else 'read')
            local = await locked_facts(tx, order)
            retained_assessment = await assessment(tx, order)
            assessment_receipt = await physical_receipt(tx, order) if retained_assessment else None
            if retained_assessment is not None:
                receipt = None
                if (assessment_receipt is not None and local['commitment_current']
                        and assessment_receipt['watch_revision'] == local['watch_revision']):
                    receipt = {'receipt_id': str(assessment_receipt['receipt_id']),
                               'receipt_revision': assessment_receipt['receipt_revision'],
                               'received_at': assessment_receipt['received_at'].isoformat(),
                               'watch_id': str(order['watch_id']), 'watch_revision': assessment_receipt['watch_revision'],
                               'incident_revision': assessment_receipt['incident_revision']} if not await tx.fetchval(
                                   'SELECT 1 FROM l24_assessment_handoffs WHERE order_id=$1', order['id']) else None
            else:
                receipt = await current_receipt(tx, order, local)
            if receipt is None:
                raise error('current_receipt_required', 409)
            if original_receipt_id is not None and str(original_receipt_id) != receipt['receipt_id']:
                if retained_assessment:
                    raise error('current_receipt_required', 409)
                earlier = await tx.fetchval('''SELECT r.revision FROM l24_custody_operations r
                    JOIN l24_custody_origins origin USING (operation_id) WHERE r.order_id=$1::uuid::text
                    AND r.result::jsonb->>'receipt_source_id'=$2::uuid::text
                    AND r.operation_id=r.result::jsonb->>'job_intake_receipt_id'
                    AND r.result::jsonb->>'state'='job_received' LIMIT 1''', order_id, original_receipt_id)
                if earlier is None or earlier >= receipt['receipt_revision']:
                    raise error('current_receipt_required', 409)
            current_custody = local['custody'] or {}
            current_incident = current_custody.get('incident_revision', 0)
            current = {'current_watch_id': str(local['watch_id']), 'current_watch_revision': local['watch_revision'],
                       'current_incident_revision': current_incident}
            if (local['work_held'] or local['dispute_held'] or current_custody.get('held')
                    or receipt['incident_revision'] != current_incident):
                raise error('current_receipt_required', 409)
            result = {key: scope[key] for key in ('actor_id','organization_id','order_id')} | receipt | current
            if not opening:
                return private({key: value for key, value in result.items() if key not in ('receipt_id','receipt_revision')}
                               | {'id': receipt['receipt_id'], 'revision': receipt['receipt_revision'], 'valid': True})
            result['current'] = True
            binding = {'context': result, 'order_authority': local}
            if retained_assessment:
                if not local['paid_held'] or local['payment_operation_id'] is None:
                    raise error('assessment_payment_required',409)
                command = decoded(retained_assessment['command'])
                fee_acceptance = command.get('fee_acceptance_operation_id')
                if not fee_acceptance:
                    raise ConnectionError('assessment_fee_acceptance_unavailable')
                binding['fee_acceptance_operation_id'] = UUID(fee_acceptance)
                binding['maintenance_assessment'] = {
                    'request_id': str(retained_assessment['request_id']),
                    'request_revision': retained_assessment['request_revision'],
                    'reservation_input_watch_revision': retained_assessment['reservation_input_watch_revision'],
                    'brand_id': str(retained_assessment['brand_id']),
                }
            consent = await source(request, tx, 'orders_intake_opening', binding)
            if local['currency'] != 'USD' or (consent.get('quote_id'), consent.get('quote_revision')) != (
                str(local['quote_id']), local['quote_revision'],
            ):
                raise error('intake_scope_changed', 409)
            flags = ('customer_opening_permission', 'accepted_assessment_fee', 'customer_no_polish_acknowledged')
            versions = ('consent_revision', 'accepted_terms_revision')
            if (not all(type(consent.get(key)) is bool for key in flags)
                    or not all(type(consent.get(key)) is int and consent[key] >= 1 for key in versions)
                    or type(consent.get('accepted_fee_minor')) is not int
                    or not 0 <= consent['accepted_fee_minor'] <= local['total_minor']):
                raise ConnectionError('intake_opening_unavailable')
            retained = local['allocation']
            request_id = None
            input_revision = None
            if retained_assessment:
                request_id = str(retained_assessment['request_id'])
                input_revision = retained_assessment['reservation_input_watch_revision']
                if consent.get('maintenance_request_id') != request_id:
                    raise error('intake_scope_changed', 409)
            elif retained is not None:
                # The source must identify this as the actual assessment-fee commitment.
                if consent.get('maintenance_request_id') is not None:
                    if consent['maintenance_request_id'] != retained['request_id']:
                        raise error('intake_scope_changed', 409)
                    request_id, input_revision = retained['request_id'], retained['expected_revision']
            return private(result | {key: consent[key] for key in (*flags, *versions, 'accepted_fee_minor')} | {
                'assigned': True, 'permission': True, 'quote_id': str(local['quote_id']),
                'quote_revision': local['quote_revision'], 'currency': 'USD',
                'maintenance_request_id': request_id, 'reservation_input_watch_revision': input_revision,
            })
    except PermissionError:
        raise error('intake_access_denied', 403) from None
    except (ConnectionError, TimeoutError, ValueError, KeyError):
        raise error('intake_authority_unavailable', 503) from None


@router.get('/internal/v1/intake-current-custody')
async def intake_custody(request: Request, actor_id: UUID, organization_id: UUID, order_id: UUID, receipt_id: UUID):
    return await received(request, actor_id, organization_id, order_id, original_receipt_id=receipt_id)


@router.get('/internal/v1/intake-opening-authority')
async def opening(request: Request, actor_id: UUID, organization_id: UUID, order_id: UUID):
    return await received(request, actor_id, organization_id, order_id, opening=True)


@router.get('/internal/v1/repair-custody-transition')
async def repair_custody(request: Request, actor_id: UUID, organization_id: UUID, assessment_order_id: UUID,
                         repair_order_id: UUID, watch_id: UUID, assessment_receipt_id: UUID):
    service(request, 'service-operations')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            previous = await local_order(tx, assessment_order_id, organization_id)
            repair = await local_order(tx, repair_order_id, organization_id)
            watch = await lock_watch(tx, watch_id)
            row = await tx.fetchrow('''SELECT t.*,r.receipt_revision,r.incident_revision,r.received_by
                FROM l24_assessment_repair_transitions t JOIN l24_maintenance_assessment_receipts r
                  ON r.receipt_id=t.assessment_receipt_id AND r.order_id=t.assessment_order_id
                WHERE t.assessment_order_id=$1 AND t.repair_order_id=$2 AND t.assessment_receipt_id=$3
                  AND NOT EXISTS(SELECT 1 FROM l24_assessment_handoffs h WHERE h.order_id=t.assessment_order_id)''',
                assessment_order_id, repair_order_id, assessment_receipt_id)
            if (not row or (previous['commitment_successor_id'], previous['watch_id'], repair['watch_id']) != (
                    repair_order_id, watch_id, watch_id) or (watch['status'], watch['source_id'], watch['revision']) != (
                    'reserved', repair_order_id, row['repair_watch_revision'])):
                raise error('repair_custody_changed', 409)
            # The signed maintenance caller owns current investigative scope. This
            # boundary proves possession by the original, still exact custodian.
            if actor_id != row['custodian_id'] or actor_id != row['received_by']:
                raise error('intake_access_denied', 403)
            local = await locked_facts(tx, repair)
            previous_body = await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(assessment_order_id))
            custody = local['custody'] or {}
            incident = custody.get('incident_revision', row['incident_revision'])
            if (previous_body or incident != row['assessment_incident_revision']
                    or custody and (custody.get('custodian') != str(actor_id) or custody.get('state') != 'job_received')
                    or custody.get('held') or local['work_held'] or local['dispute_held']
                    or await active_hold(tx, assessment_order_id) or await dispute_held(tx, assessment_order_id)):
                raise error('repair_custody_held', 409)
            return private({'actor_id': str(actor_id), 'organization_id': str(organization_id),
                'assessment_order_id': str(assessment_order_id), 'repair_order_id': str(repair_order_id),
                'watch_id': str(watch_id), 'assessment_receipt_id': str(assessment_receipt_id),
                'assessment_receipt_revision': row['receipt_revision'], 'assessment_watch_revision': row['assessment_watch_revision'],
                'assessment_incident_revision': row['assessment_incident_revision'], 'repair_watch_revision': watch['revision'],
                'current_incident_revision': incident, 'current': True, 'work_hold': False})
    except (ConnectionError, TimeoutError, KeyError, ValueError):
        raise error('repair_custody_unavailable', 503) from None
