"""Orders holds the seller payout for a dispute and applies each Trust binding exactly once."""

import hashlib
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

REVIEW = "disputes.review"
PRICE = 1_000_000


@pytest_asyncio.fixture
async def orders(database_url):
    app = create_app(Settings(database_url=database_url, service_name="orders"))
    app.state.pool = await db.create_pool(database_url)
    receipts = {}

    async def buyer_received(tx, order_id):
        return receipts.get(order_id)

    app.state.dispute_receipts = buyer_received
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

    yield app, client, person, receipts
    await client.aclose()
    for dependency in app.state.allocation_clients.values():
        await dependency.aclose()
    await app.state.pool.close()


async def paid_private_sale(database_url, seller, buyer, *, buy_now=False):
    """Write a paid and held private sale with its retained exact quote, as payment leaves it.

    A buy-now quote keeps its policy revision inside its policy instead of at the top level.
    """
    connection = await asyncpg.connect(database_url)
    watch, order, quote, attempt, group, listing = uuid4(), uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
    fee, commission = PRICE * 3 // 100, PRICE * 5 // 100
    total = PRICE + fee
    snapshot = {"currency": "USD", "price_minor": PRICE, "buyer_fee_minor": fee,
                "seller_commission_minor": commission, "seller_net_minor": PRICE - commission,
                "shipping_minor": 0, "tax_minor": 0, "payable_minor": total, "return_fee_minor": 0,
                "policy_revision": 3}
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
    return {"order_id": order, "watch_id": watch, "seller_id": seller, "buyer_id": buyer,
            "quote_id": quote, "attempt_id": attempt}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def binding(found, actor, action, *, amount=0, reviewer=None, hold=None, operation=None):
    """The binding exactly as Trust builds and hashes it from the Orders source."""
    operation = operation or uuid4().hex
    received = found["received_at"]
    closing = (datetime.fromisoformat(received) + timedelta(hours=72)).isoformat()
    body = {"subject_id": found["subject_id"], "watch_id": found["watch_id"], "buyer_id": found["buyer_id"],
            "seller_id": found["seller_id"], "organization_id": found["organization_id"],
            "sale_kind": found["kind"], "source_revision": found["revision"], "assignment_revision": 1 if reviewer else 0,
            "reviewer_id": str(reviewer) if reviewer else None, "receipt_id": found["receipt_id"],
            "received_at": received, "closing_at": closing, "quote_id": found["quote_id"],
            "quote_revision": found["quote_revision"], "policy_revision": found["policy_revision"],
            "payment_revision": found["payment_revision"], "principal_minor": found["principal_minor"],
            "buyer_fee_minor": found["buyer_fee_minor"], "business_fee_minor": found["business_fee_minor"],
            "recipient_id": found["recipient_id"], "actor_id": str(actor), "operation_id": operation,
            "action": action, "financial_operation_id": "dispute_" + operation, "amount_minor": amount,
            "request_hash": digest({"operation": operation}), "hold_operation_id": hold}
    return body | {"binding_hash": digest(body)}


def received(receipts, sale):
    receipts[sale["order_id"]] = {"receipt_id": uuid4(), "received_at": datetime.now(timezone.utc) - timedelta(hours=2),
                                  "window_hours": 72, "closes_at": None}


async def apply(client, headers, body):
    return await client.post(f"/internal/v1/disputes/{body['subject_id']}/apply", json=body, headers=headers)


async def hold_state(database_url, order_id):
    connection = await asyncpg.connect(database_url)
    try:
        return await connection.fetchrow("SELECT state,permitted_minor FROM l13_dispute_holds WHERE order_id=$1",
                                         order_id)
    finally:
        await connection.close()


