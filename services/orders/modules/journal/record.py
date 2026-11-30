"""What one side of an order may read: recorded milestones, whose turn it is, and recorded amounts.

Nothing here estimates. An amount exists only once its movement is confirmed.
"""

from service_app.orders_kernel import decoded

from .movements import financial_readiness

MILESTONES = {
    "reserve": "reserved",
    "payment-notified": "payment_opened",
    "pre-release-intake": "watch_received",
    "expiry-release": "reservation_ended",
}
MOVEMENTS = {"refund": "refunded", "release": "seller_paid"}


def turn(order, seller_type, movement, declined, received):
    """Who acts next and on what, from recorded facts only."""
    state = order["state"]
    if movement == "reconciliation":
        return "beirut_time", "check_money"
    if movement == "refund_pending":
        return "beirut_time", "confirm_refund"
    if movement == "release_pending":
        return "beirut_time", "confirm_payout"
    if movement == "released":
        return None, "payout_recorded"
    if movement == "refunded":
        return "beirut_time", "review_after_refund"
    if state == "awaiting_notification":
        return "beirut_time", "open_payment"
    if state == "awaiting_payment" or (state == "payment_unknown" and declined):
        return "buyer", "pay"
    if state == "payment_unknown":
        return "beirut_time", "check_payment"
    if state == "expired_fenced":
        return "beirut_time", "check_expiry"
    if state == "expired_released":
        return None, "ended"
    if order["order_kind"] != "sale":
        return "seller", "do_work"
    if received:
        return "beirut_time", "check_watch"
    return "seller", "hand_to_expert" if seller_type == "private" else "deliver"


async def order_record(tx, order_id, buyer):
    """Caller has already checked access; `buyer` selects the only side whose amounts are returned."""
    readiness = await financial_readiness(tx, order_id)
    order = await tx.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
    listing = await tx.fetchval("SELECT listing_id FROM l08_watches WHERE id=$1", order["watch_id"])
    retained = await tx.fetchrow("SELECT * FROM l13_order_quotes WHERE order_id=$1", order_id)
    facts = await tx.fetch(
        "SELECT action,occurred_at FROM l08_audit WHERE resource_id=$1 AND action=ANY($2::text[]) ORDER BY id",
        order_id, list(MILESTONES),
    )
    movements = await tx.fetch(
        """SELECT m.*,p.posted_at FROM l13_money_operations m
        JOIN l13_journal_postings p ON p.movement_id=m.id
        WHERE m.order_id=$1 AND m.state='confirmed' ORDER BY p.posted_at,m.id""",
        order_id,
    )
    paid_at = await tx.fetchval("SELECT posted_at FROM l13_journal_groups WHERE order_id=$1", order_id)
    latest = await tx.fetchval(
        "SELECT state FROM l13_payment_attempts WHERE order_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1", order_id)

    # A disputed money result must not be shown as final.
    review = readiness["movement_status"] == "reconciliation"
    milestones = [{"kind": MILESTONES[row["action"]], "at": row["occurred_at"]} for row in facts]
    if paid_at and not review:
        milestones.append({"kind": "paid", "at": paid_at})
    if not review:
        milestones += [{"kind": MOVEMENTS[row["kind"]], "at": row["posted_at"]}
                       for row in movements if row["kind"] in MOVEMENTS]
    milestones.sort(key=lambda item: item["at"])
    actor, step = turn(
        order, retained["seller_type"] if retained else None, readiness["movement_status"],
        latest == "declined", any(row["action"] == "pre-release-intake" for row in facts),
    )

    receipt = None
    if paid_at and retained and not review:
        quote = decoded(retained["snapshot"])
        refunded = sum(row["amount_minor"] for row in movements if row["kind"] == "refund")
        receipt = {"paid_at": paid_at, "price_minor": quote["price_minor"], "refunded_minor": refunded}
        if buyer:
            receipt |= {
                "buyer_fee_minor": quote["buyer_fee_minor"], "shipping_minor": quote["shipping_minor"],
                "tax_minor": quote["tax_minor"], "total_minor": order["total_minor"],
                "net_minor": order["total_minor"] - refunded,
            }
        else:
            release = next((row for row in movements if row["kind"] == "release"), None)
            collected = [row for row in movements if row["kind"] in {"failed_authentication", "job_fee"}]
            amounts = decoded(release["request"])["release_amounts"] if release else None
            charged = release is not None or bool(collected)
            receipt |= {
                "commission_minor": (amounts["business_fee_minor"] if amounts else 0)
                + sum(row["fee_minor"] for row in collected) if charged else None,
                "net_minor": amounts["transfer_minor"] if amounts else None,
            }
    return {
        "order_id": str(order_id), "listing_id": str(listing) if listing else None,
        "role": "buyer" if buyer else "seller", "simulated": True,
        "order_kind": order["order_kind"], "waiting_on": actor, "next_step": step,
        "milestones": milestones, "money_status": readiness["movement_status"], "receipt": receipt,
    }
