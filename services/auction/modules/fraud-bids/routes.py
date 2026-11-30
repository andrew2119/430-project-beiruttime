"""Accepted bids for a trust reviewer's check. No amounts or bid ceilings leave Auction."""
from uuid import UUID
from fastapi import APIRouter, Request
from bt_contracts_core.errors import PublicError
from bt_runtime.principal import require_scope

router = APIRouter(tags=['fraud-facts'])
MAX_BIDS = 5000


@router.get('/internal/v1/fraud-facts/bids')
async def bids(seller_id: UUID, watch_id: UUID, request: Request):
    person = await request.app.state.auction.dependencies.principal(request)
    require_scope(person, 'moderation.review')
    async with request.app.state.pool.acquire(timeout=2) as tx:
        # This seller's last 30 days, and every bid on the watch under review.
        rows = await tx.fetch(
            """SELECT b.auction_id,b.sequence,b.bidder_id,b.automatic,b.received_at,l.seller_id
               FROM auction_bids b JOIN auction_lots l ON l.id=b.auction_id
               WHERE b.received_at<=now()
                 AND ((l.seller_id=$1 AND b.received_at>=now()-interval '30 days') OR l.watch_id=$2)
               ORDER BY b.received_at DESC,b.auction_id,b.sequence LIMIT $3""",
            seller_id, watch_id, MAX_BIDS + 1)
    if len(rows) > MAX_BIDS:
        raise PublicError('fraud_facts_too_large', 'Too many bids to compare in one check.', status=422)
    return {'bids': [{'bid_id': f"{row['auction_id']}:{row['sequence']}", 'auction_id': str(row['auction_id']),
                      'bidder_id': str(row['bidder_id']), 'seller_id': str(row['seller_id']),
                      'accepted_at': row['received_at'].isoformat(), 'automatic': row['automatic']}
                     for row in rows]}
