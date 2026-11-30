"""Exact lookup and safe compensation of an unfinalized auction-open intent."""

import asyncio
from typing import Literal
from uuid import UUID

from bt_contracts.orders.allocation.v2 import Commitment
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Header, Request

from service_app.orders_dependencies import service
from service_app.orders_kernel import audit, command, decoded, lock_watch, operation_digest, watch_fact
from service_app.request_body import command_body
from .native import error, private

router = APIRouter()


class Compensation(Contract):
    operation_id: UUID
    original: Commitment
    receipt_id: UUID
    reason: Literal['listing_changed']


async def original(tx, opening):
    if opening.kind != 'auction_open':
        raise error('auction_open_required', 422)
    row = await tx.fetchrow('SELECT digest,result FROM l08_operations WHERE actor_key=\'service:auction\' AND idempotency_key=$1',
                            opening.operation_key)
    if not row:
        raise error('auction_open_unknown', 404)
    if row['digest'] != operation_digest('commitment', opening.model_dump()):
        raise error('auction_open_binding_changed', 409)
    return decoded(row['result'])


@router.post('/internal/v1/auction-start-operations/lookup')
async def lookup(request: Request):
    service(request, 'auction')
    body = await command_body(request, Commitment)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool,
                lock_key='l08-op:service:auction:' + body.operation_key) as tx:
            result = await original(tx, body)
            watch = await lock_watch(tx, body.watch_id)
            current = (watch['listing_id'], watch['listing_revision'], watch['status'], watch['source_id'], watch['source_kind']) == (
                body.listing_id, body.listing_revision, 'fenced', body.source_id, 'auction_open',
            ) and not watch['auction_committed']
            return private({'operation_key': body.operation_key, 'auction_id': str(body.source_id),
                            'result': result, 'fence_current': current and result['status'] == 'succeeded'})
    except (ConnectionError, TimeoutError):
        raise error('auction_open_unavailable', 503) from None


@router.post('/internal/v1/auction-start-compensations')
async def compensate(request: Request, idempotency_key: str = Header(default='')):
    service(request, 'auction')
    body = await command_body(request, Compensation)
    if idempotency_key != str(body.operation_id) or idempotency_key == body.original.operation_key:
        raise error('operation_key_mismatch', 422)

    async def apply(tx):
        opening = body.original
        result = await original(tx, opening)
        if result['id'] != str(body.receipt_id) or result['status'] != 'succeeded':
            raise error('auction_open_binding_changed', 409)
        watch = await lock_watch(tx, opening.watch_id)
        if (watch['listing_id'], watch['source_id'], watch['status'], watch['source_kind']) != (
            opening.listing_id, opening.source_id, 'fenced', 'auction_open',
        ) or watch['auction_committed'] or watch['revision'] != result['watch']['revision']:
            raise error('auction_open_now_committed', 409)
        changed = await tx.fetchrow('''UPDATE l08_watches SET status='available',source_id=NULL,source_kind=NULL,
                    revision=revision+1 WHERE id=$1 RETURNING *''', opening.watch_id)
        await audit(tx, opening.watch_id, 'service:auction', 'auction-open-compensated',
                    'Exact uncommitted listing change', changed['revision'])
        return {'status': 'succeeded', 'watch': watch_fact(changed), 'auction_id': str(opening.source_id),
                'original_receipt_id': str(body.receipt_id)}
    try:
        async with asyncio.timeout(2):
            return private(await command(request.app.state.pool, 'service:auction', idempotency_key,
                'auction-open-compensate', body.model_dump(), apply, request_id=request.state.request_id))
    except (ConnectionError, TimeoutError):
        raise error('auction_open_unavailable', 503) from None
