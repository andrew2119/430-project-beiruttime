"""Bind a watch bought and received on Beirut Time to a customization request."""

import asyncio
import hashlib
import json
import os
from datetime import timedelta
from typing import Literal
from uuid import UUID

from asyncpg import LockNotAvailableError
from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts.catalog.request_drafts.bindings import CurrentBinding, WatchBinding
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt, TypeAdapter, ValidationError

from service_app.consent_scope import require_consent_scope
from service_app.custody_receipts import accepted_receipt_deadline, buyer_handoff_recipient, receipt as custody_receipt
from service_app.orders_dependencies import clients, current_principal, delivery_headers, service
from service_app.orders_kernel import decoded, dispute_held, lock_order, lock_watch
from service_app.request_body import command_body
from service_app.seller_base import matches_watch

router = APIRouter()
Revision = StrictInt
ROOT = '/internal/v2/customization-requests/'


class Admission(Contract):
    operation_id: UUID
    request_id: UUID
    request_revision: Revision = Field(ge=1, lt=2**31)
    binding_revision: Revision = Field(ge=0, lt=2**31-1)
    buyer_id: UUID
    brand_id: UUID
    watch_id: UUID
    purchase_order_id: UUID
    watch_revision: Revision = Field(ge=1, lt=2**31)


class FenceBinding(Contract):
    request_id: UUID
    request_revision: Revision = Field(ge=1)
    buyer_id: UUID
    brand_id: UUID
    watch_id: UUID
    watch_revision: Revision = Field(ge=1)
    request_binding_revision: Revision = Field(ge=1)
    assessment_id: UUID
    assessment_revision: Revision = Field(ge=1)
    assessment_assignment_revision: Revision = Field(ge=1)
    approver_id: UUID


class Fence(Contract):
    schema_version: Literal[1]
    hold_until: AwareDatetime
    binding: FenceBinding


def refuse(code, status):
    return PublicError(code, 'A current watch received from a Beirut Time purchase is required.', status=status)


async def latest_purchase(tx, watch_id):
    return await tx.fetchval(
        '''SELECT o.id FROM l08_orders o JOIN l13_journal_groups g ON g.order_id=o.id
           WHERE o.watch_id=$1 AND o.order_kind='sale' ORDER BY o.created_at DESC,o.id DESC LIMIT 1''', watch_id,
    )


async def ownership(tx, buyer_id, watch_id, expected_revision, *, title_only=False):
    # Use order-before-watch, matching custody and settlement. Then re-read the
    # purchase selection under the watch lock to fence a competing commitment.
    selected = await latest_purchase(tx, watch_id)
    if selected is None:
        raise refuse('owned_watch_unavailable', 403)
    order = await lock_order(tx, selected)
    watch = await lock_watch(tx, watch_id)
    if (order['watch_id'] != watch_id or order['currency'] != 'USD'
            or order['state'] not in ('paid_held', 'paid_out') or await latest_purchase(tx, watch_id) != selected
            or not title_only and (order['buyer_id'] != buyer_id or watch['status'] == 'fenced'
                 or watch['status'] == 'reserved' and watch['source_id'] != selected)):
        raise refuse('owned_watch_unavailable', 403)
    if expected_revision is not None and watch['revision'] != expected_revision:
        raise refuse('stale_revision', 409)
    origin = await tx.fetchrow(
        '''SELECT g.posted_at,q.seller_type,q.quote_revision FROM l13_journal_groups g
           JOIN l13_payment_origins p ON p.posting_id=g.id
           JOIN l13_order_quotes q ON q.order_id=g.order_id WHERE g.order_id=$1''', selected,
    )
    current = decoded(await tx.fetchval('SELECT body FROM l24_custody_records WHERE order_id=$1', str(selected)))
    receipt = await custody_receipt(tx, selected, watch_id, current, require_origin=True)
    if (not origin or not receipt or buyer_handoff_recipient(receipt, current, order['buyer_id']) is None
            or receipt.get('quote_id') != str(order['quote_id'])
            or receipt.get('quote_revision') != origin['quote_revision']
            or not receipt.get('buyer_received_at')):
        raise refuse('owned_watch_unavailable', 403)
    deadline = accepted_receipt_deadline(receipt, 72 if origin['seller_type'] == 'private' else 168)
    if (deadline is None or origin['posted_at'] > deadline - timedelta(hours=receipt['accepted_window_hours'])
            or await dispute_held(tx, selected)
            or await tx.fetchval('SELECT EXISTS(SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1)', selected)
            or await tx.fetchval("SELECT EXISTS(SELECT 1 FROM l13_money_operations WHERE order_id=$1 AND kind='refund' AND state<>'declined')", selected)):
        raise refuse('owned_watch_unavailable', 403)
    return (order, receipt, watch) if title_only else (order, receipt)


