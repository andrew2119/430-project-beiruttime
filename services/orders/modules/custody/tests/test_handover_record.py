"""Only the business's own handover and the buyer's own answer make a receipt."""

import importlib.util
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import httpx
import pytest

_spec = importlib.util.spec_from_file_location(
    "handover_order_setup",
    Path(__file__).resolve().parents[2] / "journal/tests/test_business_journal.py",
)
_journal = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_journal)
shop = _journal.shop
_reads = importlib.util.spec_from_file_location("handover_reads", Path(__file__).resolve().parents[1] / "received.py")
reads = importlib.util.module_from_spec(_reads)
_reads.loader.exec_module(reads)


async def run(database_url, query, *values):
    connection = await asyncpg.connect(database_url)
    try:
        return await connection.fetch(query, *values)
    finally:
        await connection.close()


async def keep_quote(database_url, order_id):
    """Keep the accepted price lines when the reservation flow did not."""
    await run(database_url,
              "INSERT INTO l13_order_quotes"
              "(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)"
              " SELECT id,quote_id,1,1,'dealer',$2::jsonb FROM l08_orders WHERE id=$1",
              UUID(order_id), '{"price_minor":120000,"buyer_fee_minor":5000,"shipping_minor":0,"tax_minor":0}')


def loaded(path):
    """The module the running service loaded from this file."""
    return next(m for m in list(sys.modules.values())
                if str(getattr(m, "__file__", "") or "").endswith(path))


async def prepare(shop, database_url, monkeypatch):
    client, person, reservation = shop
    business = uuid4()
    order_id, buyer = await reservation(business)
    await _journal.post_held_payment(database_url, order_id)
    _, staff = person(["business.stock.write", "business.records.read"], business)
    state = {"value": "active"}
    identity = client._transport.app.state.allocation_clients["identity"]
    original = identity.request

    async def request(method, path, **options):
        if path == f"/v1/businesses/{business}":
            active = state["value"] == "active"
            return httpx.Response(200, json={
                "id": str(business), "kind": "dealer", "state": state["value"], "revision": 3,
                "platform_onboarded": active, "authenticated_business": active,
            })
        return await original(method, path, **options)

    monkeypatch.setattr(identity, "request", request)
    return client, person, order_id, buyer, staff, {"organization_id": str(business)}, state


