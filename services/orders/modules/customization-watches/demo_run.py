"""Demo-only: completes a story run's own paid sale, so its buyer owns the watch and the Lab can link it.

A Lab story run (Identity's `POST /v1/demo-entry/runs`) has its own buyer. That buyer buys the run's watch and pays
with the simulated card, which leaves the order paid and held; in a real sale the held money is released to the
seller only after the watch is received. The Lab has nobody to receive it, so this route writes that one release,
the way `service_app.demo_purchase` does for the shared demonstration buyer (both use `post_release`), and the sale
is then complete: Orders counts a buyer as owning a watch from a confirmed release.

Who calls it: the run's own buyer, with that buyer's own bearer token, when the Lab opens the watch-link step.
It answers 404 unless BT_ENVIRONMENT is `demo` and the path names a run; 403 for anyone but that run's buyer. It
completes only a sample (is_demo) sale order bought by that buyer, never another person's order or a real one.

Repeating the call is safe: a buyer's order that was already released is answered as it was and nothing is written.
All of it is written in one unit of work or none of it. It adds no table.
"""
import json
import os
import re
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime import demo_seed
from bt_runtime.app.db import unit_of_work
from service_app.demo_purchase import post_release
from service_app.orders_dependencies import principal
from service_app.orders_kernel import audit
from service_app.payment_notices import payments_operator
from service_app.retained_money import retained_money
from bt_contracts.orders.journal.v2 import AcceptedMoney

router = APIRouter(tags=["customization-watches-demo"])
RUN = re.compile(r"^run-[0-9a-f]{8}$")


def answer(order, created: bool) -> dict:
    return {"order_id": str(order["id"]), "watch_id": str(order["watch_id"]), "created": created}


@router.post("/v1/demo-runs/{run}/sale")
async def complete_sale(run: str, request: Request, actor=Depends(principal)):
    if os.getenv("BT_ENVIRONMENT") != "demo" or not RUN.fullmatch(run):
        raise HTTPException(404)
    buyer = next(person.id for person in demo_seed.run_accounts(run) if person.role == "buyer")
    if actor.actor.organization_id is not None or actor.actor.subject_id != buyer:
        raise AccessDenied("This sign-in is not the buyer of this run")
    operator = payments_operator()
    if operator is None or operator == buyer:
        raise PublicError("try_later", "The sample sale cannot be completed right now.", status=503)
    async with unit_of_work(request.app.state.pool, lock_key="demo-run-sale:" + run) as tx:
        released = await tx.fetchrow(
            """SELECT o.* FROM l08_orders o JOIN l13_money_operations m ON m.order_id=o.id AND m.kind='release'
            AND m.state='confirmed' WHERE o.buyer_id=$1 AND o.is_demo AND o.order_kind='sale'
            ORDER BY o.created_at,o.id LIMIT 1""", buyer)
        if released is not None:
            return answer(released, False)
        order = await tx.fetchrow(
            """SELECT * FROM l08_orders WHERE buyer_id=$1 AND is_demo AND order_kind='sale' AND state='paid_held'
            ORDER BY created_at,id LIMIT 1 FOR UPDATE""", buyer)
        if order is None:
            raise PublicError("sale_not_paid", "Buy and pay for the run's watch first, then open this step again.", status=409)
        quote = await tx.fetchrow(
            "SELECT quote_id,quote_revision,snapshot FROM l13_order_quotes WHERE order_id=$1", order["id"])
        if quote is None:
            raise PublicError("sale_not_paid", "Buy and pay for the run's watch first, then open this step again.", status=409)
        snapshot = quote["snapshot"]
        if isinstance(snapshot, (str, bytes)):
            snapshot = json.loads(snapshot)
        money = AcceptedMoney.model_validate(retained_money(snapshot, "sale"))
        # The recovery assignment the order was given when it was paid names the operator; keep it as the actor.
        assigned = await tx.fetchval("SELECT operator_id FROM l13_payment_recovery_assignments WHERE order_id=$1", order["id"])
        acting = assigned if isinstance(assigned, UUID) and assigned != buyer else operator
        await post_release(
            tx, order=order["id"], watch=order["watch_id"], seller=order["seller_id"], organization=order["organization_id"],
            quote=quote["quote_id"], quote_revision=quote["quote_revision"], money=money, total=order["total_minor"],
            revision=order["revision"], operator=acting,
            release=demo_seed.seed_id(demo_seed.demo_key(run, "sale", "release")),
            receipt=demo_seed.seed_id(demo_seed.demo_key(run, "sale", "receipt")))
        await audit(tx, order["id"], "service:demo-run", "demo-run-sale",
                    "Sample sale completed for the demonstration story run", order["revision"] + 1)
        return answer(order, True)