@router.get('/internal/v1/maintenance-watch-title/{watch_id}')
async def maintenance_title(watch_id: UUID, request: Request, actor_id: UUID):
    service(request, 'catalog')
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            order, receipt, watch = await ownership(tx, actor_id, watch_id, None, title_only=True)
            owned = order['buyer_id'] == actor_id
            available = False
            if owned and watch['status'] in ('available','buyer_owned'):
                available = True
            elif owned and watch['status'] == 'reserved' and watch['source_id'] == order['id']:
                deadline = accepted_receipt_deadline(receipt, 72)
                elapsed = deadline is not None and deadline <= await tx.fetchval('SELECT clock_timestamp()')
                available = elapsed and await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l13_money_operations m
                    JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
                    WHERE m.order_id=$1 AND m.kind='release' AND m.state='confirmed')''', order['id'])
            return JSONResponse({'actor_id': str(actor_id), 'watch_id': str(watch_id),
                                 'title_holder_id': str(order['buyer_id']), 'watch_revision': watch['revision'],
                                 'disposition': 'owned' if owned else 'not_owned',
                                 'commitment_available': bool(available)}, headers={'Cache-Control': 'no-store'})
    except (ConnectionError, TimeoutError):
        raise refuse('watch_title_unavailable', 503) from None


async def completed_base(tx, binding):
    retained = await tx.fetchrow('''SELECT sale_order_id,receipt_id FROM l24_owned_watch_operations
       WHERE request_id=$1 AND request_revision=$2 AND buyer_id=$3 AND watch_id=$4 AND watch_revision=$5
         AND command->>'brand_id'=$6 AND catalog_ack IS NOT NULL AND NOT rejected
         AND source_revision=(SELECT max(source_revision) FROM l24_owned_watch_operations
             WHERE request_id=$1 AND catalog_ack IS NOT NULL AND NOT rejected)''', binding.request_id, binding.request_revision, binding.buyer_id,
       binding.watch_id, binding.expected_revision, str(binding.organization_id))
    if retained is None:
        return None
    order, receipt = await ownership(tx, binding.buyer_id, binding.watch_id, binding.expected_revision)
    if (order['id'], receipt['receipt_id']) != (retained['sale_order_id'], retained['receipt_id']):
        raise refuse('owned_watch_unavailable', 409)
    deadline = accepted_receipt_deadline(receipt, 72)
    if deadline is None or await tx.fetchval('SELECT clock_timestamp()') < deadline:
        raise refuse('purchase_window_open', 409)
    if not await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l13_money_operations m
        JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
        WHERE m.order_id=$1 AND m.kind='release' AND m.state='confirmed')''', order['id']):
        raise refuse('purchase_still_held', 409)
    return order['id']


def catalog_client():
    return DependencyClient('catalog', os.environ.get('BT_CATALOG_URL', 'http://catalog:8000'), timeout=0.8, concurrency=2)


async def catalog_request(client, method, path, **options):
    try:
        headers = delivery_headers('catalog')
    except (RuntimeError, ValueError):
        raise ConnectionError('catalog_signing_unavailable') from None
    return await client.request(method, path, headers=headers, **options)


