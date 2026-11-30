"""Actual preliminary brand intake for an outside watch, before any job or payment."""

import asyncio
import hashlib
from typing import Annotated
from uuid import NAMESPACE_URL, UUID, uuid5

from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import require_scope
from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt

from service_app.consent_scope import require_consent_scope
from service_app.orders_dependencies import principal, service
from service_app.orders_kernel import lock_watch
from service_app.physical_attestations import evidence
from service_app.request_body import command_body
from .native import refuse

router = APIRouter()
Revision = Annotated[StrictInt, Field(ge=1, lt=2**31)]


class Intake(Contract):
    operation_id: UUID
    request_id: UUID
    request_revision: Revision
    watch_id: UUID
    buyer_id: UUID
    brand_id: UUID
    received_at: AwareDatetime
    proof_id: UUID


def envelope(row, *, commitment_current):
    return JSONResponse({key: str(row[key]) for key in ('receipt_id','request_id','watch_id','buyer_id','brand_id','received_by')} | {
        key: row[key] for key in ('request_revision','watch_revision','receipt_revision')
    } | {'status': 'received', 'received_at': row['received_at'].isoformat(),
         'commitment_current': commitment_current}, headers={'Cache-Control': 'no-store'})


async def commitment(tx, row):
    watch = await lock_watch(tx, row['watch_id'])
    return (watch['sale_mode'], watch['organization_id'], watch['status'], watch['revision']) == (
        'owned_job', row['brand_id'], 'available', row['watch_revision'],
    ) and not await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l24_customization_intake_receipts
        WHERE request_id=$1 AND request_revision>$2)''', row['request_id'], row['request_revision'])


@router.post('/internal/v1/customization-intakes')
async def accept(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    submitted = await command_body(request, Intake)
    if idempotency_key != str(submitted.operation_id):
        raise refuse('operation_key_mismatch', 422)
    staff = actor.actor.subject_id
    require_scope(actor, 'business.jobs.write', submitted.brand_id)
    if staff == submitted.buyer_id:
        raise refuse('outside_intake_denied', 403)
    authority = getattr(request.app.state, 'outside_intake_authority', None)
    if authority is None:
        raise refuse('outside_intake_unavailable', 503)
    digest = hashlib.sha256(submitted.model_dump_json().encode()).hexdigest()
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool) as tx:
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'owned-watch-request:' + str(submitted.request_id))
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'l08-watch:' + str(submitted.watch_id))
            previous = await tx.fetchrow('SELECT * FROM l24_customization_intake_receipts WHERE receipt_id=$1', submitted.operation_id)
            if previous is None:
                await require_consent_scope(tx, submitted.request_id, submitted.request_revision,
                                            submitted.buyer_id, submitted.brand_id)
            attestation = await evidence(tx, submitted.proof_id, operation_id=submitted.operation_id,
                kind='outside_intake', request_id=submitted.request_id, request_revision=submitted.request_revision,
                order_id=None, watch_id=submitted.watch_id, watch_revision=1, buyer_id=submitted.buyer_id,
                organization_id=submitted.brand_id, signer_id=staff, recipient_id=staff, received_at=submitted.received_at)
            use = {'intake': submitted, 'received_by': staff, 'session_id': actor.actor.session_id,
                   'replay': previous is not None,
                   'attestation':{key:value for key,value in attestation.items() if key!='physical_condition'}}
            proof = await authority.read('customization_outside_intake_authority', dict, tx, use, binding=use)
            if proof.get('allowed') is not True:
                raise refuse('outside_intake_denied', 403)
            if previous is not None:
                if previous['received_by'] != staff or previous['command_digest'] != digest:
                    raise refuse('operation_conflict', 409)
                return envelope(previous, commitment_current=await commitment(tx, previous))
            now = await tx.fetchval('SELECT clock_timestamp()')
            if submitted.received_at > now:
                raise refuse('receipt_time_invalid', 422)
            watch = await tx.fetchrow('SELECT * FROM l08_watches WHERE id=$1 FOR UPDATE', submitted.watch_id)
            if watch is not None:
                raise refuse('outside_watch_conflict', 409)
            if await tx.fetchval('''SELECT 1 FROM l24_customization_intake_receipts i
                                 JOIN l24_eligibility_watch_fences f ON f.watch_id=i.watch_id
                                 WHERE i.request_id=$1 AND f.held_until>clock_timestamp()''', submitted.request_id):
                raise refuse('outside_intake_busy', 503)
            if await tx.fetchval('''SELECT 1 FROM l24_customization_intake_receipts
                                 WHERE request_id=$1 AND request_revision=$2''', submitted.request_id, submitted.request_revision):
                raise refuse('intake_already_recorded', 409)
            reference = uuid5(NAMESPACE_URL, 'orders/outside-customization/' + str(submitted.watch_id))
            watch = await tx.fetchrow('''INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode,seller_type)
                  VALUES($1,$2,$3,$4,$5,'owned_job','brand') RETURNING revision''', submitted.watch_id, reference,
                                      staff, submitted.brand_id, submitted.request_revision)
            row = await tx.fetchrow('''INSERT INTO l24_customization_intake_receipts(
                receipt_id,request_id,request_revision,watch_id,buyer_id,brand_id,received_at,received_by,
                watch_revision,receipt_revision,proof_id,command_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11)
                ON CONFLICT DO NOTHING RETURNING *''', submitted.operation_id, submitted.request_id,
                submitted.request_revision, submitted.watch_id, submitted.buyer_id, submitted.brand_id,
                submitted.received_at, staff, watch['revision'], submitted.proof_id, digest)
            if row is None:
                raise refuse('outside_intake_conflict', 409)
            return envelope(row, commitment_current=True)
    except PermissionError:
        raise refuse('outside_intake_denied', 403) from None
    except (ConnectionError, TimeoutError):
        raise refuse('outside_intake_unavailable', 503) from None


@router.get('/internal/v1/customization-intakes/{request_id}')
async def current(request_id: UUID, request: Request, watch_id: UUID, buyer_id: UUID, brand_id: UUID,
                  request_revision: int = Query(ge=1, lt=2**31)):
    service(request, 'catalog')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool,
                lock_key='owned-watch-request:' + str(request_id)) as tx:
            row = await tx.fetchrow('''SELECT * FROM l24_customization_intake_receipts
                WHERE request_id=$1 AND request_revision=$2 AND watch_id=$3 AND buyer_id=$4 AND brand_id=$5''',
                request_id, request_revision, watch_id, buyer_id, brand_id)
            if row is None:
                return JSONResponse({'request_id': str(request_id), 'request_revision': request_revision,
                    'watch_id': str(watch_id), 'buyer_id': str(buyer_id), 'brand_id': str(brand_id),
                    'status': 'not_received'}, headers={'Cache-Control': 'no-store'})
            return envelope(row, commitment_current=await commitment(tx, row))
    except (TimeoutError, ConnectionError):
        raise refuse('outside_intake_unavailable', 503) from None
