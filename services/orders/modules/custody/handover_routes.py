"""Business handover and the buyer's own receipt, recorded with the order."""

import json
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID, uuid4

from bt_bulkheads import Unavailable
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import require_scope
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictInt, field_validator
from service_app.orders_dependencies import clients, principal, require_order_read
from service_app.orders_kernel import audit, command, lock_order

from .received import custody_current

router = APIRouter()
BUSINESS_WINDOW_HOURS = 168
LISTED = 100
# Where a sale still waits for a handover record.
OPEN = ("awaiting_handover", "handed_to_buyer")
HOLDS = {
    "cancellation_hold": "A cancellation is being reviewed for this order.",
    "payment_not_held": "The payment for this order is no longer fully held.",
}


class Handover(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_revision: StrictInt = Field(ge=1)
    actual_watch: str = Field(min_length=1, max_length=300)
    accessories: list[str] = Field(max_length=20)
    condition: str = Field(min_length=1, max_length=2000)
    location: str = Field(min_length=1, max_length=200)
    occurred_at: AwareDatetime

    @field_validator("accessories")
    @classmethod
    def named(cls, values):
        if any(not value.strip() or len(value) > 200 for value in values):
            raise ValueError("Name each accessory")
        return values


class Receipt(Handover):
    matches: Literal["yes", "wrong_watch", "missing_accessories", "condition"]


def deny(code, message, status=409):
    raise PublicError(code, message, status=status)


def key(actor):
    return str(actor.actor.subject_id)


def audit_key(actor):
    return f"user:{actor.actor.subject_id}"


async def current_business(request, organization_id):
    """Identity's answer now. Anything short of a matching active business refuses."""
    answer = await clients(request.app)["identity"].request(
        "GET", f"/v1/businesses/{organization_id}", headers={"X-Request-ID": request.state.request_id}
    )
    if isinstance(answer, Unavailable) or answer.status_code >= 500:
        deny("assurance_unavailable", "The business check is unavailable. Nothing was recorded.", 503)
    try:
        value = answer.json() if answer.status_code == 200 else {}
        valid = (
            value.get("id") == str(organization_id)
            and value.get("kind") in {"dealer", "brand"}
            and value.get("state") == "active"
            and value.get("platform_onboarded") is True
            and value.get("authenticated_business") is True
            and type(value.get("revision")) is int
            and value["revision"] > 0
        )
    except (ValueError, AttributeError):
        valid = False
    if not valid:
        deny("assurance_required", "This business is not currently confirmed. Nothing was recorded.")
    return value


async def business_answer(request, organization_id):
    """Asked before the order lock. A refusal is raised only for a new command, so a repeat keeps its answer."""
    try:
        return await current_business(request, organization_id), None
    except PublicError as refusal:
        return None, refusal


async def hold(tx, order_id):
    """Why the watch cannot move right now, or None."""
    if await tx.fetchval(
            "SELECT 1 FROM l13_cancellations WHERE order_id=$1 AND state<>'declined'", order_id):
        return "cancellation_hold"
    if await tx.fetchval(
            "SELECT 1 FROM l13_money_operations WHERE order_id=$1 AND state<>'declined'"
            " AND kind IN ('refund','release')"
            " UNION ALL SELECT 1 FROM l13_money_reconciliations WHERE order_id=$1", order_id):
        return "payment_not_held"
    return None


async def checked_order(tx, order_id, body, moves=True):
    """A watch moves only on money still held and no open cancellation. A problem can always be reported."""
    order = await lock_order(tx, order_id, body.expected_revision, require_paid=True)
    if order["order_kind"] != "sale" or order["organization_id"] is None:
        deny("handover_unavailable", "This handover cannot be recorded here yet.")
    if moves and (reason := await hold(tx, order_id)):
        deny(reason, HOLDS[reason])
    if body.occurred_at > await tx.fetchval("SELECT clock_timestamp()"):
        deny("invalid_handover", "The handover time cannot be in the future.", 422)
    return order


async def save(tx, order, kind, body, actor_id, from_id, to_id, revision):
    receipt_id = uuid4()
    watch_revision = await tx.fetchval("SELECT revision FROM l08_watches WHERE id=$1", order["watch_id"])
    await tx.execute(
        """INSERT INTO l24_handovers(id,order_id,kind,actor_id,from_id,to_id,actual_watch,accessories,condition,
        location,occurred_at,revision,watch_revision)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13)""",
        receipt_id, order["id"], kind, actor_id, from_id, to_id, body.actual_watch,
        json.dumps(body.accessories), body.condition, body.location, body.occurred_at, revision, watch_revision,
    )
    await tx.execute("UPDATE l08_orders SET revision=$2 WHERE id=$1", order["id"], revision)
    return receipt_id


async def keep_assurance(tx, order, business):
    await tx.execute(
        """INSERT INTO l24_business_assurance(id,order_id,organization_id,business_kind,source_revision)
        VALUES($1,$2,$3,$4,$5)""",
        uuid4(), order["id"], order["organization_id"], business["kind"], business["revision"],
    )


async def unlocked(request, order_id):
    row = await request.app.state.pool.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
    if row is None:
        raise HTTPException(404)
    return row


@router.post("/v1/order-handovers/{order_id}/handovers")
async def handover(order_id: UUID, body: Handover, request: Request, actor=Depends(principal),
                   idempotency_key: str = Header(default="")):
    before = await unlocked(request, order_id)
    if before["organization_id"] is None:
        if actor.actor.organization_id is not None or actor.actor.subject_id not in (
                before["buyer_id"], before["seller_id"]):
            raise AccessDenied("Only the people on this order can record how it is handed over")
        deny("expert_required", "A private watch goes to the assigned expert first.")
    require_scope(actor, "business.stock.write", before["organization_id"])
    business, refusal = await business_answer(request, before["organization_id"])

    async def apply(tx):
        if refusal:
            raise refusal
        order = await checked_order(tx, order_id, body)
        require_scope(actor, "business.stock.write", order["organization_id"])
        if order["organization_id"] != before["organization_id"]:
            deny("binding_changed", "Reload the current order.")
        if await custody_current(tx, order_id):
            deny("handover_recorded", "This handover is already recorded.")
        operator = await tx.fetchval(
            "SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1", order_id
        )
        if operator is None:
            deny("operator_required", "No one is assigned to help with this order yet.", 503)
        revision = order["revision"] + 1
        await keep_assurance(tx, order, business)
        receipt_id = await save(tx, order, "to_buyer", body, actor.actor.subject_id,
                                order["seller_id"], order["buyer_id"], revision)
        # The business stays the holder until the buyer confirms.
        await tx.execute(
            """INSERT INTO l24_custody(order_id,watch_id,route,state,holder_id,operator_id)
            VALUES($1,$2,$3,'handed_to_buyer',$4,$5)""",
            order_id, order["watch_id"], business["kind"], order["seller_id"], operator,
        )
        await audit(tx, order_id, audit_key(actor), "handover-to-buyer", "Business recorded the handover", revision)
        return {"status": "succeeded", "state": "handed_to_buyer", "handover_id": str(receipt_id),
                "revision": revision}

    return await command(request.app.state.pool, key(actor), idempotency_key, "custody-handover",
                         {"order_id": order_id, **body.model_dump()}, apply,
                         request_id=request.state.request_id)


@router.post("/v1/order-handovers/{order_id}/buyer-receipts")
async def buyer_receipt(order_id: UUID, body: Receipt, request: Request, actor=Depends(principal),
                        idempotency_key: str = Header(default="")):
    before = await unlocked(request, order_id)
    if actor.actor.organization_id is not None or actor.actor.subject_id != before["buyer_id"]:
        raise AccessDenied("Only the buyer can confirm receipt")
    if before["organization_id"] is None:
        deny("inspection_required", "A current inspection pass is needed before receipt.")
    # A problem can be reported even when the business is no longer confirmed.
    received = body.matches == "yes"
    business, refusal = (await business_answer(request, before["organization_id"])) if received else (None, None)

    async def apply(tx):
        if refusal:
            raise refusal
        order = await checked_order(tx, order_id, body, moves=received)
        if actor.actor.subject_id != order["buyer_id"] or order["organization_id"] != before["organization_id"]:
            deny("binding_changed", "Reload the current order.")
        custody = await custody_current(tx, order_id)
        if custody is None or custody["state"] != "handed_to_buyer":
            deny("handover_required", "The business must record its handover first.")
        sent = await tx.fetchval(
            "SELECT occurred_at FROM l24_handovers WHERE order_id=$1 AND kind='to_buyer' ORDER BY revision DESC LIMIT 1",
            order_id,
        )
        if sent is None or body.occurred_at < sent:
            deny("invalid_handover", "Receipt cannot be before the handover.", 422)
        if business and business["kind"] != custody["route"]:
            deny("binding_changed", "The business details changed. Reload the order.")
        revision = order["revision"] + 1
        if received:
            await keep_assurance(tx, order, business)
        receipt_id = await save(tx, order, "buyer_receipt" if received else "problem", body,
                                order["buyer_id"], custody["holder_id"], order["buyer_id"], revision)
        if received:
            now: datetime = await tx.fetchval("SELECT clock_timestamp()")
            closes_at = now + timedelta(hours=BUSINESS_WINDOW_HOURS)
            await tx.execute(
                """UPDATE l24_custody SET state='received',holder_id=$2,buyer_receipt_id=$3,buyer_received_at=$4,
                window_hours=$5,closes_at=$6,revision=revision+1,updated_at=$4 WHERE order_id=$1""",
                order_id, order["buyer_id"], receipt_id, now, BUSINESS_WINDOW_HOURS, closes_at,
            )
        else:
            await tx.execute(
                """UPDATE l24_custody SET state='held',problem=$2,revision=revision+1,
                updated_at=clock_timestamp() WHERE order_id=$1""",
                order_id, body.matches,
            )
        await audit(tx, order_id, audit_key(actor), "buyer-receipt" if received else "handover-problem",
                    "Buyer confirmed receipt" if received else "Buyer reported a problem", revision)
        return {"status": "succeeded", "state": "received" if received else "held",
                "handover_id": str(receipt_id), "revision": revision}

    return await command(request.app.state.pool, key(actor), idempotency_key, "custody-buyer-receipt",
                         {"order_id": order_id, **body.model_dump()}, apply,
                         request_id=request.state.request_id)


def may(actor, permission, organization_id):
    try:
        require_scope(actor, permission, organization_id)
    except AccessDenied:
        return False
    return True


def reads_orders(actor, organization_id):
    try:
        require_order_read(actor, organization_id)
    except AccessDenied:
        return False
    return True


def next_record(actor, order, state, held):
    """What this viewer can record now. The write checks it all again."""
    if order["state"] != "paid_held" or order["order_kind"] != "sale" or order["organization_id"] is None:
        return None
    # A held order takes no handover. The buyer can still report a problem.
    if state == "awaiting_handover" and held is None and may(
            actor, "business.stock.write", order["organization_id"]):
        return "handover"
    if (state == "handed_to_buyer" and actor.actor.organization_id is None
            and actor.actor.subject_id == order["buyer_id"]):
        return "receipt"
    return None


@router.get("/v1/order-handovers")
async def listed(request: Request, response: Response, actor=Depends(principal)):
    """Paid orders of this person, or of the selected business, with where each watch is."""
    response.headers["Cache-Control"] = "no-store"
    selected = actor.actor.organization_id
    # Staff who may only record handovers see the sales still waiting on one, nothing else.
    open_only = selected is not None and not reads_orders(actor, selected)
    if open_only:
        require_scope(actor, "business.stock.write", selected)
    rows = await request.app.state.pool.fetch(
        """SELECT o.id,o.buyer_id,o.organization_id,w.listing_id,c.state AS custody
        FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id LEFT JOIN l24_custody c ON c.order_id=o.id
        WHERE o.state='paid_held' AND CASE WHEN $2::uuid IS NULL
            THEN o.buyer_id=$1 OR (o.seller_id=$1 AND o.organization_id IS NULL)
            ELSE o.organization_id=$2 END
            AND (NOT $4 OR (o.order_kind='sale' AND COALESCE(c.state,'awaiting_handover')=ANY($5::text[])))
        ORDER BY o.created_at DESC,o.id LIMIT $3""",
        actor.actor.subject_id, selected, LISTED, open_only, list(OPEN),
    )
    return {"items": [{
        "order_id": str(row["id"]),
        "listing_id": str(row["listing_id"]) if row["listing_id"] else None,
        "buying": selected is None and row["buyer_id"] == actor.actor.subject_id,
        "state": row["custody"] or "awaiting_handover",
    } for row in rows]}


@router.get("/v1/order-handovers/{order_id}")
async def read(order_id: UUID, request: Request, response: Response, actor=Depends(principal)):
    response.headers["Cache-Control"] = "no-store"
    # One snapshot, so the state and the order revision always belong together.
    async with request.app.state.pool.acquire() as tx, tx.transaction(isolation="repeatable_read", readonly=True):
        order = await tx.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
        if order is None:
            raise HTTPException(404)
        personal = actor.actor.organization_id is None and (
            actor.actor.subject_id == order["buyer_id"]
            or (order["organization_id"] is None and actor.actor.subject_id == order["seller_id"])
        )
        custody = await custody_current(tx, order_id)
        state = custody["state"] if custody else "awaiting_handover"
        # Staff who record handovers can open a sale while it waits on one.
        records = (
            order["state"] == "paid_held" and order["order_kind"] == "sale" and state in OPEN
            and order["organization_id"] is not None
            and may(actor, "business.stock.write", order["organization_id"])
        )
        if not personal and not records:
            require_order_read(actor, order["organization_id"])
        held = await hold(tx, order_id)
        listing = await tx.fetchval("SELECT listing_id FROM l08_watches WHERE id=$1", order["watch_id"])
    return {
        "order_id": str(order_id), "listing_id": str(listing) if listing else None,
        "order_revision": order["revision"], "state": state,
        "problem": custody["problem"] if custody else None,
        "received_at": custody["buyer_received_at"] if custody else None,
        "closes_at": custody["closes_at"] if custody else None,
        "paid": order["state"] == "paid_held", "private": order["organization_id"] is None,
        "action": next_record(actor, order, state, held), "hold": held,
    }