async def catalog_buyer(request, buyer_id):
    service(request, 'catalog')
    scheme, _, token = request.headers.get('X-Buyer-Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise refuse('buyer_session_required', 401)
    try:
        actor = await current_principal(clients(request.app)['identity'], token, request.state.request_id)
    except (TypeError, ValueError):
        raise refuse('buyer_session_unavailable', 503) from None
    if isinstance(actor, Unavailable):
        raise refuse('buyer_session_unavailable', 503)
    if actor.actor.subject_id != buyer_id or actor.actor.organization_id is not None or 'buyer' not in actor.roles:
        raise refuse('owned_watch_unavailable', 403)


def result(row):
    if row['rejected']:
        raise refuse('request_binding_changed', 409)
    return JSONResponse({'operation_id': str(row['operation_id']),
                         'state': 'bound' if row['catalog_ack'] is not None else 'pending'},
                        headers={'Cache-Control': 'no-store'})


@router.get('/internal/v1/customization-owned-watches')
async def owned_watches(request: Request, buyer_id: UUID,
                        limit: int = Query(25, ge=1, le=25), before: UUID | None = None):
    await catalog_buyer(request, buyer_id)
    # This is a picker, not admission evidence. The command rechecks these facts under lock.
    rows = await request.app.state.pool.fetch('''SELECT o.id,o.watch_id,w.revision AS watch_revision,o.created_at
        FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id
        JOIN l13_journal_groups g ON g.order_id=o.id JOIN l13_payment_origins p ON p.posting_id=g.id
        JOIN l24_custody_records c ON c.order_id=o.id::text
        JOIN l24_custody_operations r ON r.order_id=c.order_id AND r.operation_id=c.body::jsonb->>'receipt_id'
        JOIN l24_custody_origins s ON s.operation_id=r.operation_id
        WHERE o.buyer_id=$1 AND o.order_kind='sale' AND o.currency='USD' AND o.state IN ('paid_held','paid_out')
          AND (w.status IN ('available','buyer_owned') OR (w.status='reserved' AND w.source_id=o.id))
          AND c.body::jsonb->>'state'='received' AND c.body::jsonb->'held'='false'::jsonb
          AND r.result::jsonb->>'state'='received' AND r.result::jsonb->>'buyer_received_at' IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM l08_orders later JOIN l13_journal_groups paid ON paid.order_id=later.id
              WHERE later.watch_id=o.watch_id AND later.order_kind='sale' AND (later.created_at,later.id)>(o.created_at,o.id))
          AND NOT EXISTS(SELECT 1 FROM l13_money_operations m
              WHERE m.order_id=o.id AND m.kind='refund' AND m.state<>'declined')
          AND ($2::uuid IS NULL OR (o.created_at,o.id)<(SELECT a.created_at,a.id FROM l08_orders a
               WHERE a.id=$2 AND a.buyer_id=$1 AND a.order_kind='sale'))
        ORDER BY o.created_at DESC,o.id DESC LIMIT $3''', buyer_id, before, limit + 1)
    language = request.headers.get('Accept-Language', '').split(',')[0].strip().lower()
    label = 'ساعة من مشترياتك' if language == 'ar' or language.startswith('ar-') else 'Watch from your purchases'
    return JSONResponse({'items': [
        {'watch_id': str(row['watch_id']), 'watch_revision': row['watch_revision'],
         'purchase_order_id': str(row['id']), 'label': label}
        for row in rows[:limit]], 'next_cursor': str(rows[limit - 1]['id']) if len(rows) > limit else None},
        headers={'Cache-Control': 'no-store'})


@router.post('/internal/v1/customization-owned-watches/admit')
async def admit(request: Request):
    service(request, 'catalog')
    body = await command_body(request, Admission)
    buyer = body.buyer_id
    await catalog_buyer(request, buyer)
    pool = request.app.state.pool
    try:
        async with asyncio.timeout(3), unit_of_work(pool, lock_key='owned-watch-operation:' + str(body.operation_id)) as tx:
            prior = await tx.fetchrow('SELECT * FROM l24_owned_watch_operations WHERE operation_id=$1', body.operation_id)
            if prior:
                if prior['buyer_id'] != buyer:
                    raise refuse('operation_unknown', 404)
                original = decoded(prior['command'])
                stable = (prior['request_id'], prior['request_revision'], prior['watch_id'], prior['watch_revision'],
                          original['expected_binding_revision'], original['brand_id'], prior['sale_order_id'])
                if stable != (body.request_id, body.request_revision, body.watch_id, body.watch_revision,
                              body.binding_revision, str(body.brand_id), body.purchase_order_id):
                    raise refuse('operation_conflict', 409)
                return result(prior)
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'owned-watch-request:' + str(body.request_id))
            if await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l24_owned_watch_operations
                                    WHERE request_id=$1 AND catalog_ack IS NULL AND NOT rejected)''', body.request_id):
                raise refuse('owned_watch_pending', 409)
            order, receipt = await ownership(tx, buyer, body.watch_id, body.watch_revision)
            if order['id'] != body.purchase_order_id:
                raise refuse('owned_watch_unavailable', 403)
            await require_consent_scope(tx, body.request_id, body.request_revision, buyer, body.brand_id)
            revision = await tx.fetchval('SELECT COALESCE(max(source_revision),0)+1 FROM l24_owned_watch_operations WHERE request_id=$1', body.request_id)
            command = WatchBinding(operation_id=body.operation_id, source_revision=revision,
                                   expected_binding_revision=body.binding_revision,
                                   request_revision=body.request_revision, buyer_id=buyer,
                                   brand_id=body.brand_id, watch_id=body.watch_id)
            row = await tx.fetchrow('''INSERT INTO l24_owned_watch_operations(operation_id,request_id,request_revision,
                                     buyer_id,sale_order_id,watch_id,watch_revision,receipt_id,source_revision,command)
                                     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING *''',
                                    body.operation_id, body.request_id, body.request_revision, buyer, order['id'],
                                    body.watch_id, body.watch_revision, receipt['receipt_id'], revision, command.model_dump_json())
            return result(row)
    except (TimeoutError, ConnectionError):
        raise refuse('owned_watch_unavailable', 503) from None


@router.get('/internal/v1/customization-owned-watches/{watch_id}')
async def owned_watch(watch_id: UUID, request: Request, request_id: UUID, buyer_id: UUID, brand_id: UUID,
                      request_revision: int = Query(ge=1, lt=2**31),
                      source_revision: int = Query(ge=1, lt=2**31)):
    service(request, 'catalog')
    async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
        row = await tx.fetchrow('''SELECT * FROM l24_owned_watch_operations WHERE request_id=$1 AND request_revision=$2
            AND source_revision=$3 AND buyer_id=$4 AND command->>'brand_id'=$5 AND watch_id=$6
            AND catalog_ack IS NOT NULL AND NOT rejected
            AND source_revision=(SELECT max(source_revision) FROM l24_owned_watch_operations
                WHERE request_id=$1 AND catalog_ack IS NOT NULL AND NOT rejected)''', request_id, request_revision, source_revision,
            buyer_id, str(brand_id), watch_id)
        if row is None:
            raise refuse('owned_watch_unavailable', 403)
        order, receipt, watch = await ownership(tx, buyer_id, watch_id, None, title_only=True)
        current = (order['buyer_id'], order['id'], receipt['receipt_id']) == (
            buyer_id, row['sale_order_id'], row['receipt_id'],
        )
        commitment = current and (watch['status'] in ('available','buyer_owned') or (
            watch['status'] == 'reserved' and watch['source_id'] == order['id']
        ))
        return JSONResponse({'request_id': str(request_id), 'buyer_id': str(buyer_id), 'brand_id': str(brand_id),
                             'request_revision': request_revision, 'source_revision': source_revision,
                             'watch_id': str(watch_id), 'watch_revision': watch['revision'], 'current': current,
                             'commitment_current': commitment and watch['revision'] == row['watch_revision']},
                            headers={'Cache-Control': 'no-store'})


@router.post('/internal/v1/eligibility-fences')
async def eligibility_fence(request: Request):
    service(request, 'eligibility')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 8192:
            raise refuse('fence_too_large', 413)
        raw.extend(chunk)
    try:
        intent = TypeAdapter(Fence).validate_json(raw)
    except ValidationError:
        raise refuse('invalid_fence', 422) from None
    digest = hashlib.sha256(raw).hexdigest()
    try:
        return await apply_eligibility_fence(request, intent, digest)
    except (TimeoutError, ConnectionError):
        raise refuse('eligibility_fence_unavailable', 503) from None


async def exact_fence_denial(tx, intent, digest):
    await check_fence_deadline(tx, intent.hold_until)
    return JSONResponse({'detail': {'status': 'denied', 'binding_hash': digest}}, status_code=409,
                        headers={'Cache-Control': 'no-store'})


async def apply_eligibility_fence(request, intent, digest):
    binding = intent.binding
    async with asyncio.timeout(2), unit_of_work(request.app.state.pool,
            lock_key='owned-watch-request:' + str(binding.request_id)) as tx:
        await check_fence_deadline(tx, intent.hold_until)
        outside = await tx.fetchrow('''SELECT * FROM l24_customization_intake_receipts i
            WHERE request_id=$1 AND request_revision=$2 AND buyer_id=$3 AND brand_id=$4 AND watch_id=$5
              AND watch_revision=$6 AND NOT EXISTS(SELECT 1 FROM l24_customization_intake_receipts later
                  WHERE later.request_id=i.request_id AND later.request_revision>i.request_revision)''',
            binding.request_id, binding.request_revision, binding.buyer_id, binding.brand_id,
            binding.watch_id, binding.watch_revision)
        if outside is not None:
            watch = await lock_watch(tx, binding.watch_id)
            if (watch['sale_mode'], watch['status'], watch['revision'], watch['organization_id']) != (
                'owned_job', 'available', binding.watch_revision, binding.brand_id,
            ):
                return await exact_fence_denial(tx, intent, digest)
            return await retain_consent_watch_fence(tx, binding, digest, intent.hold_until)
        reserved = await tx.fetchrow('''SELECT * FROM l24_customization_seller_bases WHERE request_id=$1 AND request_revision=$2
            AND buyer_id=$3 AND brand_id=$4 AND watch_id=$5 AND watch_revision=$6
            AND NOT rejected AND (catalog_ack->>'binding_revision')::integer<=$7''',
            binding.request_id, binding.request_revision, binding.buyer_id, binding.brand_id, binding.watch_id,
            binding.watch_revision, binding.request_binding_revision)
        if reserved is not None:
            watch = await lock_watch(tx, binding.watch_id)
            if not matches_watch(reserved, watch):
                return await exact_fence_denial(tx, intent, digest)
            return await retain_consent_watch_fence(tx, binding, digest, intent.hold_until)
        try:
            order, receipt, watch = await ownership(tx, binding.buyer_id, binding.watch_id, None, title_only=True)
        except PublicError as error:
            if error.code in {'watch_unknown', 'order_unknown', 'owned_watch_unavailable'}:
                raise ConnectionError('owned_watch_evidence_unavailable') from None
            raise
        if (order['buyer_id'] != binding.buyer_id or watch['revision'] != binding.watch_revision
                or watch['status'] not in {'available', 'reserved', 'buyer_owned'}
                or watch['status'] == 'reserved' and watch['source_id'] != order['id']):
            return await exact_fence_denial(tx, intent, digest)
        approved = await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l24_owned_watch_operations
            WHERE request_id=$1 AND request_revision=$2 AND buyer_id=$3 AND watch_id=$4 AND watch_revision=$5
              AND sale_order_id=$6 AND receipt_id=$7 AND command->>'brand_id'=$8
              AND (catalog_ack->>'binding_revision')::integer<=$9 AND NOT rejected
              AND source_revision=(SELECT max(source_revision) FROM l24_owned_watch_operations
                  WHERE request_id=$1 AND catalog_ack IS NOT NULL AND NOT rejected))''',
            binding.request_id, binding.request_revision, binding.buyer_id, binding.watch_id, binding.watch_revision,
            order['id'], receipt['receipt_id'], str(binding.brand_id), binding.request_binding_revision)
        if not approved:
            return await exact_fence_denial(tx, intent, digest)
        return await retain_consent_watch_fence(tx, binding, digest, intent.hold_until)


