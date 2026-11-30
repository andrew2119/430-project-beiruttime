"""The assigned expert alone reads the custody and retained money Trust inspection binds to."""

import json
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import asyncpg
import httpx
import pytest
import pytest_asyncio

from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

PERFORM = "private-inspection.perform"
PRICE = 1_000_000


class Custody:
    """Stands in for the custody module's reads, which own assignment and receipt."""

    def __init__(self):
        self.assignments, self.rows = {}, {}

    async def expert_custody(self, tx, subject_id):
        return self.assignments.get(UUID(str(subject_id)))

    async def expert_assignments(self, tx, expert_id, offset):
        return [row for row in self.rows.values() if row["expert_id"] == expert_id][offset:offset + 50]


@pytest_asyncio.fixture
async def orders(database_url):
    app = create_app(Settings(database_url=database_url, service_name="orders"))
    app.state.pool = await db.create_pool(database_url)
    people = {}

    def upstream(request):
        if request.url.host == "identity":
            person = people.get(request.headers.get("Authorization", "").removeprefix("Bearer "))
            return httpx.Response(200, json=person) if person else httpx.Response(401)
        return httpx.Response(404)

    app.state.allocation_clients = {
        name: DependencyClient(name, "http://" + name, transport=httpx.MockTransport(upstream))
        for name in ("identity", "pricing", "catalog", "communications")
    }
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders")

    def person(permissions=()):
        identity = uuid4()
        people[str(identity)] = {
            "actor": {"subject_id": str(identity), "session_id": "test", "organization_id": None},
            "roles": [], "permissions": list(permissions), "organizations": [], "organization_grants": [],
        }
        return identity, {"Authorization": "Bearer " + str(identity)}

    yield app, client, person
    await client.aclose()
    for dependency in app.state.allocation_clients.values():
        await dependency.aclose()
    await app.state.pool.close()


async def paid_private_sale(database_url, *, buy_now=False, **quoted):
    """Write a paid and held private sale with its retained exact quote, as payment leaves it.

    A buy-now quote keeps its policy revision inside its policy instead of at the top level.
    """
    connection = await asyncpg.connect(database_url)
    watch, order, quote, attempt, group = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
    seller, buyer, listing = uuid4(), uuid4(), uuid4()
    fee, commission = PRICE * 3 // 100, PRICE * 5 // 100
    total = PRICE + fee
    snapshot = {"currency": "USD", "price_minor": PRICE, "buyer_fee_minor": fee,
                "seller_commission_minor": commission, "seller_net_minor": PRICE - commission,
                "shipping_minor": 0, "tax_minor": 0, "payable_minor": total, "policy_revision": 3} | quoted
    if buy_now:
        snapshot["policy"] = {"revision": snapshot.pop("policy_revision")}
    try:
        async with connection.transaction():
            await connection.execute(
                "INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode,status)"
                " VALUES($1,$2,$3,1,'fixed','reserved')", watch, listing, seller)
            await connection.execute(
                "INSERT INTO l08_orders"
                "(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor,deadline)"
                " VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment','USD',$7,clock_timestamp()+interval '1 hour')",
                order, watch, listing, buyer, seller, quote, total)
            await connection.execute(
                "INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)"
                " VALUES($1,$2,2,1,'private',$3::jsonb)", order, quote, json.dumps(snapshot))
            await connection.execute(
                "INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)"
                " ON CONFLICT(order_id) DO NOTHING", order, uuid4())
            await connection.execute(
                "INSERT INTO l13_payment_attempts"
                "(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,route,reference,state)"
                " VALUES($1,$2,$3,$4,2,'USD',$5,'card',$6,'confirmed')",
                attempt, order, buyer, quote, total, "SIM-" + str(attempt))
            await connection.execute(
                "INSERT INTO l13_journal_groups(id,order_id,attempt_id,currency,total_minor) VALUES($1,$2,$3,'USD',$4)",
                group, order, attempt, total)
            await connection.executemany(
                "INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)",
                [(group, "simulated_clearing", total), (group, "buyer_held", -total)])
            await connection.execute("UPDATE l08_orders SET state='paid_held' WHERE id=$1", order)
    finally:
        await connection.close()
    return {"order_id": order, "watch_id": watch, "listing_id": listing, "seller_id": seller, "buyer_id": buyer,
            "quote_id": quote, "attempt_id": attempt}


def assignment(sale, expert, *, receipt=True):
    now = datetime.now(timezone.utc)
    subject = uuid4()
    held = {"subject_id": subject, "order_id": sale["order_id"], "watch_id": sale["watch_id"], "expert_id": expert,
            "revision": 1, "assigned_at": now - timedelta(hours=3), "receipt_id": None, "recipient_id": None,
            "holder_id": None, "watch_revision": None, "received_at": None, "problem_open": False}
    if receipt:
        held |= {"receipt_id": uuid4(), "recipient_id": expert, "holder_id": expert, "watch_revision": 1,
                 "received_at": now - timedelta(hours=1)}
    return held


def source(subject):
    return f"/internal/v1/private-inspections/{subject}/source"


def module_globals(app):
    route = next(r for r in app.routes if getattr(r, "path", "") == "/internal/v1/private-inspections/assigned")
    return route.endpoint.__globals__


@pytest.mark.asyncio
async def test_orders_answers_unavailable_until_custody_serves_its_reads(orders, monkeypatch):
    app, client, person = orders
    monkeypatch.setitem(module_globals(app), "CUSTODY", module_globals(app)["CUSTODY"].with_name("absent.py"))
    monkeypatch.delitem(__import__("sys").modules, "orders_private_inspection_custody_reads", raising=False)
    _, headers = person([PERFORM])
    listed = await client.get("/internal/v1/private-inspections/assigned", headers=headers)
    assert listed.status_code == 503 and listed.json()["error"]["code"] == "custody_unavailable"
    _, outsider = person()
    assert (await client.get("/internal/v1/private-inspections/assigned", headers=outsider)).status_code == 403


