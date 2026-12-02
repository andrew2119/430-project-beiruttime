"""Events whose contract gives Catalog no action: it acknowledges them and changes nothing.

The inbox receipt, idempotent on the event id, is written by the shared ingress before a handler runs,
so an acknowledgement here is the receipt alone. A type that gives Catalog a duty (such as a consent
withdrawal request) must never be added to these lists.
"""
from bt_runtime.event_http import build_event_router


async def acknowledge(tx, event):
    return None


# Orders' reference events name only resource and revision ids (contracts-orders/allocation/README.md:30);
# its expiry says no relist and no follow-up (workers.py, next_action none); the consent record names no consumer.
RECEIPT_ONLY = {
    "eligibility.consent-recorded.v1": ("eligibility", acknowledge),
    "orders.watch-registered.v1": ("orders", acknowledge),
    "orders.reserved.v1": ("orders", acknowledge),
    "orders.fenced.v1": ("orders", acknowledge),
    "orders.state-changed.v1": ("orders", acknowledge),
    "orders.intake-recorded.v1": ("orders", acknowledge),
    "orders.commitment-expired.v3": ("orders", acknowledge),
}

# Auction's two public snapshots reach Catalog on their own scoped route (contracts-auction/core/EVENTS.md:57,75).
auction_router = build_event_router(
    "catalog.auction-snapshots.v1",
    {"auction.opened.v1": ("auction", acknowledge), "auction.rules-updated.v1": ("auction", acknowledge)},
    path="/internal/v1/auction/events",
)
