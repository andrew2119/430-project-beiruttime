"""The demonstration's buyer has one completed purchase to link, made once however often the seed runs."""

import importlib
import importlib.util
from argparse import Namespace
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from bt_bulkheads import DependencyClient
from bt_contracts.orders.journal.v2 import AcceptedMoney
from bt_contracts.orders.journal.v3 import Movement, MovementResult
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from bt_runtime.modules import Module
from service_app.orders_kernel import decoded

# Catalog's request and binding double is the watch-link tests' own.
_spec = importlib.util.spec_from_file_location(
    "demo_purchase_watch_links", Path(__file__).resolve().parent / "test_watch_links.py")
_links = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_links)
Catalog, link = _links.Catalog, _links.link

ROWS = ("l08_watches", "l08_orders", "l13_order_quotes", "l13_payment_recovery_assignments",
        "l13_payment_attempts", "l13_journal_postings", "l13_journal_entries", "l13_money_operations")


def journal(target):
    """The journal module's own code, the code the product reads a release with."""
    return Module(id="L13.journal", root=Path(__file__).resolve().parents[2] / "journal", routes=(), migrations=(),
                  authorization=None, fixtures={}, hooks={}, workers=()).load(target)


async def counts(owner):
    return {table: await owner.fetchval(f"SELECT count(*) FROM {table}") for table in ROWS}


@pytest.mark.asyncio
async def test_karim_has_one_linkable_purchase_and_a_second_seed_run_creates_nothing(database_access, monkeypatch):
    karim = demo_seed.account("demo", "buyer")
    assert karim.display_name == "Karim Nassar"
    seller = demo_seed.account("demo", "seller")
    buyer = {"Authorization": "Bearer karim"}

    def identity(request):
        if request.headers.get("Authorization") != buyer["Authorization"]:
            return httpx.Response(401)
        return httpx.Response(200, json={
            "actor": {"subject_id": str(karim.id), "session_id": "proof", "organization_id": None},
            "roles": ["buyer"], "permissions": [], "organizations": [], "organization_grants": [],
        })

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    catalog = Catalog(key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode())
    settings = Settings(database_url=database_access.runtime_url, service_name="orders")
    app = create_app(settings)
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(
            catalog if name == "catalog" else identity))
        for name in ("identity", "catalog", "pricing", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")
    owner = await asyncpg.connect(database_access.owner_url)
    first_request = catalog.add(str(karim.id))
    path = "/v1/customization-watches/"

    try:
        # Today Karim has no completed purchase, so step 27 of the Lab shows "No watch to link yet".
        before = await client.get(path + first_request, headers=buyer)
        assert before.status_code == 200, before.text
        assert before.json()["watches"] == []
        empty = await counts(owner)

        # The seed belongs to the demonstration only and needs the payments operator; otherwise nothing is made.
        demo_purchase = importlib.import_module("service_app.demo_purchase")
        monkeypatch.delenv(demo_seed.SWITCH, raising=False)
        monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
        assert await demo_purchase.main(Namespace()) == 2
        monkeypatch.setenv(demo_seed.SWITCH, demo_seed.SWITCH_VALUE)
        monkeypatch.delenv("BT_PAYMENT_RECOVERY_OPERATOR_ID")
        with pytest.raises(demo_purchase.Refused):
            await demo_purchase.run(pool)
        assert await counts(owner) == empty

        monkeypatch.setenv("BT_PAYMENT_RECOVERY_OPERATOR_ID", str(uuid4()))
        made = await demo_purchase.run(pool)
        assert made["created"] is True

        # The release reads back through the product exactly as a real one does. A private sale of 350.00 USD
        # costs the buyer 350.00 plus the 3% buyer fee, and pays the seller 350.00 less the 5% seller fee.
        async with pool.acquire() as tx:
            release = await tx.fetchrow(
                "SELECT * FROM l13_money_operations WHERE order_id=$1 AND kind='release'", UUID(made["order_id"]))
            Movement.model_validate(decoded(release["request"]))
            money = AcceptedMoney.model_validate(decoded(release["money"]))
            assert (money.price_minor, money.buyer_fee_minor, money.seller_commission_minor) == (35000, 1050, 1750)
            assert release["fee_minor"] == money.seller_commission_minor
            answered = MovementResult.model_validate(journal("movements.py:result")(release))
            assert answered.state == "confirmed" and answered.journal_group_id == release["id"]
            assert (answered.amount_minor, answered.release_amounts.transfer_minor) == (36050, 33250)
            posted = await tx.fetch(
                "SELECT account,amount_minor FROM l13_journal_entries WHERE group_id=$1", release["id"])
            lines = {row["account"]: row["amount_minor"] for row in posted}
            assert sorted(lines.items()) == sorted(journal("movements.py:entries")(release))
            assert lines == {"buyer_held": 36050, "simulated_clearing": -33250, "fee_income": -2800}
            sold = [item for item in await journal("after_order.py:payouts")(tx, seller.id, None)
                    if item["order_id"] == made["order_id"]]
            assert [(item["state"], item["payout_minor"], item["fee_minor"]) for item in sold] == [
                ("paid", -lines["simulated_clearing"], release["fee_minor"])]
        seeded = await counts(owner)
        assert {table: seeded[table] - empty[table] for table in ROWS} == {
            "l08_watches": 1, "l08_orders": 1, "l13_order_quotes": 1, "l13_payment_recovery_assignments": 1,
            "l13_payment_attempts": 1, "l13_journal_postings": 2, "l13_journal_entries": 5,
            "l13_money_operations": 1}

        # Karim now has exactly one completed purchase the link step offers.
        offered = (await client.get(path + first_request, headers=buyer)).json()["watches"]
        assert [(item["order_id"], item["watch_id"]) for item in offered] == [(made["order_id"], made["watch_id"])]

        # A second run creates nothing and answers the same purchase.
        again = await demo_purchase.run(pool)
        assert again == {**made, "created": False}
        assert await counts(owner) == seeded

        # Linking it to one request does not take it away from the next tester's request.
        linked = await client.post(path + first_request, json=link(made["order_id"]),
                                   headers={**buyer, "Idempotency-Key": "first-tester"})
        assert linked.status_code == 200, linked.text
        assert linked.json()["state"] == "linked" and linked.json()["watch_id"] == made["watch_id"]
        second_request = catalog.add(str(karim.id))
        still = (await client.get(path + second_request, headers=buyer)).json()["watches"]
        assert [item["watch_id"] for item in still] == [made["watch_id"]]
        second = await client.post(path + second_request, json=link(made["order_id"]),
                                   headers={**buyer, "Idempotency-Key": "second-tester"})
        assert second.status_code == 200, second.text
        assert second.json()["state"] == "linked" and second.json()["watch_id"] == made["watch_id"]
        assert catalog.bindings[first_request]["watch_id"] == catalog.bindings[second_request]["watch_id"]
    finally:
        await client.aclose()
        for value in app.state.allocation_clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()
