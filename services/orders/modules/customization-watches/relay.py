"""Delivers each retained watch link to Catalog until Catalog answers, always as the same operation."""
import asyncio
import json
import logging
from uuid import UUID, uuid4

import jwt
from bt_bulkheads import Unavailable
from bt_runtime.app.db import unit_of_work
from service_app.orders_dependencies import clients, delivery_headers

logger = logging.getLogger(__name__)
BINDING = ("request_id", "request_revision", "binding_revision", "watch_id", "assessor_id", "approver_id",
           "quality_reviewer_id", "recovery_operator_id")


def decoded(value):
    return json.loads(value) if isinstance(value, str) else value


def command(row):
    """The exact retained command: a retry after a lost answer repeats it byte for byte in meaning."""
    return {"operation_id": str(row["operation_id"]), "source_revision": row["source_revision"],
            "expected_binding_revision": row["expected_binding_revision"],
            "request_revision": row["request_revision"], "buyer_id": str(row["buyer_id"]),
            "brand_id": str(row["brand_id"]), "watch_id": str(row["watch_id"])}


def binding(value, row):
    """Catalog's current binding, accepted only when it names this request and this watch."""
    if not isinstance(value, dict) or set(value) != set(BINDING):
        raise ValueError("binding shape")
    if value["request_id"] != str(row["request_id"]) or value["watch_id"] != str(row["watch_id"]):
        raise ValueError("binding subject")
    for name in ("request_revision", "binding_revision"):
        if type(value[name]) is not int or value[name] < 0:
            raise ValueError("binding revision")
    return value


async def deliver(app, row):
    """One attempt. Pending means try again later with the same operation; refused is final."""
    try:
        headers = delivery_headers("catalog")
    except (RuntimeError, ValueError, jwt.PyJWTError):
        return "pending", "catalog_signing_unavailable", None
    response = await clients(app)["catalog"].request(
        "POST", f"/internal/v2/customization-requests/{row['request_id']}/owned-watch",
        headers={**headers, "X-Request-ID": f"l15-watch-link-{row['operation_id']}"}, json=command(row))
    if isinstance(response, Unavailable) or response.status_code >= 500 or response.status_code in (401, 408, 429):
        # Catalog may have kept the link before its answer was lost; the same operation replays it.
        return "pending", "catalog_unavailable", None
    try:
        body = response.json()
    except ValueError:
        return "pending", "catalog_unavailable", None
    if response.status_code == 200:
        try:
            return "linked", None, binding(body, row)
        except (KeyError, TypeError, ValueError):
            return "pending", "catalog_unavailable", None
    code = body.get("error", {}).get("code") if isinstance(body, dict) and isinstance(body.get("error"), dict) else None
    return "refused", code if isinstance(code, str) and 0 < len(code) <= 100 else "link_refused", None


async def settle(app, operation_id: UUID | None = None):
    """Leases due links (or the one named link) so the route and the worker never send one twice at once."""
    pool, lease = app.state.pool, uuid4()
    async with unit_of_work(pool) as tx:
        rows = await tx.fetch(
            """UPDATE l15_watch_links SET lease=$1,lease_until=clock_timestamp()+interval '30 seconds',attempts=attempts+1
            WHERE operation_id IN (SELECT operation_id FROM l15_watch_links WHERE state='pending'
              AND (lease_until IS NULL OR lease_until<=clock_timestamp())
              AND (operation_id=$2 OR ($2::uuid IS NULL AND next_attempt_at<=clock_timestamp()))
              ORDER BY next_attempt_at,operation_id LIMIT 5 FOR UPDATE SKIP LOCKED) RETURNING *""",
            lease, operation_id)
    for row in rows:
        state, reason, result = await deliver(app, row)
        async with unit_of_work(pool) as tx:
            await tx.execute(
                """UPDATE l15_watch_links SET state=$3,reason=$4,result=$5::jsonb,lease=NULL,lease_until=NULL,
                settled_at=CASE WHEN $3='pending' THEN NULL ELSE clock_timestamp() END,
                next_attempt_at=clock_timestamp()+least(attempts,60)*interval '5 seconds'
                WHERE operation_id=$1 AND lease=$2 AND state='pending'""",
                row["operation_id"], lease, state, reason, json.dumps(result) if result is not None else None)
    return len(rows)


async def run(app, stop):
    while not stop.is_set():
        try:
            await settle(app)
        except Exception:
            logger.exception("customization watch link relay failed")
        try:
            await asyncio.wait_for(stop.wait(), timeout=2)
        except asyncio.TimeoutError:
            pass
