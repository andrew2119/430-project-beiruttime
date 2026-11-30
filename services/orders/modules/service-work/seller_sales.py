"""Private seller history from completed release postings, not allocation state."""

from typing import Literal
from uuid import UUID

from bt_contracts_core.errors import AccessDenied
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import require_scope
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse

from service_app.orders_dependencies import principal
from .native import error

router = APIRouter()

RELEASED = '''WITH sales AS MATERIALIZED (
    SELECT o.id,o.watch_id,o.seller_id,o.organization_id,o.revision+o.financial_revision AS revision,
           o.is_demo,m.id AS operation_id,(m.request->'release_amounts'->>'transfer_minor')::bigint AS net_minor,
           p.posted_at
      FROM l08_orders o JOIN l13_money_operations m ON m.order_id=o.id
      JOIN l13_journal_postings p ON p.movement_id=m.id AND p.order_id=o.id AND p.total_minor=m.amount_minor
      JOIN l13_movement_origins original ON original.operation_id=m.id AND original.operation_revision=m.revision
      JOIN l13_release_recovery_confirmations signed ON signed.event_id=original.confirmation_event_id
       AND signed.operation_id=m.id
      WHERE o.order_kind='sale' AND o.currency='USD' AND p.currency='USD' AND m.kind='release' AND m.state='confirmed'
        AND ($2::uuid IS NOT NULL AND o.organization_id=$2 OR
             $2::uuid IS NULL AND o.seller_id=$1 AND o.organization_id IS NULL)
        AND (m.request->'release_amounts'->>'transfer_minor')::bigint>0
)'''


def scoped(actor, actor_id, organization_id):
    if (actor.actor.subject_id, actor.actor.organization_id) != (actor_id, organization_id):
        raise AccessDenied('Current seller scope is required.')
    if organization_id is not None:
        require_scope(actor, 'orders.read', organization_id)


def row_view(row, language):
    return {key: str(row[key]) if isinstance(row[key], UUID) else row[key] for key in (
        'id','watch_id','seller_id','organization_id','revision','operation_id','is_demo',
    )} | {'title': 'بيع مكتمل' if language.startswith('ar') else 'Completed sale',
         'state': 'released', 'tab': 'sold', 'amount_minor': row['net_minor'], 'currency': 'USD',
         'next_review_at': None, 'pending_reason': None, 'next_actor': None,
         'sale_action': {'kind': 'review_released_sale', 'sale_id': str(row['id']), 'watch_id': str(row['watch_id'])}}


@router.get('/internal/v2/seller-summary/sales')
async def summary(request: Request, actor_id: UUID, organization_id: UUID | None = None,
                  tab: Literal['draft','live','sold','withdrawn'] = 'live',
                  limit: int = Query(20, ge=1, le=50), cursor: UUID | None = None, actor=Depends(principal)):
    scoped(actor, actor_id, organization_id)
    rows, total, offset = [], 0, 0
    if tab != 'sold' and cursor is not None:
        raise error('sales_cursor_unknown', 409)
    if tab == 'sold':
        async with unit_of_work(request.app.state.pool) as tx:
            # Count and page share the same statement snapshot.
            record = await tx.fetchrow(RELEASED + '''
              SELECT (SELECT count(*) FROM sales) AS total,
                (SELECT count(*) FROM sales WHERE (posted_at,id)>=(SELECT posted_at,id FROM sales WHERE id=$3)) AS offset,
                ARRAY(SELECT to_jsonb(s) FROM sales s
                WHERE $3::uuid IS NULL OR (s.posted_at,s.id)<(SELECT posted_at,id FROM sales WHERE id=$3)
                ORDER BY s.posted_at DESC,s.id DESC LIMIT $4) AS records,
                ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM sales WHERE id=$3)) AS valid_cursor''',
                actor_id, organization_id, cursor, limit + 1)
            if not record['valid_cursor']:
                raise error('sales_cursor_unknown', 409)
            from service_app.orders_kernel import decoded
            rows, total, offset = [decoded(item) for item in record['records']], record['total'], record['offset']
    language = request.headers.get('Accept-Language', '').lower()
    return JSONResponse({'schema_version': 2, 'actor_id': str(actor_id),
                         'organization_id': str(organization_id) if organization_id else None,
                         'section': 'sales', 'tab': tab, 'cursor': str(cursor) if cursor else None, 'offset': offset,
                         'items': [row_view(row, language) for row in rows[:limit]], 'total': total,
                         'next_cursor': str(rows[limit - 1]['id']) if len(rows) > limit else None},
                        headers={'Cache-Control': 'no-store'})
