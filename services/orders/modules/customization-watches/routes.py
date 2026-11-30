"""A buyer links a watch they own to their customization request; Catalog keeps the link."""
import asyncio
import hashlib
import json
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from bt_bulkheads import Unavailable
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.app.db import unit_of_work
from service_app.orders_dependencies import clients, delivery_headers, principal
from service_app.orders_kernel import lock_watch
from .ownership import owned_purchase, owned_watches
from .relay import decoded, settle

router = APIRouter(tags=["customization-watches"])


class WatchLink(BaseModel):
    model_config = ConfigDict(extra="forbid")
    order_id: UUID
    request_revision: StrictInt = Field(ge=1, le=2147483647)
    expected_binding_revision: StrictInt = Field(ge=0, le=2147483647)


def buyer(actor):
    if actor.actor.organization_id is not None:
        raise AccessDenied("A watch is linked by the person who bought it")
    return actor.actor.subject_id


def operation_key(value):
    if not value or len(value) > 100 or any(ord(c) < 33 or ord(c) > 126 for c in value):
        raise PublicError("idempotency_required", "Provide one stable Idempotency-Key.", status=422)
    return value


async def catalog_read(request, path):
    """Catalog's current request facts, read with this service's own identity."""
    try:
        headers = delivery_headers("catalog")
    except RuntimeError:
        raise PublicError("catalog_unavailable", "Your request cannot be read right now. Try again.", status=503) from None
    response = await clients(request.app)["catalog"].request(
        "GET", path, headers={**headers, "X-Request-ID": request.state.request_id})
    if isinstance(response, Unavailable) or response.status_code >= 500 or response.status_code in (401, 403):
        raise PublicError("catalog_unavailable", "Your request cannot be read right now. Try again.", status=503)
    if response.status_code == 404:
        raise PublicError("request_unknown", "This request was not found.", status=404)
    if response.status_code != 200:
        raise PublicError("catalog_unavailable", "Your request cannot be read right now. Try again.", status=503)
    try:
        body = response.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise PublicError("catalog_unavailable", "Your request cannot be read right now. Try again.", status=503)
    return body


async def request_facts(request, request_id, subject):
    current, binding = await asyncio.gather(
        catalog_read(request, f"/internal/v2/customization-requests/{request_id}"),
        catalog_read(request, f"/internal/v2/customization-requests/{request_id}/bindings"))
    try:
        if (current["id"] != str(request_id) or binding["request_id"] != str(request_id)
                or type(current["revision"]) is not int or type(binding["binding_revision"]) is not int):
            raise ValueError()
        owner = UUID(str(current["buyer_id"]))
        brand = UUID(str(current["brand_id"]))
    except (KeyError, TypeError, ValueError):
        raise PublicError("catalog_unavailable", "Your request cannot be read right now. Try again.", status=503) from None
    if owner != subject:
        raise AccessDenied("Only the buyer who sent the request links a watch to it")
    return current, binding, brand


def link_view(row):
    if row is None:
        return None
    return {"operation_id": str(row["operation_id"]), "request_id": str(row["request_id"]),
            "order_id": str(row["order_id"]), "watch_id": str(row["watch_id"]), "state": row["state"],
            "reason": row["reason"], "binding": decoded(row["result"]) if row["result"] is not None else None,
            "created_at": row["created_at"].isoformat()}


REFUSALS = {
    "stale_revision": "This request changed. Reload it and choose the watch again.",
    "decision_pending": "The brand is deciding on this request, so the watch cannot change now.",
}


def answer(row):
    view = link_view(row)
    if row["state"] == "refused":
        raise PublicError(row["reason"] if row["reason"] in REFUSALS else "link_refused",
                          REFUSALS.get(row["reason"], "This watch could not be linked to the request."),
                          status=409, details={"operation_id": view["operation_id"]})
    return JSONResponse(view, status_code=200 if row["state"] == "linked" else 202)


