"""The one dispute hold per order. Callers pass their own transaction and take lock_order first.

Other Orders modules call these functions; they never read or write the tables themselves.
A missing table is never "no hold": payout must stay blocked until the hold record exists.
"""

OPEN = ('held', 'refund_reserved')


async def holds_ready(tx):
    return await tx.fetchval("SELECT to_regclass('l13_dispute_holds') IS NOT NULL")


async def dispute_hold(tx, order_id):
    """The order's hold row, or None when no dispute ever held it."""
    return await tx.fetchrow('SELECT * FROM l13_dispute_holds WHERE order_id=$1', order_id)


async def dispute_hold_open(tx, order_id):
    """True while a dispute holds the payout: held or refund reserved, or the record is missing."""
    if not await holds_ready(tx):
        return True
    return bool(await tx.fetchval(
        'SELECT 1 FROM l13_dispute_holds WHERE order_id=$1 AND state = ANY($2::text[])', order_id, list(OPEN)))


async def dispute_decision(tx, order_id):
    """The reviewer's refund decision for the money reader, or None.

    The money step that pays it carries request.dispute.financial_operation_id; when that refund
    confirms, the next delivery from Trust marks the hold refunded.

    Fields: order_id, permitted_watch_price_minor, reviewer_id, revision, financial_operation_id.
    Only a decided refund carries an amount; the buyer fee and business fee are never in it.
    """
    if not await holds_ready(tx):
        return None
    row = await tx.fetchrow(
        "SELECT h.order_id,h.permitted_minor,h.reviewer_id,h.revision,a.financial_operation_id"
        " FROM l13_dispute_holds h JOIN l13_dispute_applications a"
        " ON a.order_id=h.order_id AND a.action='refund' AND a.state IN ('pending','confirmed')"
        " WHERE h.order_id=$1 AND h.state IN ('refund_reserved','refunded')", order_id)
    if row is None:
        return None
    return {'order_id': row['order_id'], 'permitted_watch_price_minor': row['permitted_minor'],
            'reviewer_id': row['reviewer_id'], 'revision': row['revision'],
            'financial_operation_id': row['financial_operation_id']}
