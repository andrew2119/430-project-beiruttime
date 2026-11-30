"""Receipts, refunds and released purchases, read from recorded facts only."""

from service_app.orders_kernel import decoded, lock_order
from bt_contracts_core.errors import PublicError

LIMIT = 100
RELEASE_POLICY_REVISION = 1


async def receipts(tx, person_id, organization_id):
    """Orders that have a receipt now, by the rule the order record itself applies.

    The filter runs before the limit, so newer unpaid orders cannot push a receipt off the list.
    """
    rows = await tx.fetch(
        """SELECT o.id,o.total_minor,o.buyer_id,w.listing_id,g.posted_at
        FROM l08_orders o
        JOIN l13_journal_groups g ON g.order_id=o.id
        JOIN l13_order_quotes q ON q.order_id=o.id
        JOIN l08_watches w ON w.id=o.watch_id
        WHERE o.currency='USD'
        AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations r WHERE r.order_id=o.id)
        AND CASE WHEN $2::uuid IS NULL
            THEN o.buyer_id=$1 OR (o.seller_id=$1 AND o.organization_id IS NULL)
            ELSE o.organization_id=$2 END
        ORDER BY g.posted_at DESC,o.id LIMIT $3""",
        person_id, organization_id, LIMIT,
    )
    items = []
    for row in rows:
        buying = organization_id is None and row["buyer_id"] == person_id
        items.append({
            "order_id": str(row["id"]),
            "listing_id": str(row["listing_id"]) if row["listing_id"] else None,
            "buying": buying,
            # What the buyer paid in total is the buyer's own line.
            "total_minor": row["total_minor"] if buying else None,
            "paid_at": row["posted_at"],
        })
    return items


async def refunds(tx, buyer_id):
    """Declined refunds moved no money and are not listed. A disputed result shows no amount."""
    rows = await tx.fetch(
        """SELECT m.id,m.order_id,m.amount_minor,m.state,w.listing_id,
        COALESCE(p.posted_at,m.created_at) AS recorded_at,
        EXISTS(SELECT 1 FROM l13_money_reconciliations r WHERE r.order_id=m.order_id) AS review
        FROM l13_money_operations m
        JOIN l08_orders o ON o.id=m.order_id
        JOIN l08_watches w ON w.id=o.watch_id
        LEFT JOIN l13_journal_postings p ON p.movement_id=m.id
        WHERE o.buyer_id=$1 AND o.currency='USD' AND m.kind='refund' AND m.state<>'declined'
        ORDER BY recorded_at DESC,m.id LIMIT $2""",
        buyer_id, LIMIT,
    )
    return [{
        "refund_id": str(row["id"]), "order_id": str(row["order_id"]),
        "listing_id": str(row["listing_id"]) if row["listing_id"] else None,
        "state": "review" if row["review"] else row["state"],
        "amount_minor": None if row["review"] else row["amount_minor"],
        "recorded_at": row["recorded_at"],
    } for row in rows]


async def released_purchase(tx, order_id):
    """Released means the seller's payment for this purchase is confirmed and posted. Nothing else counts."""
    order = await lock_order(tx, order_id)
    if order["order_kind"] != "sale":
        raise PublicError("purchase_unknown", "This order is not a watch purchase.", status=404)
    row = await tx.fetchrow(
        """SELECT w.listing_id,q.quote_revision,m.state,m.request,p.posted_at,
        EXISTS(SELECT 1 FROM l13_money_reconciliations r WHERE r.order_id=o.id) AS review
        FROM l08_orders o
        JOIN l08_watches w ON w.id=o.watch_id
        LEFT JOIN l13_order_quotes q ON q.order_id=o.id
        LEFT JOIN l13_money_operations m ON m.order_id=o.id AND m.kind='release' AND m.state<>'declined'
        LEFT JOIN l13_journal_postings p ON p.movement_id=m.id
        WHERE o.id=$1""",
        order_id,
    )
    # A release of charges alone, after a full refund, pays the seller nothing.
    pays = bool(row["state"]) and decoded(row["request"])["release_amounts"]["transfer_minor"] > 0
    if row["review"]:
        state = "review"
    elif pays and row["state"] == "confirmed" and row["posted_at"]:
        state = "released"
    else:
        state = "pending" if pays else "not_released"
    return {
        "purchase_id": str(order_id), "watch_id": str(order["watch_id"]),
        "listing_id": str(row["listing_id"]) if row["listing_id"] else None,
        "organization_id": str(order["organization_id"]) if order["organization_id"] else None,
        "buyer_id": str(order["buyer_id"]), "seller_id": str(order["seller_id"]),
        "state": state, "released_at": row["posted_at"] if state == "released" else None,
        "source_revision": order["revision"] + order["financial_revision"],
        "quote_revision": row["quote_revision"], "policy_revision": RELEASE_POLICY_REVISION,
        "simulated": True,
    }


async def reviewable_purchases(tx, buyer_id):
    """This buyer's purchases that are released, by the same rules as released_purchase."""
    rows = await tx.fetch(
        """SELECT o.id,o.watch_id,o.organization_id,o.seller_id,o.revision+o.financial_revision AS source_revision,
        w.listing_id,q.quote_revision,p.posted_at
        FROM l08_orders o
        JOIN l08_watches w ON w.id=o.watch_id
        JOIN l13_money_operations m ON m.order_id=o.id AND m.kind='release' AND m.state='confirmed'
        JOIN l13_journal_postings p ON p.movement_id=m.id
        LEFT JOIN l13_order_quotes q ON q.order_id=o.id
        WHERE o.buyer_id=$1 AND o.order_kind='sale'
        AND (m.request->'release_amounts'->>'transfer_minor')::bigint>0
        AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations r WHERE r.order_id=o.id)
        ORDER BY p.posted_at DESC,o.id LIMIT $2""",
        buyer_id, LIMIT,
    )
    return [{
        "purchase_id": str(row["id"]), "watch_id": str(row["watch_id"]),
        "listing_id": str(row["listing_id"]) if row["listing_id"] else None,
        "organization_id": str(row["organization_id"]) if row["organization_id"] else None,
        "seller_id": str(row["seller_id"]), "released_at": row["posted_at"],
        "source_revision": row["source_revision"], "quote_revision": row["quote_revision"],
        "policy_revision": RELEASE_POLICY_REVISION,
    } for row in rows]
