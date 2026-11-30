"""A buyer asks the business to change something on a paid order, and the business accepts or declines.

An answer records agreement only. It changes no price, no money and no order state.
"""

from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import require_scope
from service_app.orders_dependencies import principal, require_order_read
from service_app.orders_kernel import command, lock_order

router = APIRouter(tags=["order-changes-v1"])

# Either grant lets staff answer for their business.
ANSWER = ("business.jobs.write", "orders.manage")
LISTED = 20  # The business page reads each row's watch name, and that burst has to fit the catalog's queue.
# Work is still ahead only on a paid order whose money is neither returning, released nor under review.
OPEN_ORDER = """(o.state='paid_held' AND o.currency='USD'
 AND NOT EXISTS(SELECT 1 FROM l13_money_operations m
  WHERE m.order_id=o.id AND m.state<>'declined' AND m.kind IN ('refund','release'))
 AND NOT EXISTS(SELECT 1 FROM l13_money_reconciliations r WHERE r.order_id=o.id))"""


class Text(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("*")
    @classmethod
    def storable(cls, value):
        if any(ord(char) < 32 and char not in "\n\r\t" for char in value):
            raise ValueError("Text holds a character that cannot be stored")
        return value


class Ask(Text):
    request: str = Field(min_length=1, max_length=500)


class Answer(Text):
    answer: Literal["accepted", "declined"]
    reply: str = Field(default="", max_length=500)


def user_key(actor):
    return "user:" + str(actor.actor.subject_id)


def answering_grant(actor, organization_id):
    """The permission that lets this person answer for the selected business, if they hold one."""
    for grant in actor.organization_grants:
        if grant.organization_id == organization_id:
            for permission in ANSWER:
                if permission in grant.permissions:
                    return permission
    return None


def party(actor, order):
    """'buyer' for the person who placed the order, 'business' for staff of the business that took it."""
    organization = actor.actor.organization_id
    if organization is None:
        if actor.actor.subject_id == order["buyer_id"]:
            return "buyer"
    elif organization == order["organization_id"]:
        require_order_read(actor, organization)
        return "business"
    raise AccessDenied("Order participation required")


def item(row):
    return {
        "change_id": str(row["id"]),
        "order_id": str(row["order_id"]),
        "state": row["state"],
        "request": row["request"],
        "reply": row["reply"],
        "asked_at": row["asked_at"].isoformat(),
        "answered_at": row["answered_at"].isoformat() if row["answered_at"] else None,
    }


async def is_open(tx, order_id):
    return await tx.fetchval("SELECT " + OPEN_ORDER + " FROM l08_orders o WHERE o.id=$1", order_id)


@router.get("/v1/orders/{order_id}/changes")
async def order_changes(order_id: UUID, request: Request, actor=Depends(principal)):
    async with request.app.state.pool.acquire() as tx:
        order = await tx.fetchrow(
            "SELECT o.buyer_id,o.organization_id," + OPEN_ORDER + " AS is_open FROM l08_orders o WHERE o.id=$1",
            order_id,
        )
        if order is None:
            raise PublicError("order_unknown", "Order not found.", status=404)
        role = party(actor, order)
        rows = await tx.fetch(
            "SELECT * FROM l13_order_changes WHERE order_id=$1 ORDER BY asked_at DESC,id LIMIT $2", order_id, LISTED
        )
    may_answer = (
        role == "business"
        and actor.actor.subject_id != order["buyer_id"]
        and answering_grant(actor, order["organization_id"]) is not None
    )
    return {
        "role": role,
        "can_ask": role == "buyer"
        and order["organization_id"] is not None
        and order["is_open"]
        and not any(row["state"] == "asked" for row in rows),
        "can_answer": may_answer,
        "can_accept": order["is_open"],
        "items": [item(row) for row in rows],
    }


@router.post("/v1/orders/{order_id}/changes")
async def ask(
    order_id: UUID,
    body: Ask,
    request: Request,
    actor=Depends(principal),
    key: str = Header(default="", alias="Idempotency-Key"),
):
    if actor.actor.organization_id is not None:
        raise AccessDenied("Only the buyer asks for a change")

    async def apply(tx):
        order = await lock_order(tx, order_id)
        if actor.actor.subject_id != order["buyer_id"]:
            raise AccessDenied("Only the buyer asks for a change")
        if order["organization_id"] is None:
            raise PublicError("changes_unavailable", "No business answers changes on this order.", status=409)
        if not await is_open(tx, order_id):
            raise PublicError("order_not_open", "This order is not open for changes.", status=409)
        if await tx.fetchval("SELECT 1 FROM l13_order_changes WHERE order_id=$1 AND state='asked'", order_id):
            raise PublicError("change_waiting", "The last request is still waiting for an answer.", status=409)
        change = uuid4()
        await tx.execute(
            "INSERT INTO l13_order_changes(id,order_id,buyer_id,organization_id,request) VALUES($1,$2,$3,$4,$5)",
            change,
            order_id,
            order["buyer_id"],
            order["organization_id"],
            body.request,
        )
        return {"change_id": str(change), "order_id": str(order_id), "state": "asked"}

    return await command(
        request.app.state.pool,
        user_key(actor),
        key,
        "order-change.ask",
        {"order_id": str(order_id), **body.model_dump()},
        apply,
        request_id=request.state.request_id,
    )


@router.get("/v1/order-changes")
async def listed(request: Request, actor=Depends(principal)):
    organization = actor.actor.organization_id
    permission = None
    if organization is None:
        role, column, owner = "buyer", "c.buyer_id", actor.actor.subject_id
    else:
        permission = answering_grant(actor, organization)
        if permission is None:
            require_order_read(actor, organization)
        role, column, owner = "business", "c.organization_id", organization
    async with request.app.state.pool.acquire() as tx:
        rows = await tx.fetch(
            "SELECT c.*,w.listing_id," + OPEN_ORDER + " AS is_open FROM l13_order_changes c"
            " JOIN l08_orders o ON o.id=c.order_id LEFT JOIN l08_watches w ON w.id=o.watch_id"
            # Waiting requests come oldest first, so answering them brings every later one into view.
            " WHERE " + column + "=$1 ORDER BY (c.state='asked') DESC,"
            "CASE WHEN c.state='asked' THEN c.asked_at END,c.asked_at DESC,c.id LIMIT $2",
            owner,
            LISTED,
        )
    return {
        "role": role,
        "items": [
            item(row)
            | {
                "listing_id": str(row["listing_id"]) if row["listing_id"] else None,
                "can_answer": permission is not None
                and row["state"] == "asked"
                and row["buyer_id"] != actor.actor.subject_id,
                "can_accept": row["state"] == "asked" and row["is_open"],
            }
            for row in rows
        ],
    }


@router.post("/v1/order-changes/{change_id}/answer")
async def answer(
    change_id: UUID,
    body: Answer,
    request: Request,
    actor=Depends(principal),
    key: str = Header(default="", alias="Idempotency-Key"),
):
    organization = actor.actor.organization_id
    permission = answering_grant(actor, organization) if organization else None
    if permission is None:
        raise AccessDenied("Select the business that took the order, with permission to answer for it")
    require_scope(actor, permission, organization)

    async def apply(tx):
        order_id = await tx.fetchval(
            "SELECT order_id FROM l13_order_changes WHERE id=$1 AND organization_id=$2", change_id, organization
        )
        if order_id is None:
            raise PublicError("change_unknown", "Change request not found.", status=404)
        order = await lock_order(tx, order_id)
        if order["buyer_id"] == actor.actor.subject_id:
            raise AccessDenied("A buyer does not answer their own request")
        state = await tx.fetchval("SELECT state FROM l13_order_changes WHERE id=$1 FOR UPDATE", change_id)
        if state != "asked":
            raise PublicError("change_answered", "This request already has an answer.", status=409)
        if body.answer == "accepted" and not await is_open(tx, order_id):
            raise PublicError("order_not_open", "This order is not open for changes.", status=409)
        await tx.execute(
            "UPDATE l13_order_changes SET state=$2,reply=$3,answered_by=$4,answered_at=clock_timestamp() WHERE id=$1",
            change_id,
            body.answer,
            body.reply,
            actor.actor.subject_id,
        )
        return {"change_id": str(change_id), "order_id": str(order_id), "state": body.answer}

    return await command(
        request.app.state.pool,
        user_key(actor),
        key,
        "order-change.answer",
        # The business is part of the command, so a stored answer replays only to the business it was made for.
        {"change_id": str(change_id), "organization_id": str(organization), **body.model_dump()},
        apply,
        request_id=request.state.request_id,
    )
