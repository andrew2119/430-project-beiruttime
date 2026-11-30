"""Current bounded financial status of the exact auction order."""

import asyncio
from time import monotonic
from uuid import UUID

from bt_contracts_core.models import Contract
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import Field, StrictInt

from service_app.orders_dependencies import service
from service_app.request_body import command_body
from .native import error

router = APIRouter()


class Order(Contract):
    order_id: UUID
    auction_id: UUID
    watch_id: UUID


class Orders(Contract):
    orders: list[Order] = Field(min_length=1, max_length=50)


class Snapshot(Contract):
    schema_version: StrictInt = Field(ge=1,le=1)
    orders: list[Order] = Field(min_length=51,max_length=4096)


@router.post('/internal/v2/auction-financial-facts')
async def facts(request: Request):
    service(request, 'auction')
    body = await command_body(request, Orders, limit=16384)
    return await snapshot(request,body.orders,timeout=2)


@router.post('/internal/v2/auction-financial-snapshot')
async def bulk(request: Request):
    cutoff = monotonic()+.4
    try:
        async with asyncio.timeout(.4):
            service(request,'auction')
            body = await command_body(request,Snapshot,limit=672*1024)
            return await snapshot(request,body.orders,timeout=.34,cutoff=cutoff)
    except TimeoutError:
        raise error('auction_financial_unavailable',503) from None


async def snapshot(request,orders,*,timeout,cutoff=None):
    ids = [item.order_id for item in orders]
    if len(set(ids)) != len(ids):
        raise error('auction_order_scope_invalid', 422)
    try:
        budget = timeout if cutoff is None else min(timeout,cutoff-monotonic()-.025)
        if budget<=0:
            raise TimeoutError()
        async with asyncio.timeout(budget), request.app.state.pool.acquire() as tx:
            rows = await tx.fetch('''WITH requested AS (SELECT unnest($1::uuid[]) AS id), pending_movements AS (
                SELECT DISTINCT m.order_id FROM requested r JOIN l13_money_operations m ON m.order_id=r.id
                WHERE m.state='pending' AND m.kind IN ('release','refund')
            ) SELECT o.id,o.watch_id,o.revision+o.financial_revision AS revision,o.state,
                q.snapshot->>'authorization_source_id' AS auction_id,
                EXISTS(SELECT 1 FROM l13_journal_groups g JOIN l13_payment_origins origin ON origin.posting_id=g.id
                       WHERE g.order_id=o.id AND g.currency='USD' AND g.total_minor=o.total_minor) AS posted,
                EXISTS(SELECT 1 FROM l13_unpaid_release_receipts u WHERE u.order_id=o.id AND u.watch_id=o.watch_id) AS unpaid_released,
                EXISTS(SELECT 1 FROM l13_money_reconciliations_active a WHERE a.order_id=o.id) AS reconciling,
                EXISTS(SELECT 1 FROM l13_payment_attempts a WHERE a.order_id=o.id AND a.state IN ('pending','held')) AS attempt_unconfirmed,
                EXISTS(SELECT 1 FROM l13_money_operations m JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
                  JOIN l13_movement_origins original ON original.operation_id=m.id AND original.operation_revision=m.revision
                  JOIN l13_release_recovery_confirmations c ON c.event_id=original.confirmation_event_id AND c.operation_id=m.id
                  WHERE m.order_id=o.id AND m.kind='release' AND m.state='confirmed' AND p.currency='USD' AND p.total_minor=m.amount_minor
                  AND (m.request->'release_amounts'->>'transfer_minor')::bigint>0) AS released,
                pending_movements.order_id IS NOT NULL AS money_pending
                FROM requested r JOIN l08_orders o ON o.id=r.id JOIN l13_order_quotes q ON q.order_id=o.id AND q.quote_id=o.quote_id
                LEFT JOIN pending_movements ON pending_movements.order_id=o.id
                WHERE o.currency='USD' AND o.order_kind='sale'
                  AND q.snapshot->>'kind'='winner' AND q.snapshot->>'source_verified'='true' ''', ids)
    except (ConnectionError, TimeoutError):
        raise error('auction_financial_unavailable', 503) from None
    by_order = {row['id']: row for row in rows}
    items = []
    for order in orders:
        row = by_order.get(order.order_id)
        if not row or (row['auction_id'], row['watch_id']) != (str(order.auction_id), order.watch_id):
            raise error('auction_financial_unavailable', 503)
        state = financial_state(row)
        if state is None:
            raise error('auction_financial_unavailable', 503)
        items.append(order.model_dump(mode='json') | {'revision': row['revision'], 'state': state})
    result = JSONResponse({'schema_version':1,'items':items},headers={'Cache-Control':'no-store'})
    if len(result.body)>896*1024 or (cutoff is not None and monotonic()>=cutoff):
        raise error('auction_financial_unavailable',503)
    return result


def financial_state(row):
    state = row['state']
    if (row['reconciling'] or row['money_pending'] or row['attempt_unconfirmed']
            or state in ('expired_fenced', 'payment_unknown')):
        return 'unknown'
    if row['released'] and row['posted'] and state in ('paid_out', 'paid_held'):
        return 'released'
    if state == 'paid_held' and row['posted']:
        return 'paid_held'
    if not row['posted']:
        if state == 'expired_released' and row['unpaid_released']:
            return 'unpaid_released'
        if state == 'awaiting_notification':
            return 'pending'
        if state == 'awaiting_payment':
            return 'unpaid'
    return None
