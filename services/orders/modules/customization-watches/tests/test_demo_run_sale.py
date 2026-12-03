"""A Lab story run's own paid sale completes through one route, so its buyer then owns the watch."""

import importlib.util
import json
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from bt_bulkheads import DependencyClient
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

_spec = importlib.util.spec_from_file_location(
    "demo_run_sale_watch_links", Path(__file__).resolve().parent / "test_watch_links.py")
_links = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_links)
Catalog = _links.Catalog

RUN, OTHER = "run-0a1b2c3d", "run-1b2c3d4e"
RELEASES = "SELECT count(*) FROM l13_money_operations WHERE kind='release'"


def buyer_of(run):
    return next(person for person in demo_seed.run_accounts(run) if person.role == "buyer")


async def paid_sale(owner, buyer, seller, *, demo=True):
    """A sale the buyer has paid and the shop still holds, written as the payment step leaves it."""
    watch, order, listing, quote, attempt, posting = (uuid4() for _ in range(6))
    total, now = 36050, datetime.now(timezone.utc)
    snapshot = {
        "id": str(quote), "revision": 1, "owner_id": str(buyer), "currency": "USD", "purpose": "purchase",
        "price_minor": 35000, "buyer_fee_minor": 1050, "seller_commission_minor": 1750, "seller_net_minor": 33250,
        "shipping_minor": 0, "tax_minor": 0, "payable_minor": total}
    async with owner.transaction():
        await owner.execute(
            """INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode,status,seller_type,
            auction_committed,is_demo) VALUES($1,$2,$3,1,'fixed','reserved','private',false,$4)""",
            watch, listing, seller, demo)
        await owner.execute(
            """INSERT INTO l08_orders(id,watch_id,buyer_id,seller_id,quote_id,state,currency,total_minor,deadline,
            listing_id,is_demo,order_kind,notified_at,payment_method)
            VALUES($1,$2,$3,$4,$5,'awaiting_payment','USD',$6,$7,$8,$9,'sale',$7,'card')""",
            order, watch, buyer, seller, quote, total, now, listing, demo)
        await owner.execute(
            """INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)
            VALUES($1,$2,1,1,'private',$3::jsonb)""", order, quote, json.dumps(snapshot))
        await owner.execute(
            "INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)", order, uuid4())
        await owner.execute(
            """INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,
            route,reference,state,sequence) VALUES($1,$2,$3,$4,1,'USD',$5,'card',$6,'confirmed',1)""",
            attempt, order, buyer, quote, total, "SIM-" + str(attempt))
        await owner.execute(
            "INSERT INTO l13_journal_postings(id,order_id,attempt_id,currency,total_minor) VALUES($1,$2,$3,'USD',$4)",
            posting, order, attempt, total)
        await owner.executemany(
            "INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)",
            [(posting, "simulated_clearing", total), (posting, "buyer_held", -total)])
        await owner.execute("UPDATE l08_orders SET state='paid_held',revision=revision+1 WHERE id=$1", order)
    return order, watch


@pytest.mark.asyncio
async def test_a_runs_paid_sale_completes_once_for_its_own_buyer_only(database_access, monkeypatch):
    buyer, other_buyer = buyer_of(RUN), buyer_of(OTHER)
    seller = demo_seed.account("demo", "seller").id
    tokens = {"mine": buyer, "theirs": other_buyer}
    seats = {}

    def identity(request):
        person = tokens.get(request.headers.get("Authorization", "").removeprefix("Bearer "))
        if person is None:
            return httpx.Response(401)
        return httpx.Response(200, json={
            "actor": {"subject_id": str(person.id), "session_id": "proof", "organization_id": None},
            "roles": ["buyer"], "permissions": [], "organizations": [], "organization_grants": []})

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
    catalog = Catalog(key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode())
    app = create_app(Settings(database_url=database_access.runtime_url, service_name="orders"))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(
            catalog if name == "catalog" else identity))
        for name in ("identity", "catalog", "pricing", "communications")}
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")
    owner = await asyncpg.connect(database_access.owner_url)
    mine, theirs = {"Authorization": "Bearer mine"}, {"Authorization": "Bearer theirs"}
    sale = f"/v1/demo-runs/{RUN}/sale"
    request = catalog.add(str(buyer.id))

    try:
        # Outside the demonstration the route does not exist.
        monkeypatch.delenv("BT_ENVIRONMENT", raising=False)
        assert (await client.post(sale, headers=mine)).status_code == 404
        monkeypatch.setenv("BT_ENVIRONMENT", "demo")
        assert (await client.post("/v1/demo-runs/not-a-run/sale", headers=mine)).status_code == 404

        # Nothing paid yet: the buyer is told to pay first and owns nothing.
        assert (await client.post(sale, headers=mine)).status_code == 409
        listed = await client.get("/v1/customization-watches/" + request, headers=mine)
        assert listed.json()["watches"] == []

        # A real (not sample) paid sale and another run's paid sale are never completed by this run's buyer.
        await paid_sale(owner, buyer.id, seller, demo=False)
        other_order, _ = await paid_sale(owner, other_buyer.id, seller)
        assert (await client.post(sale, headers=mine)).status_code == 409
        # Another run's buyer cannot call this run's route, and this run's buyer cannot reach another run's.
        assert (await client.post(sale, headers=theirs)).status_code == 403
        assert (await client.post(f"/v1/demo-runs/{OTHER}/sale", headers=mine)).status_code == 403
        assert await owner.fetchval(RELEASES) == 0

        # The run's own sample sale completes, and the buyer then owns that watch.
        order, watch = await paid_sale(owner, buyer.id, seller)
        done = await client.post(sale, headers=mine)
        assert done.status_code == 200, done.text
        assert done.json() == {"order_id": str(order), "watch_id": str(watch), "created": True}
        assert await owner.fetchval(RELEASES) == 1
        assert await owner.fetchval(
            "SELECT count(*) FROM l13_money_operations WHERE order_id=$1 AND kind='release' AND state='confirmed'",
            order) == 1
        entries = {row["account"]: row["amount_minor"] for row in await owner.fetch(
            "SELECT e.account,e.amount_minor FROM l13_journal_entries e JOIN l13_journal_postings p ON p.id=e.group_id "
            "WHERE p.order_id=$1 AND p.movement_id IS NOT NULL", order)}
        assert entries == {"buyer_held": 36050, "simulated_clearing": -33250, "fee_income": -2800}
        offered = (await client.get("/v1/customization-watches/" + request, headers=mine)).json()["watches"]
        assert [(item["order_id"], item["watch_id"]) for item in offered] == [(str(order), str(watch))]

        # A second call changes nothing and answers the same order.
        before = await owner.fetchval("SELECT count(*) FROM l13_journal_entries")
        again = await client.post(sale, headers=mine)
        assert again.status_code == 200, again.text
        assert again.json() == {"order_id": str(order), "watch_id": str(watch), "created": False}
        assert await owner.fetchval(RELEASES) == 1
        assert await owner.fetchval("SELECT count(*) FROM l13_journal_entries") == before
        # The other run's sale was left alone.
        assert await owner.fetchval(
            "SELECT count(*) FROM l13_money_operations WHERE order_id=$1", other_order) == 0
    finally:
        await client.aclose()
        for value in app.state.allocation_clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()