async def retain_consent_watch_fence(tx, binding, digest, held_until):
    try:
        await require_consent_scope(tx, binding.request_id, binding.request_revision, binding.buyer_id, binding.brand_id)
    except PublicError as error:
        if error.code == 'consent_withdrawn':
            return await exact_fence_denial(tx, Fence(schema_version=1, hold_until=held_until, binding=binding), digest)
        raise
    await retain_watch_fence(tx, binding.watch_id, digest, held_until)
    await tx.execute('''INSERT INTO l24_consent_watch_holds VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING''',
                     binding.watch_id, digest, binding.request_id, binding.request_revision,
                     binding.buyer_id, binding.brand_id)
    return private_fence(digest, held_until)


async def check_fence_deadline(tx, held_until):
    now = await tx.fetchval('SELECT clock_timestamp()')
    if not now < held_until <= now + timedelta(seconds=5):
        raise refuse('invalid_fence_deadline', 409)


async def retain_watch_fence(tx, watch_id, digest, held_until):
    await check_fence_deadline(tx, held_until)
    await tx.execute('DELETE FROM l24_eligibility_watch_fences WHERE watch_id=$1 AND held_until<=clock_timestamp()', watch_id)
    await tx.execute('''INSERT INTO l24_eligibility_watch_fences VALUES($1,$2,$3)
                        ON CONFLICT DO NOTHING''', watch_id, digest, held_until)


