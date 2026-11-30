"""Read the canonical reservation and listing disposition without changing either."""

import asyncio
from typing import Annotated, Literal
from uuid import UUID

from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field, StrictInt

from service_app.orders_dependencies import principal, service
from service_app.request_body import command_body
from .native import error, private
from .seller_sales import scoped

router = APIRouter()

ACTIVE = "o.state='awaiting_payment' AND o.deadline>statement_timestamp() AND NOT o.posted AND NOT o.reconciling"

FACTS = '''SELECT w.id AS watch_id,w.listing_id,w.listing_revision,w.status,w.source_kind,
    o.id AS reservation_id,o.deadline AS expires_at,o.state,
    EXISTS(SELECT 1 FROM l13_journal_groups j WHERE j.order_id=o.id) AS posted,
    EXISTS(SELECT 1 FROM l13_money_reconciliations_active r WHERE r.order_id=o.id) AS reconciling,
    EXISTS(SELECT 1 FROM l13_money_operations m JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=m.order_id
        JOIN l13_movement_origins origin ON origin.operation_id=m.id AND origin.operation_revision=m.revision
        JOIN l13_release_recovery_confirmations proof ON proof.operation_id=m.id AND proof.event_id=origin.confirmation_event_id
        WHERE m.order_id=o.id AND m.kind='release' AND m.state='confirmed'
        AND p.currency='USD' AND p.total_minor=m.amount_minor AND (m.request->'release_amounts'->>'transfer_minor')::bigint>0
    ) AS released
    FROM l08_watches w LEFT JOIN l08_orders o ON o.id=w.source_id AND o.watch_id=w.id AND o.order_kind='sale'
      AND o.listing_id=w.listing_id AND o.seller_id=w.seller_id AND o.organization_id IS NOT DISTINCT FROM w.organization_id
    WHERE (($2::uuid IS NULL AND w.organization_id IS NULL AND w.seller_id=$1) OR w.organization_id=$2)'''


def reservation(row):
    return {'listing_id': str(row['listing_id']), 'watch_id': str(row['watch_id']),
            'reservation_id': str(row['reservation_id']), 'expires_at': row['expires_at'].isoformat(),
            'next_action': 'wait_for_payment'}


class Listing(Contract):
    listing_id: UUID
    watch_id: UUID
    listing_revision: Annotated[StrictInt, Field(ge=1, lt=2**63)]


class Listings(Contract):
    actor_id: UUID
    organization_id: UUID | None
    items: list[Listing] = Field(max_length=10000)


@router.post('/internal/v1/seller-listing-dispositions')
async def dispositions(request: Request):
    service(request, 'catalog')
    body = await command_body(request, Listings, limit=2_000_000)
    if len({item.listing_id for item in body.items}) != len(body.items):
        raise error('listing_scope_invalid', 422)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            rows = await tx.fetch('SELECT o.*, (' + ACTIVE.replace('o.deadline', 'o.expires_at') + ') AS active FROM ('
                + FACTS + ' AND w.id=ANY($3::uuid[])) o', body.actor_id, body.organization_id,
                [item.watch_id for item in body.items])
    except (ConnectionError, TimeoutError):
        raise error('listing_dispositions_unavailable', 503) from None
    by_watch = {row['watch_id']: row for row in rows}
    result = []
    for item in body.items:
        row = by_watch.get(item.watch_id)
        state, held = 'unavailable', None
        if row and (row['listing_id'], row['listing_revision']) == (item.listing_id, item.listing_revision):
            if row['released']:
                state = 'released'
            elif row['active'] and row['status'] == 'reserved':
                state, held = 'reserved', reservation(row)
            elif (row['status'] == 'available' or row['source_kind'] in ('auction_open', 'first_bid')):
                state = 'available'
            elif row['state'] in ('awaiting_notification', 'awaiting_payment', 'payment_unknown', 'expired_fenced'):
                raise error('reservation_outcome_unavailable', 503)
        result.append(item.model_dump(mode='json') | {'disposition': state, 'reservation': held})
    return private({'actor_id': str(body.actor_id), 'organization_id': str(body.organization_id) if body.organization_id else None,
                    'items': result})


@router.get('/internal/v2/seller-summary/reservations')
async def reservations(request: Request, actor_id: UUID, organization_id: UUID | None = None,
                       tab: Literal['live'] = 'live', limit: int = Query(20, ge=1, le=50),
                       cursor: UUID | None = None, actor=Depends(principal)):
    scoped(actor, actor_id, organization_id)
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool) as tx:
            page = await tx.fetchrow('WITH all_facts AS MATERIALIZED (' + FACTS + '''), active AS MATERIALIZED (
                SELECT * FROM all_facts o WHERE status='reserved' AND ''' + ACTIVE.replace('o.deadline', 'o.expires_at') + ''')
                SELECT (SELECT count(*) FROM active) AS total,
                    (SELECT count(*) FROM active WHERE reservation_id <= $3::uuid) AS "offset",
                    ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM active WHERE reservation_id=$3)) AS valid_cursor,
                    EXISTS(SELECT 1 FROM all_facts o WHERE status='reserved'
                        AND state IN ('awaiting_notification','awaiting_payment','payment_unknown','expired_fenced')
                        AND (''' + ACTIVE.replace('o.deadline', 'o.expires_at') + ''') IS NOT TRUE) AS uncertain,
                    ARRAY(SELECT to_jsonb(a) FROM active a WHERE $3::uuid IS NULL OR reservation_id>$3
                        ORDER BY reservation_id LIMIT $4) AS records''', actor_id, organization_id, cursor, limit+1)
    except (ConnectionError, TimeoutError):
        raise error('reservations_unavailable', 503) from None
    if page['uncertain']:
        raise error('reservation_outcome_unavailable', 503)
    if not page['valid_cursor']:
        raise error('reservations_cursor_unknown', 409)
    from service_app.orders_kernel import decoded
    items = [{key: value for key, value in decoded(row).items() if key in ('listing_id','watch_id','reservation_id','expires_at')}
             | {'next_action': 'wait_for_payment'} for row in page['records']]
    return private({'schema_version': 2, 'actor_id': str(actor_id), 'organization_id': str(organization_id) if organization_id else None,
                    'section': 'reservations', 'tab': tab, 'cursor': str(cursor) if cursor else None,
                    'total': page['total'], 'offset': page['offset'], 'items': items[:limit],
                    'next_cursor': items[limit-1]['reservation_id'] if len(items) > limit else None})
