"""One durable required payment notice intent and recovery assignment per accepted order."""

import logging
import os
from uuid import UUID, uuid4
from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue

logger = logging.getLogger("beirut_time")


def payments_operator():
    try:
        return UUID(os.environ.get("BT_PAYMENT_RECOVERY_OPERATOR_ID", ""))
    except ValueError:
        return None


async def assign_payment_recovery(tx, order):
    """Assign the configured payments operator, never the buyer, before any payment can start."""
    operator = payments_operator()
    if operator is None or operator == order["buyer_id"]:
        logger.error("payment_recovery.operator_unavailable", extra={"fields": {
            "setting": "BT_PAYMENT_RECOVERY_OPERATOR_ID", "order_id": str(order["id"])}})
        return
    await tx.execute(
        """INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)
        ON CONFLICT(order_id) DO NOTHING""",
        order["id"], operator,
    )


async def payment_notice(tx, request, order):
    await assign_payment_recovery(tx, order)
    await ensure_payment_notice(tx, order, request.state.request_id)


async def ensure_payment_notice(tx, order, request_id):
    event_id = await tx.fetchval(
        """INSERT INTO l13_payment_notices(order_id,event_id,buyer_id) VALUES($1,$2,$3)
        ON CONFLICT(order_id) DO NOTHING RETURNING event_id""",
        order["id"], uuid4(), order["buyer_id"],
    )
    if event_id is None:
        return
    await enqueue(tx, EventEnvelope(
        id=event_id, type="orders.payment-action-required.v3", source="orders",
        subject=str(order["id"]), request_id=request_id,
        data={"order_id": str(order["id"]), "buyer_id": str(order["buyer_id"]),
              "recipient_id": str(order["buyer_id"]), "revision": order["revision"],
              "required": True, "sample": order["is_demo"], "simulated": True},
    ), ["communications"])
