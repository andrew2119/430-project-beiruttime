from uuid import UUID
from fastapi import APIRouter, Depends, Header, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from bt_contracts_core.errors import AccessDenied, PublicError
from service_app.orders_dependencies import principal, service, require_order_read
from bt_contracts.orders.journal.v2 import PaidOrderFactV2

from bt_contracts.orders.journal.v3 import Movement, FinancialReadiness
from bt_contracts.orders.payments.signatures import callback_bytes
from bt_runtime.app.db import unit_of_work
from service_app.orders_kernel import command
from .after_order import completed_sales, payouts, receipts, refunds, released_purchase, reviewable_purchases
from .record import order_record
from .refund_action import assigned_to, carry_out, refunds_due
from .movements import reserve, lookup, settle, current_paid_fact, financial_readiness

router = APIRouter(tags=["payment-journal-v1"])


def readable(actor, row):
    if actor.actor.organization_id is None and (
        actor.actor.subject_id == row["buyer_id"]
        or (
            row["organization_id"] is None
            and actor.actor.subject_id == row["seller_id"]
        )
    ):
        return
    if row["organization_id"] is None:
        raise AccessDenied("Order participation required")
    require_order_read(actor, row["organization_id"])


@router.get("/internal/v1/orders/{order_id}/paid-fact")
async def paid(order_id: UUID, request: Request):
    service(
        request,
        {"trust", "communications", "eligibility", "catalog", "service-operations"},
    )
    async with unit_of_work(request.app.state.pool) as tx:
        return await current_paid_fact(tx, order_id)


@router.get("/internal/v2/orders/{order_id}/paid-fact", response_model=PaidOrderFactV2)
async def paid_v2(order_id: UUID, request: Request):
    service(request, {"trust", "communications", "eligibility", "catalog", "service-operations"})
    async with unit_of_work(request.app.state.pool) as tx:
        return await current_paid_fact(tx, order_id, version=2)


@router.get("/internal/v1/orders/{order_id}/released-purchase")
async def released(order_id: UUID, request: Request):
    service(request, {"trust"})
    async with unit_of_work(request.app.state.pool) as tx:
        return await released_purchase(tx, order_id)


@router.get("/v1/orders/{order_id}/journal")
async def journal(order_id: UUID, request: Request, actor=Depends(principal)):
    async with request.app.state.pool.acquire() as tx:
        row = await tx.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
        if row is None:
            raise PublicError("order_unknown", "Order not found.", status=404)
        readable(actor, row)
        if row["currency"] != "USD":
            raise PublicError("legacy_currency_reconciliation_required", "This archived order needs recorded reconciliation.", status=409)
        group = await tx.fetchrow(
            "SELECT * FROM l13_journal_groups WHERE order_id=$1", order_id
        )
        entries = (
            await tx.fetch(
                "SELECT account,amount_minor FROM l13_journal_entries WHERE group_id=$1 ORDER BY account",
                group["id"],
            )
            if group
            else []
        )
        return {
            "simulated": True,
            "group": dict(group) if group else None,
            "entries": [dict(r) for r in entries],
            "payout_authorized": False,
        }


@router.get("/v1/orders/{order_id}/record")
async def record(order_id: UUID, request: Request, actor=Depends(principal)):
    async with unit_of_work(request.app.state.pool) as tx:
        row = await tx.fetchrow("SELECT * FROM l08_orders WHERE id=$1", order_id)
        if row is None:
            raise PublicError("order_unknown", "Order not found.", status=404)
        readable(actor, row)
        buyer = actor.actor.organization_id is None and actor.actor.subject_id == row["buyer_id"]
        return await order_record(tx, order_id, buyer)


@router.get("/v1/receipts")
async def my_receipts(request: Request, actor=Depends(principal)):
    selected = actor.actor.organization_id
    if selected is not None:
        require_order_read(actor, selected)
    async with unit_of_work(request.app.state.pool) as tx:
        return {"simulated": True, "items": await receipts(tx, actor.actor.subject_id, selected)}


