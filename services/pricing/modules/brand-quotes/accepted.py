"""Buyer-accepted brand quotes, listed for Eligibility's operator grant review only.

Read-only: this lists what the buyer already accepted. It grants nothing; Eligibility re-validates each quote
through /internal/v3/quotes/{id}/validation before it issues a grant. Newest first, a page at a time: every
older page continues from the cursor the previous page returned, so no accepted quote falls out of reach.
"""
from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Request
from bt_contracts_core.errors import PublicError

from service_app import peers
from service_app.current import decoded

router = APIRouter()
PAGE = 50


def position(cursor):
    """The (accepted time, quote id) a cursor continues after; anything else is refused."""
    if cursor is None:
        return None, None
    at, _, quote = cursor.partition('|')
    try:
        return datetime.fromisoformat(at), UUID(quote)
    except ValueError:
        raise PublicError('invalid_cursor', 'Start the list again from its first page.', status=422) from None


@router.get('/internal/v1/brand-quotes/accepted')
async def accepted(request: Request, quote_id: UUID | None = None, cursor: str | None = None):
    peers.service(request, {'eligibility'})
    if cursor is not None and len(cursor) > 120:
        raise PublicError('invalid_cursor', 'Start the list again from its first page.', status=422)
    after_at, after_id = position(cursor)
    async with request.app.state.pool.acquire() as tx:
        rows = await tx.fetch(
            "SELECT q.id, q.source_id, q.source_revision, q.buyer_id, q.organization_id, q.snapshot, "
            "d.amounts, d.decided_at FROM l14_assessed_quotes q JOIN l14_quote_decisions d ON d.quote_id=q.id "
            "WHERE q.kind='brand' AND q.state='accepted' AND d.decision='accepted' "
            "AND ($1::uuid IS NULL OR q.id=$1) AND ($2::timestamptz IS NULL OR (d.decided_at, q.id) < ($2, $3::uuid)) "
            "ORDER BY d.decided_at DESC, q.id DESC LIMIT $4", quote_id, after_at, after_id, PAGE + 1)
    more = len(rows) > PAGE
    rows = rows[:PAGE]
    items = []
    for row in rows:
        snapshot = decoded(row['snapshot'])
        items.append({'quote_id': str(row['id']), 'quote_revision': snapshot['revision'],
                      'request_id': str(row['source_id']), 'request_revision': row['source_revision'],
                      'buyer_id': str(row['buyer_id']), 'organization_id': str(row['organization_id']),
                      'total_minor': decoded(row['amounts'])['payable_minor'], 'currency': snapshot['currency'],
                      'accepted_at': row['decided_at'].isoformat()})
    last = rows[-1] if more else None
    return {'items': items,
            'next_cursor': f"{last['decided_at'].isoformat()}|{last['id']}" if last else None}