@pytest.mark.asyncio
async def test_the_parties_read_the_source_and_nobody_else_does(orders, database_url):
    app, client, person, receipts = orders
    seller, seller_headers = person()
    buyer, buyer_headers = person()
    _, outsider = person()
    sale = await paid_private_sale(database_url, seller, buyer)
    path = f"/internal/v1/disputes/{sale['order_id']}/source"
    found = (await client.get(path, headers=buyer_headers)).json()
    assert (found["kind"], found["principal_minor"], found["buyer_fee_minor"], found["business_fee_minor"]) == (
        "private_watch", PRICE, PRICE * 3 // 100, 0)
    assert (found["paid_held"], found["hold_state"], found["received_at"], found["window_hours"]) == (
        True, "none", None, 72)
    assert found["listing_id"] and found["watch_title"] is None and found["recipient_id"] == str(buyer)
    assert (await client.get(path, headers=seller_headers)).status_code == 200
    assert (await client.get(path, headers=outsider)).status_code == 404
    assert (await client.get(f"/internal/v1/disputes/{uuid4()}/source", headers=buyer_headers)).status_code == 404
    _, reviewer = person([REVIEW])
    assert (await client.get(path, headers=reviewer)).status_code == 200
    picker = (await client.get("/internal/v1/disputes/orders?role=buyer", headers=buyer_headers)).json()
    assert [(item["subject_id"], item["role"], item["closing_at"]) for item in picker["items"]] == [
        (str(sale["order_id"]), "buyer", None)]
    assert (await client.get("/internal/v1/disputes/orders?role=buyer", headers=seller_headers)).json()["items"] == []
    assert len((await client.get("/internal/v1/disputes/orders?role=seller", headers=seller_headers)).json()["items"]) == 1


@pytest.mark.asyncio
async def test_a_buy_now_sale_with_its_policy_revision_inside_its_policy_has_a_dispute_source(orders, database_url):
    _, client, person, _ = orders
    seller, _ = person()
    buyer, buyer_headers = person()
    sale = await paid_private_sale(database_url, seller, buyer, buy_now=True)
    found = await client.get(f"/internal/v1/disputes/{sale['order_id']}/source", headers=buyer_headers)
    assert found.status_code == 200, found.text
    assert found.json()["policy_revision"] == 3


@pytest.mark.asyncio
async def test_a_buyer_opens_a_hold_once_and_a_reviewer_releases_it(orders, database_url):
    app, client, person, receipts = orders
    seller, _ = person()
    buyer, buyer_headers = person()
    reviewer, reviewer_headers = person([REVIEW])
    sale = await paid_private_sale(database_url, seller, buyer)
    path = f"/internal/v1/disputes/{sale['order_id']}/source"
    early = binding({**(await client.get(path, headers=buyer_headers)).json(), "received_at": datetime.now(timezone.utc).isoformat()},
                    buyer, "open")
    # Before the buyer confirms receipt nothing can be held.
    assert (await apply(client, buyer_headers, early)).json()["state"] == "denied"
    received(receipts, sale)
    found = (await client.get(path, headers=buyer_headers)).json()
    opened = binding(found, buyer, "open")
    answer = await apply(client, buyer_headers, opened)
    assert answer.status_code == 200, answer.text
    assert answer.json() == {"financial_operation_id": opened["financial_operation_id"],
                             "binding_hash": opened["binding_hash"], "state": "confirmed"}
    assert (await apply(client, buyer_headers, opened)).json() == answer.json()
    tampered = {**opened, "principal_minor": 1}
    assert (await apply(client, buyer_headers, tampered)).json()["error"]["code"] == "binding_invalid"
    assert (await apply(client, buyer_headers, {**opened, "binding_hash": "0" * 64})).status_code == 422
    assert (await hold_state(database_url, sale["order_id"]))["state"] == "held"
    found = (await client.get(path, headers=buyer_headers)).json()
    assert found["hold_state"] == "held"
    # A party is never the reviewer; the buyer cannot release their own dispute.
    self_release = binding(found, buyer, "release", reviewer=buyer, hold=opened["financial_operation_id"])
    assert (await apply(client, buyer_headers, self_release)).json()["state"] == "denied"
    release = binding(found, reviewer, "release", reviewer=reviewer, hold=opened["financial_operation_id"])
    assert (await apply(client, buyer_headers, release)).status_code == 403
    assert (await apply(client, reviewer_headers, release)).json()["state"] == "confirmed"
    assert (await hold_state(database_url, sale["order_id"]))["state"] == "released"


@pytest.mark.asyncio
async def test_a_refund_reserves_the_watch_price_only_and_waits_for_the_money_step(orders, database_url):
    app, client, person, receipts = orders
    seller, _ = person()
    buyer, buyer_headers = person()
    reviewer, reviewer_headers = person([REVIEW])
    sale = await paid_private_sale(database_url, seller, buyer)
    received(receipts, sale)
    path = f"/internal/v1/disputes/{sale['order_id']}/source"
    found = (await client.get(path, headers=buyer_headers)).json()
    opened = binding(found, buyer, "open")
    assert (await apply(client, buyer_headers, opened)).json()["state"] == "confirmed"
    found = (await client.get(path, headers=reviewer_headers)).json()
    too_much = binding(found, reviewer, "refund", amount=PRICE + 1, reviewer=reviewer,
                       hold=opened["financial_operation_id"])
    assert (await apply(client, reviewer_headers, too_much)).json()["state"] == "denied"
    refund = binding(found, reviewer, "refund", amount=PRICE // 2, reviewer=reviewer,
                     hold=opened["financial_operation_id"])
    assert (await apply(client, reviewer_headers, refund)).json()["state"] == "pending"
    held = await hold_state(database_url, sale["order_id"])
    assert (held["state"], held["permitted_minor"]) == ("refund_reserved", PRICE // 2)
    assert (await apply(client, reviewer_headers, refund)).json()["state"] == "pending"
    connection = await asyncpg.connect(database_url)
    try:
        movement = uuid4()
        # A confirmed movement is only accepted together with its balanced journal posting.
        async with connection.transaction():
            await connection.execute(
                "INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,state,next_actor)"
                " VALUES($1,$2,'refund',$3::jsonb,'{}'::jsonb,$4,0,'confirmed',$5)", movement, sale["order_id"],
                json.dumps({"dispute": {"financial_operation_id": refund["financial_operation_id"]}}), PRICE // 2,
                reviewer)
            await connection.execute(
                "INSERT INTO l13_journal_postings(id,order_id,movement_id,currency,total_minor)"
                " VALUES($1,$2,$1,'USD',$3)", movement, sale["order_id"], PRICE // 2)
            await connection.executemany(
                "INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)",
                [(movement, "buyer_held", PRICE // 2), (movement, "simulated_clearing", -(PRICE // 2))])
    finally:
        await connection.close()
    assert (await apply(client, reviewer_headers, refund)).json()["state"] == "confirmed"
    assert (await hold_state(database_url, sale["order_id"]))["state"] == "refunded"


@pytest.mark.asyncio
async def test_a_stale_binding_is_denied_and_a_reused_operation_conflicts(orders, database_url):
    app, client, person, receipts = orders
    seller, seller_headers = person()
    buyer, buyer_headers = person()
    sale = await paid_private_sale(database_url, seller, buyer)
    received(receipts, sale)
    found = (await client.get(f"/internal/v1/disputes/{sale['order_id']}/source", headers=buyer_headers)).json()
    stale = binding({**found, "revision": found["revision"] + 5}, buyer, "open")
    assert (await apply(client, buyer_headers, stale)).json()["state"] == "denied"
    reused = binding(found, buyer, "open", operation=stale["operation_id"])
    assert (await apply(client, buyer_headers, reused)).json()["error"]["code"] == "operation_conflict"
    other = binding(found, seller, "open")
    assert (await apply(client, buyer_headers, other)).status_code == 403
