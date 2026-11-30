"""A buyer owns a watch when their own sale of it was released to the seller and nobody bought it after them."""

# The same released rules as the journal's reviewable purchases: a confirmed release that paid the
# seller and no open money reconciliation. A paid but still held purchase is not ownership yet.
RELEASED = """FROM l08_orders o
    JOIN l13_money_operations m ON m.order_id=o.id AND m.kind='release' AND m.state='confirmed'
    JOIN l13_journal_postings p ON p.movement_id=m.id
    WHERE o.buyer_id=$1 AND o.order_kind='sale'
    AND (m.request->'release_amounts'->>'transfer_minor')::bigint>0
    AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations r WHERE r.order_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM l08_orders later
      JOIN l13_money_operations lm ON lm.order_id=later.id AND lm.kind='release' AND lm.state='confirmed'
      WHERE later.watch_id=o.watch_id AND later.id<>o.id AND later.order_kind='sale'
      AND later.created_at>o.created_at)"""


async def owned_purchase(tx, buyer_id, order_id, watch_id):
    """True only when this one purchase is the buyer's current released ownership of this watch."""
    return bool(await tx.fetchval(
        f"SELECT 1 {RELEASED} AND o.id=$2 AND o.watch_id=$3 LIMIT 1", buyer_id, order_id, watch_id))


async def owned_watches(tx, buyer_id, limit=50):
    rows = await tx.fetch(
        f"""SELECT DISTINCT ON (o.watch_id) o.id,o.watch_id,w.listing_id,p.posted_at
        {RELEASED.replace('FROM l08_orders o', 'FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id', 1)}
        ORDER BY o.watch_id,p.posted_at DESC LIMIT $2""", buyer_id, limit)
    rows = sorted(rows, key=lambda row: row["posted_at"], reverse=True)
    return [{"order_id": str(row["id"]), "watch_id": str(row["watch_id"]),
             "listing_id": str(row["listing_id"]) if row["listing_id"] else None,
             "released_at": row["posted_at"]} for row in rows]
