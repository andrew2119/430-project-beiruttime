"""What one side of an order may read: recorded milestones, whose turn it is, and recorded amounts.

Nothing here estimates. An amount exists only once its movement is confirmed.
"""

from service_app.orders_kernel import decoded

from .movements import financial_readiness
from .refund_action import DUE

MILESTONES = {
    "reserve": "reserved",
    "allocate": "reserved",
    "payment-notified": "payment_opened",
    "expiry-release": "reservation_ended",
}
MOVEMENTS = {"refund": "refunded", "release": "seller_paid"}
HANDOVERS = {
    "to_expert": "handed_to_expert",
    "expert_receipt": "expert_received",
    "to_buyer": "handed_to_buyer",
    "buyer_receipt": "buyer_received",
    "problem": "handover_problem",
}
DELIVERY = {
    "awaiting_handover": (None, "delivery_open"),
    "handed_to_expert": (None, "delivery_open"),
    "with_expert": (None, "delivery_open"),
    "handed_to_buyer": ("buyer", "confirm_receipt"),
    # An open cancellation refuses the receipt; a problem can still be reported.
    "receipt_paused": (None, "receipt_paused"),
    "received": (None, "delivery_done"),
    "held": (None, "delivery_held"),
    "returned": (None, "return_done"),
}
# A declined or received return leaves the next step to the custody record.
RETURNS = {
    # Only the Beirut Time operator assigned to the order decides a return.
    "requested": ("beirut_time", "return_waiting"),
    "permitted": (None, "return_open"),
    "unresolved": (None, "return_disputed"),
}


def turn(order, movement, declined, open_to_pay, elapsed, priced=True, custody=None, returning=None,
         refund_due=False):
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
        # The payment page refuses a late, unreconciled or unpriced order, so none is asked to pay.
        if open_to_pay:
            return "buyer", "pay"
        if elapsed:
            return "beirut_time", "check_expiry"
        return ("beirut_time", "check_payment") if priced else (None, "not_recorded")
    if state == "payment_unknown":
        return "beirut_time", "check_payment"
    if state == "expired_fenced":
        return "beirut_time", "check_expiry"
    if state == "expired_released":
        return None, "ended"
    if state == "paid_held":
        # A refund that is owed and not started is the next step, ahead of any delivery step.
        if refund_due:
            return "beirut_time", "refund_due"
        if returning in RETURNS:
            return RETURNS[returning]
        if custody in DELIVERY:
            return DELIVERY[custody]
    # Work after payment is not read here, and without a delivery record no step is claimed.
    return None, "not_recorded"


async def delivery_record(tx, order_id):
    """Recorded handover and return steps: the kind and the time only, the same for both sides."""
    handovers = await tx.fetch(
        "SELECT kind,occurred_at FROM l24_handovers WHERE order_id=$1 ORDER BY revision", order_id)
    custody = await tx.fetchval("SELECT state FROM l24_custody WHERE order_id=$1", order_id)
    if custody == "handed_to_buyer" and await tx.fetchval(
            "SELECT 1 FROM l13_cancellations WHERE order_id=$1 AND state<>'declined'", order_id):
        custody = "receipt_paused"
    returned = await tx.fetchrow(
        "SELECT state,requested_at,decided_at FROM l19_returns WHERE order_id=$1", order_id)
    receipts = await tx.fetch(
        "SELECT problem,occurred_at FROM l19_return_receipts WHERE order_id=$1 ORDER BY revision", order_id)
    steps = [{"kind": HANDOVERS[row["kind"]], "at": row["occurred_at"]} for row in handovers]
    if returned:
        steps.append({"kind": "return_requested", "at": returned["requested_at"]})
        if returned["decided_at"]:
            decision = "return_declined" if returned["state"] == "declined" else "return_allowed"
            steps.append({"kind": decision, "at": returned["decided_at"]})
    steps += [{"kind": "return_problem" if row["problem"] else "return_received", "at": row["occurred_at"]}
              for row in receipts]
    return steps, custody, returned["state"] if returned else None


async def refund_owed(tx, order_id):
    """The refund page's own rule, asked for the assigned person. Only yes or no leaves here."""
    operator = await tx.fetchval(
        "SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1", order_id)
    return operator is not None and await tx.fetchrow(DUE, operator, order_id, [], 1) is not None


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
    unsettled = await tx.fetchval(
        "SELECT 1 FROM l13_payment_attempts WHERE order_id=$1 AND state IN ('pending','confirmed','held') LIMIT 1",
        order_id)

    # A disputed money result must not be shown as final.
    review = readiness["movement_status"] == "reconciliation"
    milestones = [{"kind": MILESTONES[row["action"]], "at": row["occurred_at"]} for row in facts]
    if paid_at and not review:
        milestones.append({"kind": "paid", "at": paid_at})
    if not review:
        milestones += [{"kind": MOVEMENTS[row["kind"]], "at": row["posted_at"]}
                       for row in movements if row["kind"] in MOVEMENTS]
    delivered, custody, returning = await delivery_record(tx, order_id)
    milestones += delivered
    milestones.sort(key=lambda item: item["at"])
    now = await tx.fetchval("SELECT clock_timestamp()")
    commitment = await tx.fetchval("SELECT state FROM l13_quote_commitments WHERE order_id=$1", order_id)
    elapsed = order["deadline"] is not None and now >= order["deadline"]
    priced = retained is not None and order["currency"] == "USD"
    open_to_pay = (priced and order["deadline"] is not None and not elapsed
                   and commitment != "reconciliation" and not unsettled)
    actor, step = turn(order, readiness["movement_status"], latest == "declined", open_to_pay, elapsed, priced,
                       custody, returning, await refund_owed(tx, order_id))

    receipt = None
    if paid_at and retained and not review:
        quote = decoded(retained["snapshot"])
        refunded = sum(row["amount_minor"] for row in movements if row["kind"] == "refund")
        receipt = {"paid_at": paid_at, "price_minor": quote["price_minor"]}
        if buyer:
            receipt |= {
                "refunded_minor": refunded,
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
        "waiting_on": actor, "next_step": step,
        "milestones": milestones, "money_status": readiness["movement_status"], "receipt": receipt,
    }