@pytest.mark.asyncio
async def test_assigned_expert_reads_the_source_with_five_percent_and_no_return_trip(orders, database_url):
    app, client, person = orders
    custody = app.state.private_inspection_custody = Custody()
    expert, headers = person([PERFORM])
    other, other_headers = person([PERFORM])
    sale = await paid_private_sale(database_url)
    waiting = assignment(sale, expert, receipt=False)
    custody.assignments[waiting["subject_id"]] = waiting
    custody.rows[waiting["subject_id"]] = {**waiting, "custody_state": "awaiting_handover"}
    gone = assignment(sale, expert)
    custody.rows[gone["subject_id"]] = {**gone, "custody_state": None}

    listed = await client.get("/internal/v1/private-inspections/assigned", headers=headers)
    assert listed.status_code == 200, listed.text
    assert listed.headers["cache-control"] == "no-store"
    assert listed.json() == {"items": [{
        "subject_id": str(waiting["subject_id"]), "order_id": str(sale["order_id"]),
        "watch_id": str(sale["watch_id"]), "listing_id": str(sale["listing_id"]), "watch_title": None,
        "custody_state": "awaiting_handover",
        "assigned_at": waiting["assigned_at"].isoformat()}], "next_offset": None}
    assert (await client.get("/internal/v1/private-inspections/assigned", headers=other_headers)).json()["items"] == []

    assert (await client.get(source(uuid4()), headers=headers)).status_code == 404
    assert (await client.get(source(waiting["subject_id"]), headers=other_headers)).status_code == 403
    early = await client.get(source(waiting["subject_id"]), headers=headers)
    assert early.status_code == 409 and early.json()["error"]["code"] == "custody_required"

    received = assignment(sale, expert) | {"subject_id": waiting["subject_id"]}
    custody.assignments[waiting["subject_id"]] = received
    answered = await client.get(source(waiting["subject_id"]), headers=headers)
    assert answered.status_code == 200, answered.text
    body = answered.json()
    assert {key: body[key] for key in (
        "order_id", "watch_id", "seller_id", "buyer_id", "expert_id", "quote_id", "seller_kind",
        "payment_state", "payment_operation_id", "commitment_current", "custody_current", "incident_open",
        "price_minor", "buyer_fee_minor", "seller_commission_minor", "return_trip_minor",
        "return_line_accepted", "saved_simulated_method_id", "quote_revision", "policy_revision",
    )} == {
        "order_id": str(sale["order_id"]), "watch_id": str(sale["watch_id"]), "seller_id": str(sale["seller_id"]),
        "buyer_id": str(sale["buyer_id"]), "expert_id": str(expert), "quote_id": str(sale["quote_id"]),
        "seller_kind": "private", "payment_state": "paid_held", "payment_operation_id": str(sale["attempt_id"]),
        "commitment_current": True, "custody_current": True, "incident_open": False,
        "price_minor": PRICE, "buyer_fee_minor": 30_000, "seller_commission_minor": 50_000,
        "return_trip_minor": 0, "return_line_accepted": True, "saved_simulated_method_id": None,
        "quote_revision": 2, "policy_revision": 3,
    }
    assert body["custody_receipt_id"] == str(received["receipt_id"])
    assert body["authorized_recipient"] == body["custody_to_actor"] == str(expert)
    checked, valid = (datetime.fromisoformat(body[k]) for k in ("checked_at", "valid_until"))
    assert valid - checked == timedelta(minutes=2)

    passed_on = received | {"holder_id": uuid4()}
    custody.assignments[waiting["subject_id"]] = passed_on
    assert (await client.get(source(waiting["subject_id"]), headers=headers)).json()["custody_current"] is False


@pytest.mark.asyncio
async def test_a_buy_now_sale_with_its_policy_revision_inside_its_policy_can_be_inspected(orders, database_url):
    app, client, person = orders
    custody = app.state.private_inspection_custody = Custody()
    expert, headers = person([PERFORM])
    held = assignment(await paid_private_sale(database_url, buy_now=True), expert)
    custody.assignments[held["subject_id"]] = held
    answered = await client.get(source(held["subject_id"]), headers=headers)
    assert answered.status_code == 200, answered.text
    assert answered.json()["policy_revision"] == 3


@pytest.mark.asyncio
async def test_a_quote_that_charges_for_the_return_trip_is_not_accepted(orders, database_url):
    app, client, person = orders
    custody = app.state.private_inspection_custody = Custody()
    expert, headers = person([PERFORM])
    held = assignment(await paid_private_sale(database_url, return_fee_minor=1500), expert)
    custody.assignments[held["subject_id"]] = held
    body = (await client.get(source(held["subject_id"]), headers=headers)).json()
    assert (body["return_trip_minor"], body["return_line_accepted"]) == (1500, False)


@pytest.mark.asyncio
async def test_no_collection_has_started_so_the_return_waits_for_support(orders):
    app, client, person = orders
    app.state.private_inspection_custody = Custody()
    _, headers = person([PERFORM])
    missing = await client.get(f"/internal/v1/private-inspections/collections/{uuid4()}", headers=headers)
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "not_found"
    _, outsider = person()
    assert (await client.get(f"/internal/v1/private-inspections/collections/{uuid4()}",
                             headers=outsider)).status_code == 403