def private_fence(digest, deadline):
    return JSONResponse({'binding_hash': digest, 'held_until': deadline.isoformat()}, headers={'Cache-Control': 'no-store'})


async def deliver_one(pool, client):
    async with unit_of_work(pool) as tx:
        row = await tx.fetchrow('''SELECT * FROM l24_owned_watch_operations
          WHERE catalog_ack IS NULL AND NOT rejected AND retry_at<=clock_timestamp()
          ORDER BY retry_at,operation_id LIMIT 1 FOR UPDATE SKIP LOCKED''')
        if row is None:
            return
        operation = row['operation_id']
        try:
            async with asyncio.timeout(2):
                await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                                 'owned-watch-request:' + str(row['request_id']))
                if await tx.fetchval('''SELECT 1 FROM l24_owned_watch_operations o
                    JOIN l24_eligibility_watch_fences f ON f.watch_id=o.watch_id
                    WHERE o.request_id=$1 AND o.catalog_ack IS NOT NULL AND f.held_until>clock_timestamp()''',
                    row['request_id'],
                ):
                    raise ConnectionError('owned_watch_fence_active')
                order, receipt = await ownership(tx, row['buyer_id'], row['watch_id'], row['watch_revision'])
                if (order['id'], receipt['receipt_id']) != (row['sale_order_id'], row['receipt_id']):
                    raise refuse('owned_watch_unavailable', 403)
                command = WatchBinding.model_validate(decoded(row['command']))
                reply = await catalog_request(client, 'POST', ROOT + str(row['request_id']) + '/owned-watch',
                                              json=command.model_dump(mode='json'))
                if isinstance(reply, Unavailable):
                    raise ConnectionError('catalog_unavailable')
                if reply.status_code != 200:
                    if reply.status_code in (403, 404, 409, 422):
                        raise refuse('request_binding_changed', 409)
                    raise ConnectionError('catalog_unavailable')
                ack = CurrentBinding.model_validate(reply.json())
                if (ack.request_id, ack.request_revision, ack.binding_revision, ack.watch_id) != (
                    row['request_id'], row['request_revision'], command.expected_binding_revision + 1, row['watch_id'],
                ):
                    raise ConnectionError('catalog_binding_changed')
        except PublicError:
            await tx.execute('UPDATE l24_owned_watch_operations SET rejected=true WHERE operation_id=$1', operation)
        except (ConnectionError, TimeoutError, ValueError):
            await tx.execute("UPDATE l24_owned_watch_operations SET retry_at=clock_timestamp()+interval '10 seconds' WHERE operation_id=$1", operation)
        else:
            await tx.execute('UPDATE l24_owned_watch_operations SET catalog_ack=$2::jsonb WHERE operation_id=$1', operation, ack.model_dump_json())


async def relay(app, stop):
    client = catalog_client()
    try:
        while not stop.is_set():
            try:
                await deliver_one(app.state.pool, client)
            except LockNotAvailableError:
                # A current watch fence delays this exact delivery; no acknowledgement is invented.
                pass
            try:
                await asyncio.wait_for(stop.wait(), timeout=2)
            except TimeoutError:
                pass
    finally:
        await client.aclose()
