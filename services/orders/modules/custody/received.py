"""The one handover record. Callers hold the order lock; a missing fact is never a pass."""


async def custody_current(tx, order_id):
    return await tx.fetchrow("SELECT * FROM l24_custody WHERE order_id=$1", order_id)


async def buyer_received(tx, order_id):
    row = await custody_current(tx, order_id)
    if row is None or row["buyer_receipt_id"] is None:
        return None
    return {
        "receipt_id": row["buyer_receipt_id"],
        "received_at": row["buyer_received_at"],
        "window_hours": row["window_hours"],
        "closes_at": row["closes_at"],
    }


async def business_assurance(tx, order_id):
    """The last recorded check, not proof of the business's status now."""
    return await tx.fetchrow(
        "SELECT * FROM l24_business_assurance WHERE order_id=$1 ORDER BY checked_at DESC,id LIMIT 1", order_id
    )


async def expert_custody(tx, subject_id):
    """One open assignment and the assigned expert's own receipt; receipt fields are null until they sign."""
    return await tx.fetchrow(
        """SELECT a.id AS subject_id,a.order_id,o.watch_id,a.expert_id,a.revision,
        a.assigned_at,h.id AS receipt_id,h.to_id AS recipient_id,h.watch_revision,h.occurred_at AS received_at,
        c.holder_id,c.state AS custody_state,c.problem IS NOT NULL AS problem_open
        FROM l24_expert_assignments a JOIN l08_orders o ON o.id=a.order_id
        LEFT JOIN l24_handovers h ON h.assignment_id=a.id AND h.kind='expert_receipt'
         AND h.order_id=a.order_id AND h.actor_id=a.expert_id AND h.to_id=a.expert_id
        LEFT JOIN l24_custody c ON c.order_id=a.order_id
        WHERE a.id=$1 AND a.ended_at IS NULL""",
        subject_id,
    )


async def expert_assignments(tx, expert_id, offset=0):
    """The expert's own open assignments, 50 at a time. Read-only, so no order lock."""
    return await tx.fetch(
        """SELECT a.id AS subject_id,a.order_id,o.watch_id,w.listing_id,a.assigned_at,
        CASE WHEN c.state='returned' THEN 'returned' WHEN c.holder_id=a.expert_id THEN 'with_expert'
         WHEN h.id IS NULL THEN 'awaiting_handover' END AS custody_state
        FROM l24_expert_assignments a JOIN l08_orders o ON o.id=a.order_id
        JOIN l08_watches w ON w.id=o.watch_id LEFT JOIN l24_custody c ON c.order_id=a.order_id
        LEFT JOIN l24_handovers h ON h.assignment_id=a.id AND h.kind='expert_receipt'
         AND h.order_id=a.order_id AND h.actor_id=a.expert_id AND h.to_id=a.expert_id
        WHERE a.expert_id=$1 AND a.ended_at IS NULL ORDER BY a.assigned_at DESC,a.id LIMIT 50 OFFSET $2""",
        expert_id, offset,
    )
