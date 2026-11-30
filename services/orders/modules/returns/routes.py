"""A buyer's return: asked, decided by the assigned operator, and received back by the business.

No money moves here. While a return is open the seller cannot be paid.
"""

import json
from collections import Counter
from typing import Literal
from uuid import UUID, uuid4

from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import require_scope
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictInt, field_validator
from service_app.orders_dependencies import principal, require_order_read
from service_app.orders_kernel import audit, command, decoded, lock_order

router = APIRouter()
LISTED = 100
# Where the watch has left the shop, so only a return can bring it back.
SENT = ("handed_to_buyer", "received", "held")


class Text(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_revision: StrictInt = Field(ge=1)


class Ask(Text):
    reason: str = Field(min_length=1, max_length=1000)


class Decision(Ask):
    outcome: Literal["permit", "decline"]


class Intake(Text):
    matches: Literal["yes", "wrong_watch", "missing_accessories", "condition"]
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


def deny(code, message, status=409):
    raise PublicError(code, message, status=status)


def buys(actor, order):
    return actor.actor.organization_id is None and actor.actor.subject_id == order["buyer_id"]


def reviews(actor, order, operator):
    """The person assigned to the order, acting as an operator, and never its buyer."""
    return (actor.actor.organization_id is None and "operator" in actor.roles
            and actor.actor.subject_id == operator and operator != order["buyer_id"])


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


async def assigned(tx, order_id):
    return await tx.fetchval(
        "SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1", order_id)


async def money_moved(tx, order_id):
    return bool(await tx.fetchval(
        "SELECT 1 FROM l13_money_operations WHERE order_id=$1 AND state<>'declined' AND kind IN ('refund','release')"
        " UNION ALL SELECT 1 FROM l13_money_reconciliations WHERE order_id=$1", order_id))


async def unlocked(request, order_id):
    row = await request.app.state.pool.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
    if row is None:
        raise HTTPException(404)
    return row


async def current(tx, order_id):
    return await tx.fetchrow("SELECT * FROM l19_returns WHERE order_id=$1", order_id)


async def moved_on(tx, order_id, revision, actor, action, reason):
    await tx.execute("UPDATE l08_orders SET revision=$2 WHERE id=$1", order_id, revision)
    await audit(tx, order_id, f"user:{actor.actor.subject_id}", action, reason, revision)


async def run_command(request, actor, key, action, order_id, body, apply):
    return await command(request.app.state.pool, str(actor.actor.subject_id), key, action,
                         {"order_id": order_id, **body.model_dump()}, apply,
                         request_id=request.state.request_id)


@router.post("/v1/order-returns/{order_id}/requests")
async def ask(order_id: UUID, body: Ask, request: Request, actor=Depends(principal),
              idempotency_key: str = Header(default="")):
    if not buys(actor, await unlocked(request, order_id)):
        raise AccessDenied("Only the buyer can ask to return this watch")

    async def apply(tx):
        order = await lock_order(tx, order_id, body.expected_revision, require_paid=True)
        if not buys(actor, order):
            deny("binding_changed", "Reload the current order.")
        if await current(tx, order_id):
            deny("return_recorded", "A return is already recorded for this order.")
        custody = await tx.fetchval("SELECT state FROM l24_custody WHERE order_id=$1", order_id)
        if order["order_kind"] != "sale" or order["organization_id"] is None or custody not in SENT:
            deny("return_unavailable", "A return starts after the shop has handed the watch to you.")
        if await money_moved(tx, order_id):
            deny("payment_not_held", "The payment for this order is no longer fully held.")
        operator = await assigned(tx, order_id)
        if operator is None or operator == order["buyer_id"]:
            deny("operator_required", "No one is assigned to decide this return yet.", 503)
        await tx.execute(
            """INSERT INTO l19_returns(order_id,watch_id,buyer_id,organization_id,state,reason)
            VALUES($1,$2,$3,$4,'requested',$5)""",
            order_id, order["watch_id"], order["buyer_id"], order["organization_id"], body.reason,
        )
        revision = order["revision"] + 1
        await moved_on(tx, order_id, revision, actor, "return-requested", "Buyer asked to return the watch")
        return {"status": "succeeded", "state": "requested", "revision": revision}

    return await run_command(request, actor, idempotency_key, "return-request", order_id, body, apply)


@router.post("/v1/order-returns/{order_id}/decisions")
async def decide(order_id: UUID, body: Decision, request: Request, actor=Depends(principal),
                 idempotency_key: str = Header(default="")):
    # Current authority is checked even for a repeated command.
    before = await unlocked(request, order_id)
    if not reviews(actor, before, await assigned(request.app.state.pool, order_id)):
        raise AccessDenied("Only the operator assigned to this order can decide its return")

    async def apply(tx):
        order = await lock_order(tx, order_id, body.expected_revision, require_paid=True)
        if not reviews(actor, order, await assigned(tx, order_id)):
            deny("binding_changed", "Reload the current order.")
        saved = await current(tx, order_id)
        if saved is None or saved["state"] != "requested":
            deny("return_not_waiting", "This return is not waiting for a decision.")
        # A permission promises the held payment is still there. A refusal changes no money.
        if body.outcome == "permit" and await money_moved(tx, order_id):
            deny("payment_not_held", "The payment for this order is no longer fully held.")
        state = "permitted" if body.outcome == "permit" else "declined"
        await tx.execute(
            """UPDATE l19_returns SET state=$2,decided_by=$3,decision_reason=$4,decided_at=clock_timestamp(),
            revision=revision+1,updated_at=clock_timestamp() WHERE order_id=$1""",
            order_id, state, actor.actor.subject_id, body.reason,
        )
        revision = order["revision"] + 1
        await moved_on(tx, order_id, revision, actor, "return-" + state, "Return decision recorded")
        return {"status": "succeeded", "state": state, "revision": revision}

    return await run_command(request, actor, idempotency_key, "return-decision", order_id, body, apply)


async def sent_accessories(tx, order_id):
    """What the shop recorded as leaving with the watch."""
    value = await tx.fetchval(
        "SELECT accessories FROM l24_handovers WHERE order_id=$1 AND kind='to_buyer' ORDER BY revision DESC LIMIT 1",
        order_id,
    )
    return decoded(value) if value else []


@router.post("/v1/order-returns/{order_id}/receipts")
async def receive(order_id: UUID, body: Intake, request: Request, actor=Depends(principal),
                  idempotency_key: str = Header(default="")):
    before = await unlocked(request, order_id)
    if before["organization_id"] is None:
        raise AccessDenied("Only the business that sold the watch can receive it back")
    require_scope(actor, "business.stock.write", before["organization_id"])

    async def apply(tx):
        order = await lock_order(tx, order_id, body.expected_revision, require_paid=True)
        require_scope(actor, "business.stock.write", order["organization_id"])
        if actor.actor.subject_id == order["buyer_id"]:
            deny("independent_receiver_required", "Someone other than the buyer must receive the watch.", 403)
        saved = await current(tx, order_id)
        if saved is None or saved["state"] not in ("permitted", "unresolved"):
            deny("return_not_expected", "No permitted return is waiting for this watch.")
        last = await tx.fetchval("SELECT max(occurred_at) FROM l19_return_receipts WHERE order_id=$1", order_id)
        latest = max(saved["decided_at"], last or saved["decided_at"])
        # Typed times carry minutes only.
        if (body.occurred_at < latest.replace(second=0, microsecond=0)
                or body.occurred_at > await tx.fetchval("SELECT clock_timestamp()")):
            deny("invalid_receipt", "The receipt time cannot precede the permission or an earlier record, "
                 "or be in the future.", 422)
        # A time typed within the same minute is never saved ahead of the earlier record.
        occurred_at = max(body.occurred_at, latest)
        # A watch with anything missing has not come back, whatever the answer says.
        missing = Counter(await sent_accessories(tx, order_id)) - Counter(body.accessories)
        problem = body.matches if body.matches != "yes" else ("missing_accessories" if missing else None)
        state = "unresolved" if problem else "received"
        revision = order["revision"] + 1
        await tx.execute(
            """INSERT INTO l19_return_receipts(id,order_id,received_by,problem,actual_watch,accessories,condition,
            location,occurred_at,revision) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)""",
            uuid4(), order_id, actor.actor.subject_id, problem, body.actual_watch, json.dumps(body.accessories),
            body.condition, body.location, occurred_at, revision,
        )
        await tx.execute(
            "UPDATE l19_returns SET state=$2,revision=revision+1,updated_at=clock_timestamp() WHERE order_id=$1",
            order_id, state,
        )
        if state == "received":
            # The business holds the watch again. The buyer's earlier receipt stays on record.
            await tx.execute(
                """UPDATE l24_custody SET state='returned',problem=NULL,holder_id=$2,revision=revision+1,
                updated_at=clock_timestamp() WHERE order_id=$1""",
                order_id, order["seller_id"],
            )
        await moved_on(tx, order_id, revision, actor, "return-" + state, "Business recorded the returned watch")
        return {"status": "succeeded", "state": state, "revision": revision}

    return await run_command(request, actor, idempotency_key, "return-receipt", order_id, body, apply)


@router.get("/v1/order-returns")
async def listed(request: Request, response: Response, actor=Depends(principal)):
    """A buyer's watches that can go back or are going back, the operator's returns, or a business's returns."""
    response.headers["Cache-Control"] = "no-store"
    selected = actor.actor.organization_id
    history = selected is None or reads_orders(actor, selected)
    if not history:
        # Stock staff without order reads see only the returns waiting for a watch.
        require_scope(actor, "business.stock.write", selected)
    rows = await request.app.state.pool.fetch(
        """SELECT o.id,o.buyer_id,w.listing_id,r.state
        FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id
        LEFT JOIN l24_custody c ON c.order_id=o.id
        LEFT JOIN l19_returns r ON r.order_id=o.id
        LEFT JOIN l13_payment_recovery_assignments a ON a.order_id=o.id
        WHERE CASE WHEN $2::uuid IS NULL THEN
            (o.buyer_id=$1 AND o.order_kind='sale' AND o.organization_id IS NOT NULL
                AND (r.order_id IS NOT NULL OR (o.state='paid_held' AND c.state=ANY($5::text[]))))
            OR ($4 AND a.operator_id=$1 AND o.buyer_id<>$1 AND r.order_id IS NOT NULL)
            ELSE o.organization_id=$2 AND r.order_id IS NOT NULL
                AND ($6 OR r.state IN ('permitted','unresolved')) END
        ORDER BY COALESCE(r.updated_at,c.updated_at) DESC,o.id LIMIT $3""",
        actor.actor.subject_id, selected, LISTED, "operator" in actor.roles, list(SENT), history,
    )
    return {"items": [{
        "order_id": str(row["id"]),
        "listing_id": str(row["listing_id"]) if row["listing_id"] else None,
        "buying": selected is None and row["buyer_id"] == actor.actor.subject_id,
        "state": row["state"] or "none",
    } for row in rows]}


def next_step(actor, order, saved, custody, moved):
    """What this viewer can record now. The write checks it all again."""
    if order["state"] != "paid_held" or order["order_kind"] != "sale" or order["organization_id"] is None:
        return None
    if saved is None:
        return "request" if buys(actor, order) and custody in SENT and not moved else None
    if saved["state"] == "requested":
        return "decide"
    if (saved["state"] in ("permitted", "unresolved") and actor.actor.subject_id != order["buyer_id"]
            and may(actor, "business.stock.write", order["organization_id"])):
        return "receive"
    return None


@router.get("/v1/order-returns/{order_id}")
async def read(order_id: UUID, request: Request, response: Response, actor=Depends(principal)):
    response.headers["Cache-Control"] = "no-store"
    # One snapshot, so the state and the order revision always belong together.
    async with request.app.state.pool.acquire() as tx, tx.transaction(isolation="repeatable_read", readonly=True):
        order = await tx.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
        if order is None or order["organization_id"] is None or order["order_kind"] != "sale":
            raise HTTPException(404)
        saved = await current(tx, order_id)
        reviewer = saved is not None and reviews(actor, order, await assigned(tx, order_id))
        buyer = buys(actor, order)
        # Stock staff open a return while it waits for the watch, and the ones whose last receipt is theirs.
        receiver = saved is not None and may(actor, "business.stock.write", order["organization_id"]) and (
            saved["state"] in ("permitted", "unresolved") or bool(await tx.fetchval(
                "SELECT received_by=$2 FROM l19_return_receipts WHERE order_id=$1 ORDER BY revision DESC LIMIT 1",
                order_id, actor.actor.subject_id)))
        if not buyer and not reviewer and not receiver:
            require_order_read(actor, order["organization_id"])
        custody = await tx.fetchval("SELECT state FROM l24_custody WHERE order_id=$1", order_id)
        moved = await money_moved(tx, order_id)
        action = next_step(actor, order, saved, custody, moved)
        if action == "decide" and not reviewer:
            action = None
        receipt = await tx.fetchrow(
            "SELECT problem,occurred_at FROM l19_return_receipts WHERE order_id=$1 ORDER BY revision DESC LIMIT 1",
            order_id,
        )
        refund = await tx.fetchval(
            "SELECT state FROM l13_money_operations WHERE order_id=$1 AND kind='refund' AND state<>'declined'"
            " ORDER BY created_at DESC,id LIMIT 1", order_id)
        # A refund result under dispute is not reported as confirmed or absent.
        if await tx.fetchval("SELECT 1 FROM l13_money_reconciliations WHERE order_id=$1 LIMIT 1", order_id):
            refund = "review"
        # Receiving a watch is no right to its payment records.
        if not (buyer or reviewer or reads_orders(actor, order["organization_id"])):
            refund = None
        accessories = await sent_accessories(tx, order_id) if action == "receive" else []
        listing = await tx.fetchval("SELECT listing_id FROM l08_watches WHERE id=$1", order["watch_id"])
    # The reasons are for the buyer and the person deciding.
    private = saved is not None and (buyer or reviewer)
    return {
        "order_id": str(order_id), "listing_id": str(listing) if listing else None,
        "order_revision": order["revision"], "state": saved["state"] if saved else "none",
        "buying": buyer, "reviewing": reviewer,
        "reason": saved["reason"] if private else None,
        "decision_reason": saved["decision_reason"] if private else None,
        "requested_at": saved["requested_at"] if saved else None,
        "received_at": receipt["occurred_at"] if receipt and not receipt["problem"] else None,
        "problem": receipt["problem"] if receipt else None,
        "sent_accessories": accessories, "refund": refund, "action": action,
        "hold": "payment_not_held" if moved and (saved is None or saved["state"] == "requested") else None,
    }
