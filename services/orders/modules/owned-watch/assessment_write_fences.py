"""Time-bounded native assessment facts for the independent maintenance writer."""

import asyncio
import json
from datetime import timedelta
from hashlib import sha256
from typing import Literal
from uuid import UUID

from asyncpg import LockNotAvailableError
from bt_contracts.orders.allocation.v3 import CurrentCommitment
from bt_contracts.service.intake.current import OpeningAuthority
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt, ValidationError

from service_app.maintenance_assessment import assessment, physical_receipt
from service_app.orders_dependencies import service
from service_app.orders_kernel import dispute_held, lock_order, lock_watch
from service_app.service_work import active_hold
from .assessment_fee_link import exact_posting, fee_scope, private
from .native import refuse, retain_watch_fence

router = APIRouter()


class PrechargeBinding(Contract):
    request_id: UUID
    request_revision: StrictInt = Field(ge=1)
    organization_id: UUID
    brand_id: UUID
    order_id: UUID
    custody_receipt_id: UUID
    custody_receipt_revision: StrictInt = Field(ge=1)
    watch_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    incident_revision: StrictInt = Field(ge=0)
    operation_id: UUID
    decision: Literal['confirmed', 'rejected']


class ReviewedIntake(Contract):
    intake_revision: StrictInt = Field(ge=1)
    receipt_id: UUID
    receipt_revision: StrictInt = Field(ge=1)
    watch_revision: StrictInt = Field(ge=1)
    incident_revision: StrictInt = Field(ge=0)


class DiagnosisBinding(Contract):
    operation_id: UUID
    case_id: UUID
    request_id: UUID
    session_id: str = Field(min_length=1, max_length=200)
    assignment_revision: StrictInt = Field(ge=1)
    expected_revision: StrictInt = Field(ge=0)
    reviewed_intake: ReviewedIntake
    opening: OpeningAuthority
    commitment: CurrentCommitment


class Fence(Contract):
    schema_version: StrictInt = Field(ge=1, le=1)
    hold_until: AwareDatetime


class Precharge(Fence):
    binding: PrechargeBinding


class Diagnosis(Fence):
    binding: DiagnosisBinding


class Superseded(Exception):
    pass