async def body(database_url, order_id, **more):
    order = (await run(database_url, "SELECT revision FROM l08_orders WHERE id=$1", UUID(order_id)))[0]
    return {
        "expected_revision": order["revision"], "actual_watch": "Steel watch, serial checked",
        "accessories": ["Box"], "condition": "As listed", "location": "Beirut shop",
        "occurred_at": (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat(), **more,
    }


def keyed(headers):
    return {**headers, "Idempotency-Key": str(uuid4())}


async def hand_over(client, database_url, order_id, staff, selected):
    sent = await client.post(f"/v1/order-handovers/{order_id}/handovers", params=selected, headers=keyed(staff),
                             json=await body(database_url, order_id))
    assert sent.status_code == 200, sent.text
    return datetime.now(timezone.utc)


@pytest.mark.asyncio
async def test_buyer_receipt_starts_the_full_window_once(shop, database_url, monkeypatch):
    client, person, order_id, buyer, staff, selected, state = await prepare(shop, database_url, monkeypatch)
    at = await hand_over(client, database_url, order_id, staff, selected)
    command = await body(database_url, order_id, matches="yes", occurred_at=at.isoformat())
    headers = keyed(buyer)
    first = await client.post(f"/v1/order-handovers/{order_id}/buyer-receipts", headers=headers, json=command)
    assert first.status_code == 200, first.text
    assert first.json()["state"] == "received"
    again = await client.post(f"/v1/order-handovers/{order_id}/buyer-receipts", headers=headers, json=command)
    assert again.json() == first.json()
    row = (await run(database_url, "SELECT * FROM l24_custody WHERE order_id=$1", UUID(order_id)))[0]
    assert row["closes_at"] - row["buyer_received_at"] == timedelta(hours=168)
    assert row["buyer_receipt_id"] == UUID(first.json()["handover_id"])
    assert len(await run(database_url, "SELECT 1 FROM l24_handovers WHERE order_id=$1", UUID(order_id))) == 2
    seen = await client.get(f"/v1/order-handovers/{order_id}", headers=buyer)
    assert (seen.status_code, seen.json()["state"]) == (200, "received")
    actors = await run(database_url,
                       "SELECT actor_key FROM l08_audit WHERE resource_id=$1 AND action IN"
                       " ('handover-to-buyer','buyer-receipt')", UUID(order_id))
    assert len(actors) == 2 and all(row["actor_key"].startswith("user:") for row in actors)
    # Recording a handover is no right to read finished orders.
    _, clerk = person(["business.stock.write"], UUID(selected["organization_id"]))
    assert (await client.get("/v1/order-handovers", params=selected, headers=clerk)).json()["items"] == []
    closed = await client.get(f"/v1/order-handovers/{order_id}", params=selected, headers=clerk)
    assert closed.status_code == 403, closed.text
    kept = await client.get(f"/v1/order-handovers/{order_id}", params=selected, headers=staff)
    assert (kept.status_code, kept.json()["state"]) == (200, "received"), kept.text
    state["value"] = "suspended"
    later = await client.post(f"/v1/order-handovers/{order_id}/buyer-receipts", headers=headers, json=command)
    assert later.json() == first.json(), later.text

    # A transfer waits for the end of this recorded window.
    window_closed = loaded("journal/movements.py").receipt_window_closed
    connection = await asyncpg.connect(database_url)
    try:
        assert await window_closed(connection, UUID(order_id)) is False
        await connection.execute(
            "UPDATE l24_custody SET buyer_received_at=clock_timestamp()-interval '169 hours',"
            "closes_at=clock_timestamp()-interval '1 hour' WHERE order_id=$1", UUID(order_id))
        assert await window_closed(connection, UUID(order_id)) is True
        await connection.execute(
            "UPDATE l24_custody SET state='held',problem='condition' WHERE order_id=$1", UUID(order_id))
        assert await window_closed(connection, UUID(order_id)) is False
        assert await window_closed(connection, uuid4()) is None
    finally:
        await connection.close()


@pytest.mark.asyncio
async def test_a_problem_is_held_and_is_not_a_receipt(shop, database_url, monkeypatch):
    client, _, order_id, buyer, staff, selected, state = await prepare(shop, database_url, monkeypatch)
    at = await hand_over(client, database_url, order_id, staff, selected)
    state["value"] = "suspended"
    unconfirmed = await client.post(
        f"/v1/order-handovers/{order_id}/buyer-receipts", headers=keyed(buyer),
        json=await body(database_url, order_id, matches="yes", occurred_at=at.isoformat()))
    assert unconfirmed.status_code == 409, unconfirmed.text
    problem = await client.post(
        f"/v1/order-handovers/{order_id}/buyer-receipts", headers=keyed(buyer),
        json=await body(database_url, order_id, matches="wrong_watch", occurred_at=at.isoformat()))
    assert problem.status_code == 200, problem.text
    row = (await run(database_url, "SELECT * FROM l24_custody WHERE order_id=$1", UUID(order_id)))[0]
    assert (row["state"], row["problem"], row["buyer_received_at"]) == ("held", "wrong_watch", None)


@pytest.mark.asyncio
async def test_wrong_people_and_unconfirmed_businesses_record_nothing(shop, database_url, monkeypatch):
    client, person, order_id, buyer, staff, selected, state = await prepare(shop, database_url, monkeypatch)
    path = f"/v1/order-handovers/{order_id}"
    _, other = person()
    early = await client.post(path + "/buyer-receipts", headers=keyed(buyer),
                              json=await body(database_url, order_id, matches="yes"))
    assert early.status_code == 409
    for headers, route, more in ((other, "/buyer-receipts", {"matches": "yes"}), (buyer, "/handovers", {})):
        refused = await client.post(path + route, headers=keyed(headers),
                                    json=await body(database_url, order_id, **more))
        assert refused.status_code == 403, refused.text
    assert (await client.get(path, headers=other)).status_code == 403
    state["value"] = "suspended"
    refused = await client.post(path + "/handovers", params=selected, headers=keyed(staff),
                                json=await body(database_url, order_id))
    assert refused.status_code == 409, refused.text
    assert not await run(database_url, "SELECT 1 FROM l24_handovers WHERE order_id=$1", UUID(order_id))


@pytest.mark.asyncio
async def test_expert_reads_show_only_the_open_assignment_and_the_experts_own_receipt(shop, database_url, monkeypatch):
    _, _, order_id, _, _, _, _ = await prepare(shop, database_url, monkeypatch)
    expert, assignment = uuid4(), uuid4()
    await run(database_url,
              "INSERT INTO l24_expert_assignments(id,order_id,expert_id,assigned_by) VALUES($1,$2,$3,$4)",
              assignment, UUID(order_id), expert, uuid4())
    connection = await asyncpg.connect(database_url)
    try:
        waiting = await reads.expert_custody(connection, assignment)
        assert (waiting["expert_id"], waiting["revision"], waiting["receipt_id"]) == (expert, 1, None)
        assert waiting["problem_open"] is False
        listed = await reads.expert_assignments(connection, expert)
        assert [(row["subject_id"], row["custody_state"]) for row in listed] == [(assignment, "awaiting_handover")]
        assert await reads.expert_assignments(connection, uuid4()) == []

        order = await connection.fetchrow(
            "SELECT o.watch_id,o.seller_id,w.revision FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id"
            " WHERE o.id=$1", UUID(order_id))
        receipt = uuid4()
        await connection.execute(
            """INSERT INTO l24_handovers(id,order_id,kind,assignment_id,watch_revision,actor_id,from_id,to_id,
            actual_watch,accessories,condition,location,occurred_at,revision)
            VALUES($1,$2,'expert_receipt',$3,$4,$5,$6,$5,'Steel watch','[]'::jsonb,'As listed','Beirut',
            clock_timestamp(),2)""",
            receipt, UUID(order_id), assignment, order["revision"], expert, order["seller_id"])
        await connection.execute(
            """INSERT INTO l24_custody(order_id,watch_id,route,state,holder_id,operator_id)
            VALUES($1,$2,'private','with_expert',$3,$4)""",
            UUID(order_id), order["watch_id"], expert, uuid4())
        signed = await reads.expert_custody(connection, assignment)
        assert (signed["receipt_id"], signed["recipient_id"], signed["holder_id"]) == (receipt, expert, expert)
        assert signed["watch_revision"] == order["revision"]
        assert (await reads.expert_assignments(connection, expert))[0]["custody_state"] == "with_expert"

        await connection.execute(
            "UPDATE l24_expert_assignments SET ended_at=clock_timestamp() WHERE id=$1", assignment)
        assert await reads.expert_custody(connection, assignment) is None
        assert await reads.expert_assignments(connection, expert) == []
    finally:
        await connection.close()


@pytest.mark.asyncio
async def test_a_cancellation_after_handover_needs_a_return_and_still_allows_a_problem(shop, database_url, monkeypatch):
    client, _, order_id, buyer, staff, selected, _ = await prepare(shop, database_url, monkeypatch)
    await keep_quote(database_url, order_id)
    at = await hand_over(client, database_url, order_id, staff, selected)
    order = (await run(database_url, "SELECT * FROM l08_orders WHERE id=$1", UUID(order_id)))[0]
    asked = await client.post("/v1/cancellations", headers=buyer, json={
        "schema_version": 1, "operation_id": str(uuid4()), "subject_id": order_id,
        "watch_id": str(order["watch_id"]), "organization_id": None,
        "expected_revision": order["revision"], "action": "request", "reason": "Changed my mind",
    })
    assert asked.status_code == 200, asked.text
    assert (asked.json()["state"], asked.json()["pending_reason"]) == ("pending", "return_pending")
    path = f"/v1/order-handovers/{order_id}/buyer-receipts"
    receipt = await client.post(path, headers=keyed(buyer),
                                json=await body(database_url, order_id, matches="yes", occurred_at=at.isoformat()))
    assert (receipt.status_code, "cancellation_hold" in receipt.text) == (409, True), receipt.text
    problem = await client.post(path, headers=keyed(buyer), json=await body(
        database_url, order_id, matches="wrong_watch", occurred_at=at.isoformat()))
    assert problem.json()["state"] == "held", problem.text


@pytest.mark.asyncio
async def test_no_handover_once_a_refund_is_under_way(shop, database_url, monkeypatch):
    client, _, order_id, _, staff, selected, _ = await prepare(shop, database_url, monkeypatch)
    await run(database_url,
              "INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)"
              " VALUES($1,$2,'refund','{}'::jsonb,'{}'::jsonb,125000,0,$3)", uuid4(), UUID(order_id), uuid4())
    refused = await client.post(f"/v1/order-handovers/{order_id}/handovers", params=selected, headers=keyed(staff),
                                json=await body(database_url, order_id))
    assert (refused.status_code, "payment_not_held" in refused.text) == (409, True), refused.text
    assert not await run(database_url, "SELECT 1 FROM l24_handovers WHERE order_id=$1", UUID(order_id))


@pytest.mark.asyncio
async def test_each_viewer_sees_their_paid_orders_and_only_what_they_can_record(shop, database_url, monkeypatch):
    client, person, reservation = shop
    business = uuid4()
    order_id, buyer = await reservation(business)
    await _journal.post_held_payment(database_url, order_id)
    selected = {"organization_id": str(business)}
    _, staff = person(["business.stock.write"], business)
    _, reader = person(["business.records.read"], business)
    path = f"/v1/order-handovers/{order_id}"

    mine = (await client.get("/v1/order-handovers", headers=buyer)).json()["items"]
    assert [(item["order_id"], item["buying"], item["state"]) for item in mine] == [
        (order_id, True, "awaiting_handover")]
    shops = (await client.get("/v1/order-handovers", params=selected, headers=reader)).json()["items"]
    assert [(item["order_id"], item["buying"]) for item in shops] == [(order_id, False)]
    assert (await client.get("/v1/order-handovers", headers=person()[1])).json()["items"] == []

    for headers, params, action in ((staff, selected, "handover"), (reader, selected, None), (buyer, {}, None)):
        seen = await client.get(path, params=params, headers=headers)
        assert seen.status_code == 200, seen.text
        assert (seen.json()["action"], seen.json()["paid"], seen.json()["hold"]) == (action, True, None)
    assert (await client.get(path, headers=person()[1])).status_code == 403

    await run(database_url,
              "INSERT INTO l13_cancellations(order_id,state,held_at) VALUES($1,'pending',clock_timestamp())",
              UUID(order_id))
    assert (await client.get(path, headers=buyer)).json()["hold"] == "cancellation_hold"
    held = (await client.get(path, params=selected, headers=staff)).json()
    assert (held["action"], held["hold"]) == (None, "cancellation_hold")
