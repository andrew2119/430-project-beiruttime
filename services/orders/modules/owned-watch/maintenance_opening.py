"""Fence the original local assessment receipt and accepted fee for opening acknowledgement."""

import asyncio
from datetime import timedelta
from hashlib import sha256
from typing import Literal
from uuid import UUID

from asyncpg import LockNotAvailableError
from bt_contracts.service.intake.v1 import Receipt
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt, ValidationError

from service_app.maintenance_assessment import physical_receipt
from service_app.orders_dependencies import service
from service_app.orders_kernel import decoded, lock_order
from .assessment_fee_link import accepted_fee_view, fee_scope, private
from .native import refuse, retain_watch_fence

router = APIRouter()


class CurrentCustody(Receipt):
    actor_id: UUID
    watch_id: UUID
    watch_revision: StrictInt = Field(ge=1)
    incident_revision: StrictInt = Field(ge=0)
    current_watch_id: UUID
    current_watch_revision: StrictInt = Field(ge=1)
    current_incident_revision: StrictInt = Field(ge=0)


class AcceptedFee(Contract):
    order_id: UUID
    request_id: UUID
    request_revision: StrictInt = Field(ge=1)
    buyer_id: UUID
    organization_id: UUID
    watch_id: UUID
    receipt_id: UUID
    operation_id: UUID
    offer_id: UUID
    offer_revision: StrictInt = Field(ge=1)
    policy_revision: StrictInt = Field(ge=1)
    amount_minor: StrictInt = Field(ge=0)
    currency: Literal['USD']


class Binding(Contract):
    operation_id: UUID
    assignment_revision: StrictInt = Field(ge=1)
    custody: CurrentCustody
    retained_fee: AcceptedFee


class OpeningFence(Contract):
    schema_version: StrictInt = Field(ge=1,le=1)
    hold_until: AwareDatetime
    binding: Binding


class Changed(Exception):
    pass


async def confirm_opening(tx, order, binding, hold_until):
    custody,fee = binding.custody,binding.retained_fee
    original = await physical_receipt(tx,order)
    if original is None or order['order_kind']!='service_job':
        raise ConnectionError('assessment_receipt_unavailable')
    scoped = await tx.fetchrow('SELECT * FROM l24_assessment_intake_scopes WHERE order_id=$1',order['id'])
    # The mirror cannot extend the foreign assignment or Identity grant.
    if scoped is None or scoped['source_held_until'] < hold_until:
        raise ConnectionError('assessment_intake_scope_unavailable')
    scope = (original['receipt_id'],original['received_by'],order['organization_id'],order['watch_id'])
    if (scoped['receipt_id'],scoped['actor_id'],scoped['organization_id'],scoped['watch_id'])!=scope:
        raise ConnectionError('assessment_intake_scope_inconsistent')
    if (custody.id,custody.actor_id,custody.organization_id,custody.watch_id,binding.assignment_revision) != (
            *scope,scoped['assignment_revision']):
        raise Changed()
    try:
        current,accepted = await fee_scope(tx,order)
    except PublicError as error:
        # Only an observed local custody transition/hold is a conclusive change.
        if error.code=='assessment_fee_binding_unavailable' and error.status==409:
            raise Changed() from None
        raise
    if ((custody.order_id,custody.current_watch_id,custody.revision,custody.received_at,
            custody.watch_revision,custody.current_watch_revision,custody.incident_revision,custody.current_incident_revision) != (
                order['id'],order['watch_id'],current['receipt_revision'],current['received_at'],current['watch_revision'],
                current['watch_revision'],current['incident_revision'],0)
            or fee.model_dump(mode='json')!=accepted_fee_view(order,current['receipt_id'],accepted)
            or current['incident_revision']!=0):
        raise Changed()


@router.post('/internal/v1/maintenance-opening-fences')
async def hold(request: Request):
    service(request,'service-operations')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw)+len(chunk)>8192:
            raise refuse('opening_fence_too_large',413)
        raw.extend(chunk)
    try:
        intent = OpeningFence.model_validate_json(raw)
    except ValidationError:
        raise refuse('opening_fence_invalid',422) from None
    binding = intent.binding
    fingerprint = sha256(raw).hexdigest()
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool,
                lock_key='maintenance-opening:'+str(binding.operation_id)) as tx:
            order = await lock_order(tx,binding.custody.order_id)
            now = await tx.fetchval('SELECT clock_timestamp()')
            if (intent.hold_until.utcoffset()!=timedelta(0) or not now<intent.hold_until<=now+timedelta(seconds=5)):
                raise ConnectionError('opening_fence_deadline_invalid')
            await confirm_opening(tx,order,binding,intent.hold_until)
            inserted = await tx.fetchval('''INSERT INTO l24_assessment_opening_bindings VALUES($1,$2,$3::jsonb)
                ON CONFLICT(operation_id) DO NOTHING RETURNING operation_id''',binding.operation_id,order['id'],binding.model_dump_json())
            if inserted is None:
                previous = await tx.fetchrow('SELECT order_id,binding FROM l24_assessment_opening_bindings WHERE operation_id=$1',
                                             binding.operation_id)
                if previous is None or (previous['order_id'],decoded(previous['binding']))!=(order['id'],binding.model_dump(mode='json')):
                    raise Changed()
            await retain_watch_fence(tx,order['watch_id'],fingerprint,intent.hold_until)
            await tx.execute('''INSERT INTO l24_assessment_opening_cutoffs VALUES($1,$2,$3,$4)
                ON CONFLICT(watch_id,binding_hash) DO NOTHING''',order['watch_id'],fingerprint,binding.operation_id,intent.hold_until)
            if await tx.fetchval('SELECT clock_timestamp()')>=intent.hold_until:
                raise ConnectionError('opening_fence_deadline_elapsed')
        return private({'binding_hash':fingerprint,'held_until':intent.hold_until.isoformat()})
    except Changed:
        return JSONResponse({'binding_hash':fingerprint,'status':'changed'},status_code=409,
                            headers={'Cache-Control':'no-store'})
    except (ConnectionError,TimeoutError,ValueError,KeyError,PublicError,LockNotAvailableError):
        raise refuse('opening_fence_unavailable',503) from None
