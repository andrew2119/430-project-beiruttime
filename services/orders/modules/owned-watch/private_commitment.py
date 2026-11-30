"""Private review commitment and retention authority from exact native records."""

import asyncio
from hashlib import sha256
from typing import Literal
from uuid import UUID

from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt, ValidationError

from service_app.orders_dependencies import service
from service_app.orders_kernel import dispute_held, lock_order, lock_watch
from service_app.service_work import active_hold
from service_app.seller_base import matches_watch
from .native import check_fence_deadline, ownership, refuse, retain_watch_fence

router = APIRouter()


class Binding(Contract):
    request_id: UUID
    request_revision: StrictInt = Field(ge=1)
    buyer_id: UUID
    brand_id: UUID
    watch_id: UUID


class Wire(Contract):
    schema_version: Literal[1]
    hold_until: AwareDatetime
    binding: Binding


async def current_allocation(tx, exact):
    rows = await tx.fetch('''SELECT b.order_id FROM l13_job_bindings b
      WHERE b.binding->>'request_id'=$1::uuid::text AND b.binding->>'request_revision'=$2::bigint::text
        AND b.binding->>'buyer_id'=$3::uuid::text AND b.binding->>'organization_id'=$4::uuid::text
        AND b.binding->>'watch_id'=$5::uuid::text AND b.binding->>'order_kind'='customization_job' LIMIT 2''', *exact)
    if len(rows) > 1:
        raise ConnectionError('private_review_commitment_ambiguous')
    return rows[0]['order_id'] if rows else None