@router.get("/v1/customization-watches/{request_id}")
async def link_choices(request_id: UUID, request: Request, actor=Depends(principal)):
    """What the buyer sees: the request's current link and the watches they own that could be linked."""
    subject = buyer(actor)
    current, binding, _ = await request_facts(request, request_id, subject)
    owned = current.get("watch_context") == "owned_watch"
    async with unit_of_work(request.app.state.pool) as tx:
        watches = await owned_watches(tx, subject) if owned else []
        latest = await tx.fetchrow(
            "SELECT * FROM l15_watch_links WHERE request_id=$1 AND buyer_id=$2 ORDER BY source_revision DESC LIMIT 1",
            request_id, subject)
    return {"request_id": str(request_id), "watch_context": current.get("watch_context"),
            "request_revision": current["revision"], "binding_revision": binding["binding_revision"],
            "watch_id": binding.get("watch_id"), "link": link_view(latest),
            "watches": [{**item, "released_at": item["released_at"].isoformat()} for item in watches]}


@router.post("/v1/customization-watches/{request_id}")
async def link_watch(request_id: UUID, body: WatchLink, request: Request,
                     idempotency_key: str | None = Header(None, alias="Idempotency-Key"), actor=Depends(principal)):
    subject = buyer(actor)
    key = operation_key(idempotency_key)
    digest = hashlib.sha256(json.dumps({"request_id": str(request_id), **body.model_dump(mode="json")},
                                       sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    pool = request.app.state.pool

    async def prior(tx):
        row = await tx.fetchrow("SELECT * FROM l15_watch_links WHERE buyer_id=$1 AND idempotency_key=$2", subject, key)
        if row is not None and row["digest"] != digest:
            raise PublicError("idempotency_conflict", "This operation key has different content.", status=409)
        return row

    async with pool.acquire() as tx:
        retained = await prior(tx)
    if retained is None:
        current, binding, brand = await request_facts(request, request_id, subject)
        if current.get("watch_context") != "owned_watch":
            raise PublicError("watch_not_needed",
                              "This request is for a new watch from the brand, so there is no watch of yours to link.",
                              status=409)
        if current["revision"] != body.request_revision or binding["binding_revision"] != body.expected_binding_revision:
            raise PublicError("stale_revision", REFUSALS["stale_revision"], status=409)
        async with unit_of_work(pool, lock_key=f"l15-watch-link:{subject}:{key}") as tx:
            retained = await prior(tx)
            if retained is None:
                await tx.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", f"l15-watch-request:{request_id}")
                if await tx.fetchval(
                        "SELECT 1 FROM l15_watch_links WHERE request_id=$1 AND state='pending'", request_id):
                    raise PublicError("link_pending", "Your earlier watch is still being linked. Try again in a moment.",
                                      status=409)
                order = await tx.fetchrow("SELECT watch_id FROM l08_orders WHERE id=$1", body.order_id)
                if order is None:
                    raise PublicError("watch_not_owned", "Choose a watch you bought and received.", status=403)
                # The watch lock is the one every purchase of this watch takes, so ownership cannot change
                # between this check and the retained link that Catalog will receive.
                await lock_watch(tx, order["watch_id"])
                if not await owned_purchase(tx, subject, body.order_id, order["watch_id"]):
                    raise PublicError("watch_not_owned", "Choose a watch you bought and received.", status=403)
                source = await tx.fetchval(
                    "SELECT coalesce(max(source_revision),0)+1 FROM l15_watch_links WHERE request_id=$1", request_id)
                retained = await tx.fetchrow(
                    """INSERT INTO l15_watch_links(operation_id,buyer_id,idempotency_key,digest,request_id,brand_id,
                    order_id,watch_id,request_revision,expected_binding_revision,source_revision)
                    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *""",
                    uuid4(), subject, key, digest, request_id, brand, body.order_id, order["watch_id"],
                    body.request_revision, body.expected_binding_revision, source)
    if retained["state"] == "pending":
        await settle(request.app, retained["operation_id"])
        async with pool.acquire() as tx:
            retained = await tx.fetchrow("SELECT * FROM l15_watch_links WHERE operation_id=$1", retained["operation_id"])
    return answer(retained)