async def precharge_current(tx, intent, order, watch, retained, receipt):
    b = intent.binding
    if (order['organization_id'], retained['request_id']) != (b.organization_id,b.request_id):
        raise ConnectionError('precharge_scope_unconfirmed')
    if ((retained['request_revision'],retained['brand_id'],watch['id'],watch['revision'],receipt['receipt_id'],
         receipt['receipt_revision'],receipt['watch_revision'],receipt['incident_revision']) != (
         b.request_revision,b.brand_id,b.watch_id,b.watch_revision,b.custody_receipt_id,b.custody_receipt_revision,
         b.watch_revision,b.incident_revision)
            or order['state'] not in ('awaiting_notification','awaiting_payment')
            or await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l13_payment_attempts WHERE order_id=$1)
                OR EXISTS(SELECT 1 FROM l13_journal_groups WHERE order_id=$1)
                OR EXISTS(SELECT 1 FROM l24_assessment_checkout_approvals WHERE order_id=$1)''',order['id'])):
        raise Superseded()


async def identity_scope(request, tx, deadline, claim, order, retained):
    # Only Identity knows the live session, selected business and technical grant.
    # This is not the Service Operations assignment or opening-acknowledgement fence.
    port = getattr(request.app.state,'intake_authority',None)
    transport = getattr(port,'transport',None)
    if transport is None:
        raise ConnectionError('diagnosis_identity_scope_unavailable')
    proof = await transport.request_fence(tx,'identity','/internal/v1/maintenance-diagnosis-grant-fences',{
        'actor_id':claim.opening.actor_id,'session_id':claim.session_id,'organization_id':order['organization_id'],
        'brand_id':retained['brand_id'],'permission':'assess',
    },receipt=True, required_through=deadline)
    if (proof.held_until.utcoffset()!=timedelta(0) or proof.held_until<deadline
            or proof.result!={'allowed':True} or proof.result['allowed'] is not True):
        raise ConnectionError('diagnosis_identity_scope_unavailable')


async def diagnosis_current(tx, intent, order, watch, retained, receipt):
    b, authority = intent.binding, intent.binding.opening
    if (order['organization_id'],retained['request_id']) != (authority.organization_id,b.request_id):
        raise ConnectionError('diagnosis_scope_unconfirmed')
    if order['state']!='paid_held':
        raise Superseded()
    if (authority.actor_id!=receipt['received_by'] or not all((authority.current,authority.assigned,authority.permission,
            authority.customer_opening_permission,authority.accepted_assessment_fee,authority.customer_no_polish_acknowledged))):
        raise ConnectionError('diagnosis_scope_unconfirmed')
    assignment = await tx.fetchrow('SELECT * FROM l24_assessment_intake_scopes WHERE order_id=$1',order['id'])
    if assignment is None or (assignment['receipt_id'],assignment['actor_id'],assignment['organization_id'],
            assignment['watch_id'],assignment['assignment_revision']) != (
            receipt['receipt_id'],authority.actor_id,authority.organization_id,watch['id'],b.assignment_revision):
        raise ConnectionError('diagnosis_assignment_unconfirmed')
    try:
        observed, accepted = await fee_scope(tx,order)
        await exact_posting(tx,order,accepted,observed)
    except PublicError as error:
        if error.code=='assessment_fee_binding_unavailable':
            raise Superseded() from None
        raise ConnectionError('diagnosis_paid_posting_unproven') from None
    actual = CurrentCommitment(order_id=order['id'],watch_id=watch['id'],buyer_id=order['buyer_id'],
        organization_id=order['organization_id'],quote_id=order['quote_id'],quote_revision=accepted.offer_revision,
        order_revision=order['revision'],watch_revision=watch['revision'],state=order['state'],current=True,
        notified_at=order['notified_at'],deadline=order['deadline'])
    generation = (receipt['receipt_id'],receipt['receipt_revision'],receipt['watch_revision'],receipt['incident_revision'])
    if (actual!=b.commitment or generation!=(b.reviewed_intake.receipt_id,b.reviewed_intake.receipt_revision,
            b.reviewed_intake.watch_revision,b.reviewed_intake.incident_revision)
            or generation!=(authority.receipt_id,authority.receipt_revision,authority.watch_revision,authority.incident_revision)
            or (authority.order_id,authority.watch_id,authority.received_at,authority.quote_id,authority.quote_revision,
                authority.accepted_fee_minor,authority.maintenance_request_id,authority.reservation_input_watch_revision) != (
                order['id'],watch['id'],receipt['received_at'],accepted.offer_id,accepted.offer_revision,
                accepted.amount_minor,retained['request_id'],retained['reservation_input_watch_revision'])):
        raise Superseded()


async def hold(request, schema, verify, purpose):
    service(request,'service-operations')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw)+len(chunk)>8192:
            raise refuse('assessment_write_fence_too_large',413)
        raw.extend(chunk)
    try:
        intent = schema.model_validate_json(raw)
    except ValidationError:
        raise refuse('assessment_write_fence_invalid',422) from None
    deadline, claim = intent.hold_until, intent.binding
    digest = sha256(raw).hexdigest()
    order_id = claim.order_id if schema is Precharge else claim.opening.order_id
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool,lock_key=f'{purpose}:{claim.operation_id}') as tx:
            now = await tx.fetchval('SELECT clock_timestamp()')
            if deadline.utcoffset()!=timedelta(0) or not now<deadline<=now+timedelta(seconds=5):
                raise ConnectionError('assessment_write_deadline_invalid')
            order = await lock_order(tx,order_id)
            retained = await assessment(tx,order)
            receipt = await physical_receipt(tx,order) if retained is not None else None
            if retained is None or receipt is None:
                raise ConnectionError('assessment_write_evidence_unavailable')
            organization, request_id = ((claim.organization_id,claim.request_id) if schema is Precharge else
                                        (claim.opening.organization_id,claim.request_id))
            if (order['organization_id'],retained['request_id'])!=(organization,request_id):
                raise ConnectionError('assessment_write_scope_unavailable')
            watch = await lock_watch(tx,order['watch_id'])
            if (order['buyer_returned_at'] is not None or order['commitment_successor_id'] is not None
                    or (watch['status'],watch['source_id'],watch['revision'])!=('reserved',order_id,receipt['watch_revision'])
                    or await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l24_assessment_handoffs WHERE order_id=$1)
                        OR EXISTS(SELECT 1 FROM l24_unrepaired_returns WHERE assessment_order_id=$1)
                        OR EXISTS(SELECT 1 FROM l24_custody_records WHERE order_id=$2)''',order_id,str(order_id))
                    or await active_hold(tx,order_id) or await dispute_held(tx,order_id)):
                raise Superseded()
            await verify(tx,intent,order,watch,retained,receipt)
            if schema is Diagnosis:
                await identity_scope(request,tx,deadline,claim,order,retained)
            # An exact operation can renew its bounded lease, never replace the checked binding.
            original = json.dumps(claim.model_dump(mode='json'),sort_keys=True,separators=(',',':'))
            inserted = await tx.fetchval('''INSERT INTO l24_assessment_write_bindings VALUES($1,$2,$3,$4::jsonb)
                ON CONFLICT DO NOTHING RETURNING operation_id''',purpose,claim.operation_id,order_id,original)
            if inserted is None and not await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l24_assessment_write_bindings
                WHERE purpose=$1 AND operation_id=$2 AND order_id=$3 AND binding=$4::jsonb)''',
                purpose,claim.operation_id,order_id,original):
                raise Superseded()
            await retain_watch_fence(tx,watch['id'],digest,deadline)
            await tx.execute('''INSERT INTO l24_assessment_write_cutoffs VALUES($1,$2,$3)
                ON CONFLICT DO NOTHING''',watch['id'],digest,deadline)
            if await tx.fetchval('SELECT clock_timestamp()')>=deadline:
                raise ConnectionError('assessment_write_deadline_elapsed')
        return private({'binding_hash':digest,'held_until':deadline.isoformat()})
    except Superseded:
        return JSONResponse({'binding_hash':digest,'status':'changed'},status_code=409,headers={'Cache-Control':'no-store'})
    except (ConnectionError,PermissionError,TimeoutError,ValueError,KeyError,PublicError,LockNotAvailableError):
        raise refuse('assessment_write_fence_unavailable',503) from None


@router.post('/internal/v1/maintenance-precharge-custody-fences')
async def precharge(request: Request):
    return await hold(request,Precharge,precharge_current,'precharge')


@router.post('/internal/v1/intake-diagnosis-write-fences')
async def diagnosis(request: Request):
    return await hold(request,Diagnosis,diagnosis_current,'diagnosis')