@router.post('/internal/v1/customization-private-review-commitments')
async def commitment(request: Request):
    service(request, 'eligibility')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw)+len(chunk) > 8192:
            raise refuse('private_review_binding_too_large', 413)
        raw.extend(chunk)
    try:
        intent = Wire.model_validate_json(raw)
    except ValidationError:
        raise refuse('private_review_binding_invalid', 422) from None
    body = intent.binding
    digest = sha256(raw).hexdigest()
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool,
            lock_key='owned-watch-request:' + str(body.request_id)) as tx:
            await check_fence_deadline(tx, intent.hold_until)
            exact = (body.request_id, body.request_revision, body.buyer_id, body.brand_id, body.watch_id)
            allocation = await current_allocation(tx, exact)
            if allocation is not None:
                order = await lock_order(tx, allocation)
                watch = await lock_watch(tx, body.watch_id)
                original = await tx.fetchval('''WITH candidates AS (
                    SELECT receipt_id AS source FROM l24_customization_intake_receipts WHERE request_id=$1
                        AND request_revision=$2 AND buyer_id=$3 AND brand_id=$4 AND watch_id=$5
                    UNION ALL SELECT operation_id FROM l24_customization_seller_bases WHERE request_id=$1
                        AND request_revision=$2 AND buyer_id=$3 AND brand_id=$4 AND watch_id=$5
                    UNION ALL SELECT operation_id FROM l24_owned_watch_operations WHERE request_id=$1
                        AND request_revision=$2 AND buyer_id=$3 AND command->>'brand_id'=$4::uuid::text AND watch_id=$5
                        AND catalog_ack IS NOT NULL AND NOT rejected
                    ) SELECT source FROM candidates WHERE (SELECT count(*) FROM candidates)=1''', *exact)
                if original is None:
                    raise ConnectionError('private_review_origin_unavailable')
                owned = original
                current = watch['source_id'] == order['id'] and watch['status'] == 'reserved'
                # A financial expiry is not sufficient to discard outstanding custody.
                closed = await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l13_unpaid_release_receipts r
                   WHERE r.order_id=$1 AND r.watch_id=$2)
                   AND NOT EXISTS(SELECT 1 FROM l24_customization_confirmed_orders c WHERE c.order_id=$1)
                   AND NOT EXISTS(SELECT 1 FROM l24_custody_records c WHERE c.order_id=$1::uuid::text)
                   AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations_active c WHERE c.order_id=$1)''',
                    order['id'], body.watch_id)
                settled = await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l13_money_operations m
                    JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
                    JOIN l13_movement_origins origin ON origin.operation_id=m.id AND origin.operation_revision=m.revision
                    JOIN l13_release_recovery_confirmations proof ON proof.event_id=origin.confirmation_event_id
                      AND proof.operation_id=m.id
                    JOIN l24_custody_records c ON c.order_id=m.order_id::text
                    JOIN l24_custody_operations r ON r.order_id=c.order_id AND r.operation_id=c.body::jsonb->>'receipt_id'
                    JOIN l24_custody_origins custodied ON custodied.operation_id=r.operation_id
                    WHERE m.order_id=$1 AND m.kind='release' AND m.state='confirmed' AND p.currency='USD'
                      AND p.total_minor=m.amount_minor AND (m.request->'release_amounts'->>'transfer_minor')::bigint>0
                      AND c.body::jsonb->>'state'='received' AND c.body::jsonb->'held'='false'::jsonb
                      AND c.body::jsonb->>'custodian'=$2::uuid::text AND r.result::jsonb->>'buyer_received_at' IS NOT NULL
                      AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations_active a WHERE a.order_id=m.order_id))''',
                    order['id'], body.buyer_id)
                active = not ((order['state'] == 'expired_released' and closed is True or settled is True)
                              and not await dispute_held(tx, order['id']) and not await active_hold(tx, order['id']))
            else:
                intake = await tx.fetchrow('''SELECT * FROM l24_customization_intake_receipts WHERE request_id=$1
                    AND request_revision=$2 AND buyer_id=$3 AND brand_id=$4 AND watch_id=$5''', *exact)
                base = await tx.fetchrow('''SELECT * FROM l24_customization_seller_bases WHERE request_id=$1
                    AND request_revision=$2 AND buyer_id=$3 AND brand_id=$4 AND watch_id=$5''', *exact)
                if intake:
                    watch = await lock_watch(tx, body.watch_id)
                    owned = intake['receipt_id']
                    active = True  # The brand has actually received the watch; a receipt is not a handback.
                    current = (watch['status'],watch['revision'],watch['organization_id'],watch['sale_mode']) == (
                        'available',intake['watch_revision'],body.brand_id,'owned_job')
                elif base:
                    watch = await lock_watch(tx, body.watch_id)
                    owned = base['operation_id']
                    current = matches_watch(base, watch) and base['catalog_ack'] is not None and not base['rejected']
                    released = await tx.fetchval('SELECT 1 FROM l24_seller_base_releases WHERE reservation_id=$1', owned)
                    active = released is None
                else:
                    admitted = await tx.fetchrow('''SELECT * FROM l24_owned_watch_operations WHERE request_id=$1
                        AND request_revision=$2 AND buyer_id=$3 AND command->>'brand_id'=$4::uuid::text AND watch_id=$5
                        AND catalog_ack IS NOT NULL AND NOT rejected ORDER BY source_revision DESC LIMIT 1''', *exact)
                    if admitted is None:
                        raise ConnectionError('private_review_commitment_unavailable')
                    order, receipt, watch = await ownership(tx, body.buyer_id, body.watch_id, None, title_only=True)
                    owned = admitted['operation_id']
                    current = ((order['id'], order['buyer_id'], receipt['receipt_id'], watch['revision']) ==
                        (admitted['sale_order_id'], body.buyer_id, admitted['receipt_id'], admitted['watch_revision'])
                        and (watch['status'] == 'available' or watch['status'] == 'reserved' and watch['source_id'] == order['id']))
                    # The purchase does not itself create a customization obligation.
                    active = False
            if await current_allocation(tx, exact) != allocation:
                raise ConnectionError('private_review_commitment_changed')
            await retain_watch_fence(tx, body.watch_id, digest, intent.hold_until)
            result = {'commitment_id': str(owned), 'commitment_current': current,
                      'watch_revision': watch['revision'], 'active_obligation': active}
            return JSONResponse({'binding_hash': digest, 'held_until': intent.hold_until.isoformat(), 'result': result},
                                headers={'Cache-Control': 'no-store'})
    except (ConnectionError, TimeoutError, ValueError):
        raise refuse('private_review_commitment_unavailable', 503) from None