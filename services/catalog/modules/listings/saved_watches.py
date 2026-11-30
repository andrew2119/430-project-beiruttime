"""Catalog facts and retained price occurrences for saved-watch observation."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import AwareDatetime, BaseModel, Field, StrictBool, StrictInt, ValidationError

from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract, EventEnvelope
from service_app.catalog_dependencies import upstream

from .communications_auth import communications
from .saved_searches import current, discovery, discovery_reads
from .repository import unpack


router = APIRouter(prefix="/internal/v1/saved-watches", dependencies=[Depends(communications)])


def unavailable():
    return PublicError("watch_source_unavailable", "Current watch activity is unavailable.", status=503)


class AuctionActivitySnapshot(BaseModel):
    id: UUID
    listing_id: UUID
    revision: StrictInt = Field(ge=1)
    accepted_sequence: StrictInt = Field(ge=0)
    ends_at: AwareDatetime
    scheduled_ends_at: AwareDatetime
    status: Literal["scheduled", "live", "ended"]
    mode: Literal[
        "bidding", "first_bid_pending", "listing_edit_pending", "prebid_pending", "prebid_reserved",
        "cancellation_pending", "cancelled", "ended_legacy_review", "closed_no_sale", "closed_winner",
    ]


class WatchAvailability(Contract):
    watch_id: UUID
    listing_id: UUID
    sale_mode: Literal["fixed", "auction", "seller_base"]
    status: Literal["available", "reserved", "fenced", "editing"]
    revision: StrictInt = Field(ge=1)
    is_demo: StrictBool


async def watch_availability(request, source):
    payload = await upstream(request, "orders", "GET", f"/v1/listings/{source.id}/availability")
    try:
        availability = WatchAvailability.model_validate(payload)
    except ValidationError:
        raise unavailable() from None
    if (availability.listing_id != source.id or availability.watch_id != source.physical_watch_id
            or availability.sale_mode != source.registration.sale_mode or availability.is_demo != source.is_demo):
        raise unavailable()
    return availability


async def auction_snapshot(request, auction_id, listing_id):
    payload = await upstream(request, "auction", "GET", f"/v2/auctions/{auction_id}")
    try:
        snapshot = AuctionActivitySnapshot.model_validate(payload)
    except ValidationError:
        raise unavailable() from None
    if snapshot.id != auction_id or snapshot.listing_id != listing_id:
        raise unavailable()
    return snapshot


async def listing_state(pool, listing_id):
    return await pool.fetchrow(
        """SELECT revision,status,is_hidden,updated_at,published_at,is_demo,
            EXISTS (SELECT 1 FROM catalog_listing_edits
                    WHERE listing_id=$1 AND status IN ('pending', 'committed')) AS edit_pending
            FROM catalog_listings WHERE id=$1""", listing_id,
    )


@router.get("/{listing_id}")
async def watch(listing_id: UUID, request: Request):
    pool = request.app.state.pool
    row = await listing_state(pool, listing_id)
    if row is None or row["published_at"] is None:
        raise unavailable()
    source = None
    status = "unavailable"
    bid_sequence = 0
    scheduled_end = None
    cancelled = False
    edit_pending = False
    if row["status"] == "published" and not row["is_hidden"]:
        source = await current(request, listing_id)
        if source:
            if source.revision != row["revision"]:
                raise unavailable()
            availability = await watch_availability(request, source)
            edit_pending = row["edit_pending"] or availability.status == "editing"
            if not edit_pending and source.facts.sale_mode == "auction":
                reads = discovery_reads(request, discovery(request))
                timings, missing = await reads.timing_batch([source.id])
                if timings is None:
                    raise unavailable()
                timing = timings.get(source.id)
                if timing is None and source.id not in missing:
                    raise unavailable()
                if timing is not None:
                    snapshot = await auction_snapshot(request, timing.auction_id, source.id)
                    if (snapshot.revision != timing.revision or snapshot.ends_at != timing.current_ends_at
                            or snapshot.scheduled_ends_at != timing.scheduled_ends_at):
                        raise unavailable()
                    bid_sequence = snapshot.accepted_sequence
                    scheduled_end = timing.scheduled_ends_at.isoformat()
                    cancelled = snapshot.mode == "cancelled"
                    if availability.status == "fenced" and (
                        (snapshot.status == "scheduled" and snapshot.mode == "bidding")
                        or (snapshot.status == "live" and snapshot.mode in {"bidding", "first_bid_pending"})
                    ):
                        status = "available"
            elif not edit_pending and availability.status == "available":
                status = "available"
    elif row["status"] not in {"withdrawn", "withdrawal_pending"} and not row["is_hidden"]:
        raise unavailable()
    # A withdrawal can start or be denied without advancing the listing revision.
    if await listing_state(pool, listing_id) != row:
        raise unavailable()
    return {
        "watch_id": str(listing_id),
        "revision": row["revision"],
        "status": status,
        "title": f"{source.facts.brand} {source.facts.model}" if source else None,
        "price_minor": source.facts.price_minor if source else None,
        "bid_sequence": bid_sequence,
        "scheduled_end": scheduled_end,
        "cancelled": cancelled,
        "occurred_at": (row["updated_at"] if row["status"] == "withdrawn" else row["published_at"]).isoformat(),
        "sample": row["is_demo"],
        "withdrawn": row["status"] == "withdrawn",
        "withdrawal_pending": row["status"] == "withdrawal_pending",
        "edit_pending": edit_pending,
    }


class Window(Contract):
    after: StrictInt = Field(ge=0)
    through: StrictInt = Field(ge=1)
    limit: StrictInt = Field(ge=1, le=200)


@router.post("/{listing_id}/price-activity")
async def price_activity(listing_id: UUID, window: Window, request: Request):
    if window.through < window.after:
        raise unavailable()
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow(
            "SELECT revision,is_demo FROM catalog_listings WHERE id=$1", listing_id,
        )
        if row is None or row["revision"] < window.through:
            raise unavailable()
        events = await tx.fetch(
            """SELECT envelope FROM outbox WHERE destination='communications-saved-watches'
            AND envelope->>'type'='catalog.listing.price-changed.v1' AND envelope->>'subject'=$1
            AND (envelope->'data'->>'revision')::bigint > $2
            AND (envelope->'data'->>'revision')::bigint <= $3
            ORDER BY (envelope->'data'->>'revision')::bigint,event_id LIMIT $4""",
            str(listing_id), window.after, window.through, window.limit + 1,
        )
    retained = [EventEnvelope.model_validate(unpack(row_event["envelope"])) for row_event in events]
    # Stop before the first omitted revision so every reported window is complete.
    through = window.through
    if len(retained) > window.limit:
        through = retained[-1].data["revision"] - 1
        if through <= window.after:
            raise unavailable()
    items = []
    for event in retained:
        if event.data["revision"] > through:
            break
        items.append({
            "event_id": str(event.id), "watch_id": str(listing_id), "kind": "price",
            "revision": event.data["revision"], "occurred_at": event.time.isoformat(), "sample": row["is_demo"],
        })
    return {"price_through_revision": through, "items": items}