# This fixed path is registered here so no /v1/releases/{order_id} route can read it as an order.
@router.get("/v1/releases/reviewable")
async def my_reviewable_purchases(request: Request, actor=Depends(principal)):
    if actor.actor.organization_id is not None:
        raise AccessDenied("A purchase is reviewed by the person who bought")
    async with unit_of_work(request.app.state.pool) as tx:
        return {"simulated": True, "items": await reviewable_purchases(tx, actor.actor.subject_id)}


@router.get("/v1/sellers/{seller_id}/completed-sales")
async def shop_completed_sales(seller_id: UUID, request: Request):
    """Public: which watches this shop sold and when the sale was released. Demo sales only."""
    async with unit_of_work(request.app.state.pool) as tx:
        return {"simulated": True, "items": await completed_sales(tx, seller_id)}


@router.get("/v1/refunds")
async def my_refunds(request: Request, actor=Depends(principal)):
    if actor.actor.organization_id is not None:
        raise AccessDenied("Refunds are shown to the person who bought")
    async with unit_of_work(request.app.state.pool) as tx:
        due = (await refunds_due(tx, actor.actor.subject_id, memberships(actor))
               if "operator" in actor.roles else [])
        return {"simulated": True, "items": await refunds(tx, actor.actor.subject_id), "due": due}


def memberships(actor):
    """The businesses this person belongs to, whichever one is selected."""
    return [grant.organization_id for grant in actor.organization_grants]


class CarryOut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: StrictInt = Field(ge=1)


@router.post("/v1/refunds/{order_id}")
async def carry_out_refund(order_id: UUID, body: CarryOut, request: Request, actor=Depends(principal),
                           idempotency_key: str = Header(default="")):
    person, businesses = actor.actor.subject_id, memberships(actor)
    # Current authority is checked even for a repeated command.
    if (actor.actor.organization_id is not None or "operator" not in actor.roles
            or not await assigned_to(request.app.state.pool, order_id, person, businesses)):
        raise AccessDenied("Only the team member assigned to this order can refund it")

    async def apply(tx):
        return await carry_out(tx, person, businesses, order_id, body.expected_revision, request.state.request_id)

    return await command(request.app.state.pool, str(person), idempotency_key, "refund-carry-out",
                         {"order_id": order_id, **body.model_dump()}, apply,
                         request_id=request.state.request_id)


@router.get("/v1/payouts")
async def my_payouts(request: Request, actor=Depends(principal)):
    selected = actor.actor.organization_id
    if selected is not None:
        require_order_read(actor, selected)
    async with unit_of_work(request.app.state.pool) as tx:
        return {"simulated": True, "items": await payouts(tx, actor.actor.subject_id, selected)}


@router.post("/internal/v3/money-operations")
async def reserve_movement(body: Movement, request: Request):
    producer = service(request, {"trust", "service-operations"})
    reader = getattr(request.app.state, "money_policy_reader", None)
    async with unit_of_work(request.app.state.pool) as tx:
        return await reserve(tx, body, reader, request.state.request_id, producer=producer)


@router.post("/internal/v3/money-operations/lookup")
async def lookup_movement(body: Movement, request: Request):
    producer = service(request, {"trust", "service-operations"})
    reader = getattr(request.app.state, "money_policy_reader", None)
    async with unit_of_work(request.app.state.pool) as tx:
        return await lookup(tx, body, reader, producer=producer)


@router.post("/callbacks/v3/simulated-movements")
async def movement_callback(request: Request, x_bt_signature: str = Header(default="")):
    raw = await callback_bytes(request)
    async with unit_of_work(request.app.state.pool) as tx:
        return await settle(tx, raw, x_bt_signature, request.state.request_id)


@router.get("/internal/v3/orders/{order_id}/financial-readiness", response_model=FinancialReadiness)
async def readiness(order_id: UUID, request: Request):
    service(request, {"trust", "communications", "eligibility", "catalog", "service-operations"})
    async with unit_of_work(request.app.state.pool) as tx:
        return await financial_readiness(tx, order_id)
