"""Buyer-accepted brand quotes, listed for Eligibility's operator grant review only.

Read-only: this lists what the buyer already accepted. It grants nothing; Eligibility re-validates each quote
through /internal/v3/quotes/{id}/validation before it issues a grant.
"""
from uuid import UUID

from fastapi import APIRouter, Request

from service_app import peers
from service_app.current import decoded

router = APIRouter()


@router.get('/internal/v1/brand-quotes/accepted')
async def accepted(request: Request, quote_id: UUID | None = None):
    peers.service(request, {'eligibility'})
    async with request.app.state.pool.acquire() as tx:
        rows = await tx.fetch(
            "SELECT q.id, q.source_id, q.source_revision, q.buyer_id, q.organization_id, q.snapshot, "
            "d.amounts, d.decided_at FROM l14_assessed_quotes q JOIN l14_quote_decisions d ON d.quote_id=q.id "
            "WHERE q.kind='brand' AND q.state='accepted' AND d.decision='accepted' "
            "AND ($1::uuid IS NULL OR q.id=$1) ORDER BY d.decided_at DESC LIMIT 100", quote_id)
    items = []
    for row in rows:
        snapshot = decoded(row['snapshot'])
        items.append({'quote_id': str(row['id']), 'quote_revision': snapshot['revision'],
                      'request_id': str(row['source_id']), 'request_revision': row['source_revision'],
                      'buyer_id': str(row['buyer_id']), 'organization_id': str(row['organization_id']),
                      'total_minor': decoded(row['amounts'])['payable_minor'], 'currency': snapshot['currency'],
                      'accepted_at': row['decided_at'].isoformat()})
    return {'items': items}
