"""A refund the assigned team member carries out, in demo money, through the Orders journal.

A refund is due after the shop has received a returned watch, or after an accepted
cancellation of a watch that has not left the seller. The journal's own refund movement
is the refund record.
"""

from datetime import timedelta
from uuid import NAMESPACE_URL, uuid4, uuid5

from bt_contracts.orders.journal.v3 import CurrentAuthority, Movement, MovementCallback, SavedSimulatedRecipient
from bt_contracts.orders.payments.signatures import sign
from service_app.orders_kernel import audit, decoded, lock_order
from service_app.retained_money import retained_money

from .movements import deny, reserve, settle

LISTED = 100

# $1 is the person carrying refunds out, $2 one of their orders or all of them, and $3 the
# businesses they belong to. The assigned person is never the buyer, the seller or a member of
# the selling business. A watch recorded as taken in has left the seller. A release or a refund
# in flight, or money or price records under review, leave nothing due.
DUE = """SELECT o.id AS order_id,w.listing_id,o.revision,q.quote_revision,q.snapshot,
a.id AS attempt_id,a.route,
CASE WHEN t.state='received' THEN 'returned' ELSE 'cancelled' END AS reason,
CASE WHEN t.state='received' THEN t.updated_at ELSE x.held_at END AS since,
(q.snapshot->>'price_minor')::bigint-paid.refunded AS amount_minor
FROM l13_payment_recovery_assignments s
JOIN l08_orders o ON o.id=s.order_id
JOIN l08_watches w ON w.id=o.watch_id
JOIN l13_order_quotes q ON q.order_id=o.id
JOIN l13_journal_groups g ON g.order_id=o.id
JOIN l13_payment_attempts a ON a.id=g.attempt_id AND a.state='confirmed'
LEFT JOIN l19_returns t ON t.order_id=o.id
LEFT JOIN l13_cancellations x ON x.order_id=o.id
LEFT JOIN l24_custody c ON c.order_id=o.id
CROSS JOIN LATERAL (SELECT COALESCE(SUM(m.amount_minor),0)::bigint AS refunded FROM l13_money_operations m
    WHERE m.order_id=o.id AND m.kind='refund' AND m.state='confirmed') paid
WHERE s.operator_id=$1 AND ($2::uuid IS NULL OR o.id=$2)
AND o.buyer_id<>$1 AND o.seller_id<>$1
AND (o.organization_id IS NULL OR o.organization_id<>ALL($3::uuid[]))
AND o.currency='USD' AND o.state='paid_held' AND o.order_kind='sale'
AND (t.state='received'
    OR (x.state='accepted' AND (c.state IS NULL OR c.state='awaiting_handover')
        AND NOT EXISTS(SELECT 1 FROM l08_audit u WHERE u.resource_id=o.id AND u.action='pre-release-intake')))
AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations r WHERE r.order_id=o.id)
AND NOT EXISTS(SELECT 1 FROM l13_quote_commitments k WHERE k.order_id=o.id AND k.state='reconciliation')
AND NOT EXISTS(SELECT 1 FROM l13_money_operations m WHERE m.order_id=o.id AND m.state<>'declined'
    AND (m.kind='release' OR (m.kind='refund' AND m.state='pending')))
AND (q.snapshot->>'price_minor')::bigint>paid.refunded
ORDER BY since,o.id LIMIT $4"""


async def refunds_due(tx, operator_id, businesses):
    rows = await tx.fetch(DUE, operator_id, None, businesses, LISTED)
    return [{
        "order_id": str(row["order_id"]),
        "listing_id": str(row["listing_id"]) if row["listing_id"] else None,
        "order_revision": row["revision"], "reason": row["reason"],
        "amount_minor": row["amount_minor"], "since": row["since"],
    } for row in rows]


async def assigned_to(tx, order_id, operator_id, businesses):
    return bool(await tx.fetchval(
        """SELECT 1 FROM l13_payment_recovery_assignments s JOIN l08_orders o ON o.id=s.order_id
        WHERE s.order_id=$1 AND s.operator_id=$2 AND o.buyer_id<>$2 AND o.seller_id<>$2
        AND (o.organization_id IS NULL OR o.organization_id<>ALL($3::uuid[]))""",
        order_id, operator_id, businesses))


async def carry_out(tx, operator_id, businesses, order_id, expected_revision, request_id):
    """One transaction: reserve the refund under the order lock and record its demo result."""
    order = await lock_order(tx, order_id, expected_revision, require_paid=True)
    # The assignment cannot move while this refund is being recorded.
    await tx.fetchval(
        "SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1 FOR SHARE", order_id)
    due = await tx.fetchrow(DUE, operator_id, order_id, businesses, 1)
    if due is None:
        deny("refund_not_due")
    money = retained_money(decoded(due["snapshot"]), "sale")
    destination = uuid5(NAMESPACE_URL, "bt-refund-destination:" + str(due["attempt_id"]))
    movement = Movement(
        operation_id=uuid4(), order_id=order_id, watch_id=order["watch_id"], actor_id=operator_id,
        organization_id=order["organization_id"], expected_revision=expected_revision,
        quote_id=order["quote_id"], quote_revision=due["quote_revision"],
        source_id=order_id, source_revision=expected_revision,
        kind="refund", amount_minor=due["amount_minor"], recipient_id=order["buyer_id"],
        # A refund goes back to the buyer by the route that paid.
        destination=SavedSimulatedRecipient(
            id=destination, owner_id=order["buyer_id"], organization_id=None, revision=1,
            route=due["route"], reference="SIM-RECIPIENT-" + str(destination)),
        original_payment_attempt_id=due["attempt_id"],
    )

    async def current(connection, request, producer):
        still = await connection.fetchrow(DUE, operator_id, order_id, businesses, 1)
        now = await connection.fetchval("SELECT clock_timestamp()")
        return CurrentAuthority(
            request=movement, money=money, valid_until=now + timedelta(seconds=60),
            permitted=still is not None and request == movement, responsible_actor_id=operator_id,
            permitted_refund_minor=money["price_minor"], hold=False)

    # Sale money moves in the journal's sale producer role.
    await reserve(tx, movement, current, request_id, producer="trust")
    raw = MovementCallback(
        event_id=uuid4(), request=movement, outcome="confirmed", sequence=1).model_dump_json().encode()
    await settle(tx, raw, sign(raw), request_id)
    revision = expected_revision + 1
    await tx.execute("UPDATE l08_orders SET revision=$2 WHERE id=$1", order_id, revision)
    await audit(tx, order_id, f"user:{operator_id}", "refund-carried-out",
                "Demo refund recorded for the buyer", revision)
    return {"status": "succeeded", "state": "confirmed", "revision": revision}
