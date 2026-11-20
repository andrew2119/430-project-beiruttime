"""Durable notification intents. Only the buyer-inbox receipt starts the clock."""

from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue
from service_app.payment_notices import payment_notice as payment_notice


class InboxDestination:
    def __init__(self, dependency):
        self.dependency = dependency
        # The relay sizes its lease from every adapted client's real deadline.
        self.timeout = dependency.timeout

    async def request(self, method, path, **options):
        if method != "POST" or path != "/internal/v1/events":
            raise ValueError("Only the fixed outbox receiver path may be adapted")
        event = options.get("json", {})
        if event.get("type") == "orders.payment-action-required.v3":
            data = event["data"]
            if data["sample"] is False:
                payment = {**event, "data": {
                    "order_id": data["order_id"],
                    "buyer_id": data["buyer_id"],
                    "revision": data["revision"],
                    "sample": data["sample"],
                }}
                return await self.dependency.request(
                    method, "/internal/v1/inbox/events", **(options | {"json": payment}),
                )
            payment = {**event, "data": {
                "order_id": data["order_id"],
                "buyer_id": data["buyer_id"],
                "order_revision": data["revision"],
            }}
            return await self.dependency.request(
                method, "/internal/v3/payment-events", **(options | {"json": payment}),
            )
        return await self.dependency.request(method, "/internal/v1/inbox/events", **options)


async def reservation_notice(tx, request, order):
    event = EventEnvelope(
        type="orders.reservation-created.v1",
        source="orders",
        subject=str(order["id"]),
        request_id=request.state.request_id,
        time=order["created_at"],
        data={
            "occurrence_id": "reservation:" + str(order["id"]),
            "recipient_id": str(order["buyer_id"]),
            "kind": "reservation_ready",
            "resource_id": str(order["id"]),
            "resource_revision": order["revision"],
            "resource_owner_id": str(order["buyer_id"]),
            "event_time": order["created_at"].isoformat(),
            "required": True,
            "sample": order["is_demo"],
        },
    )
    await enqueue(tx, event, ["communications"])
