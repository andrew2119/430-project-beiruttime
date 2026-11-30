"""A return is asked by the buyer, decided by the assigned operator and received back by the business."""

import importlib.util
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

import pytest

# The paid, handed-over order comes from the custody tests, which own that setup.
_spec = importlib.util.spec_from_file_location(
    "return_handover_setup",
    Path(__file__).resolve().parents[2] / "custody/tests/test_handover_record.py",
)
_custody = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_custody)
shop = _custody.shop
run, prepare, body, keyed, hand_over = (
    _custody.run, _custody.prepare, _custody.body, _custody.keyed, _custody.hand_over)


async def sent_out(shop, database_url, monkeypatch, accessories=("Box",)):
    """A paid watch with the buyer, and the operator assigned to the order."""
    client, person, order_id, buyer, staff, selected, state = await prepare(shop, database_url, monkeypatch)
    sent = await client.post(f"/v1/order-handovers/{order_id}/handovers", params=selected, headers=keyed(staff),
                             json=await body(database_url, order_id, accessories=list(accessories)))
    assert sent.status_code == 200, sent.text
    identity, operator = person(roles=["buyer", "operator"])
    await run(database_url, "UPDATE l13_payment_recovery_assignments SET operator_id=$2 WHERE order_id=$1",
              UUID(order_id), UUID(identity))
    return client, person, order_id, buyer, staff, selected, operator


async def reasoned(database_url, order_id, reason="The strap does not fit", **more):
    order = (await run(database_url, "SELECT revision FROM l08_orders WHERE id=$1", UUID(order_id)))[0]
    return {"expected_revision": order["revision"], "reason": reason, **more}


async def post(client, database_url, order_id, step, headers, payload, params=None):
    return await client.post(f"/v1/order-returns/{order_id}/{step}", params=params or {},
                             headers=keyed(headers), json=payload)


async def intake(database_url, order_id, **more):
    return await body(database_url, order_id, matches="yes",
                      occurred_at=datetime.now(timezone.utc).isoformat(), **more)


@pytest.mark.asyncio
async def test_a_permitted_return_is_received_back_and_holds_the_seller_payment(shop, database_url, monkeypatch):
    client, person, order_id, buyer, staff, selected, operator = await sent_out(
        shop, database_url, monkeypatch, accessories=("Box", "Box"))
    path = f"/v1/order-returns/{order_id}"
    before = (await client.get(path, headers=buyer)).json()
    assert (before["state"], before["action"], before["reason"]) == ("none", "request", None)

    asked = await post(client, database_url, order_id, "requests", buyer, await reasoned(database_url, order_id))
    assert (asked.status_code, asked.json()["state"]) == (200, "requested"), asked.text
    again = await post(client, database_url, order_id, "requests", buyer, await reasoned(database_url, order_id))
    assert (again.status_code, "return_recorded" in again.text) == (409, True), again.text

    waiting = (await client.get(path, headers=operator)).json()
    assert (waiting["action"], waiting["reviewing"], waiting["reason"]) == (
        "decide", True, "The strap does not fit")
    listed = (await client.get("/v1/order-returns", headers=operator)).json()["items"]
    assert [(item["order_id"], item["buying"], item["state"]) for item in listed] == [
        (order_id, False, "requested")]
    shops = (await client.get(path, params=selected, headers=staff)).json()
    assert (shops["action"], shops["reason"]) == (None, None)

    permitted = await post(client, database_url, order_id, "decisions", operator,
                           await reasoned(database_url, order_id, "Within the agreed terms", outcome="permit"))
    assert permitted.json()["state"] == "permitted", permitted.text
    open_for_shop = (await client.get(path, params=selected, headers=staff)).json()
    assert (open_for_shop["action"], open_for_shop["sent_accessories"]) == ("receive", ["Box", "Box"])

    # Nothing is paid to the seller while the return is open.
    _, records = person(["business.records.read"], UUID(selected["organization_id"]))
    positions = (await client.get("/v1/payouts", params=selected, headers=records)).json()["items"]
    assert [item["state"] for item in positions] == ["on_hold"]

    business = UUID(selected["organization_id"])
    _, first_clerk = person(["business.stock.write"], business)
    short = await post(client, database_url, order_id, "receipts", first_clerk,
                       await intake(database_url, order_id, accessories=["Box"]), selected)
    assert short.json()["state"] == "unresolved", short.text
    assert (await client.get(path, headers=buyer)).json()["problem"] == "missing_accessories"
    _, clerk = person(["business.stock.write"], business)
    _, other_clerk = person(["business.stock.write"], business)
    waiting_for_shop = (await client.get("/v1/order-returns", params=selected, headers=other_clerk)).json()
    assert [item["order_id"] for item in waiting_for_shop["items"]] == [order_id]
    complete = await post(client, database_url, order_id, "receipts", clerk,
                          await intake(database_url, order_id, accessories=["Box", "Box"]), selected)
    assert complete.json()["state"] == "received", complete.text
    # Receiving is no right to read finished returns, beyond the one this person recorded.
    assert (await client.get(path, params=selected, headers=clerk)).status_code == 200
    assert (await client.get(path, params=selected, headers=other_clerk)).status_code == 403
    # The earlier incomplete receipt does not open another person's completion.
    assert (await client.get(path, params=selected, headers=first_clerk)).status_code == 403
    assert (await client.get("/v1/order-returns", params=selected, headers=other_clerk)).json()["items"] == []

    custody = (await run(database_url, "SELECT * FROM l24_custody WHERE order_id=$1", UUID(order_id)))[0]
    order = (await run(database_url, "SELECT * FROM l08_orders WHERE id=$1", UUID(order_id)))[0]
    assert (custody["state"], custody["holder_id"], order["state"]) == ("returned", order["seller_id"], "paid_held")
    times = await run(database_url, "SELECT occurred_at FROM l19_return_receipts WHERE order_id=$1"
                      " ORDER BY revision", UUID(order_id))
    assert times[0]["occurred_at"] <= times[1]["occurred_at"]
    done = (await client.get(path, headers=buyer)).json()
    assert (done["state"], done["action"], done["refund"], done["problem"]) == ("received", None, None, None)
    assert done["received_at"]
    # No money moved.
    assert not await run(database_url, "SELECT 1 FROM l13_money_operations WHERE order_id=$1", UUID(order_id))
    actions = await run(database_url, "SELECT action FROM l08_audit WHERE resource_id=$1 AND action LIKE 'return-%'",
                        UUID(order_id))
    assert sorted(row["action"] for row in actions) == [
        "return-permitted", "return-received", "return-requested", "return-unresolved"]


@pytest.mark.asyncio
async def test_only_the_buyer_asks_and_only_the_assigned_operator_decides(shop, database_url, monkeypatch):
    client, person, order_id, buyer, staff, selected, operator = await sent_out(shop, database_url, monkeypatch)
    _, stranger = person()
    _, other_operator = person(roles=["buyer", "operator"])
    for headers in (stranger, operator):
        refused = await post(client, database_url, order_id, "requests", headers,
                             await reasoned(database_url, order_id))
        assert refused.status_code == 403, refused.text
    assert (await client.get(f"/v1/order-returns/{order_id}", headers=stranger)).status_code == 403
    asked = await post(client, database_url, order_id, "requests", buyer, await reasoned(database_url, order_id))
    assert asked.status_code == 200, asked.text
    for headers in (buyer, stranger, other_operator):
        refused = await post(client, database_url, order_id, "decisions", headers,
                             await reasoned(database_url, order_id, outcome="permit"))
        assert refused.status_code == 403, refused.text
    early = await post(client, database_url, order_id, "receipts", staff,
                       await intake(database_url, order_id), selected)
    assert (early.status_code, "return_not_expected" in early.text) == (409, True), early.text
    declined = await post(client, database_url, order_id, "decisions", operator,
                          await reasoned(database_url, order_id, "Outside the agreed terms", outcome="decline"))
    assert declined.json()["state"] == "declined", declined.text
    seen = (await client.get(f"/v1/order-returns/{order_id}", headers=buyer)).json()
    assert (seen["decision_reason"], seen["action"]) == ("Outside the agreed terms", None)
    assert (await client.get("/v1/order-returns", headers=stranger)).json()["items"] == []


@pytest.mark.asyncio
async def test_no_return_before_handover_or_once_a_refund_is_under_way(shop, database_url, monkeypatch):
    client, _, order_id, buyer, staff, selected, _ = await prepare(shop, database_url, monkeypatch)
    early = await post(client, database_url, order_id, "requests", buyer, await reasoned(database_url, order_id))
    assert (early.status_code, "return_unavailable" in early.text) == (409, True), early.text
    await hand_over(client, database_url, order_id, staff, selected)
    await run(database_url,
              "INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)"
              " VALUES($1,$2,'refund','{}'::jsonb,'{}'::jsonb,125000,0,$3)", uuid4(), UUID(order_id), uuid4())
    refused = await post(client, database_url, order_id, "requests", buyer, await reasoned(database_url, order_id))
    assert (refused.status_code, "payment_not_held" in refused.text) == (409, True), refused.text
    assert not await run(database_url, "SELECT 1 FROM l19_returns WHERE order_id=$1", UUID(order_id))


async def keep_money(database_url, order_id):
    """The accepted price lines of the paid demo order: price, buyer fee and delivery."""
    await run(
        database_url,
        "INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)"
        " SELECT id,quote_id,1,1,'dealer',$2::jsonb FROM l08_orders WHERE id=$1",
        UUID(order_id),
        '{"currency":"USD","price_minor":120000,"buyer_fee_minor":3600,"seller_commission_minor":6000,'
        '"seller_net_minor":114000,"shipping_minor":1400,"tax_minor":0,"payable_minor":125000}',
    )


async def revision_of(database_url, order_id):
    return (await run(database_url, "SELECT revision FROM l08_orders WHERE id=$1", UUID(order_id)))[0]["revision"]


@pytest.mark.asyncio
async def test_the_assigned_person_refunds_a_received_return_once(shop, database_url, monkeypatch):
    monkeypatch.setenv("BT_SIMULATED_PAYMENT_SECRET", "test-only-simulated-payment-signing-value")
    client, person, order_id, buyer, staff, selected, operator = await sent_out(shop, database_url, monkeypatch)
    await keep_money(database_url, order_id)
    reviewer = str((await run(database_url, "SELECT operator_id FROM l13_payment_recovery_assignments"
                              " WHERE order_id=$1", UUID(order_id)))[0]["operator_id"])
    asked = await post(client, database_url, order_id, "requests", buyer, await reasoned(database_url, order_id))
    assert asked.status_code == 200, asked.text
    permitted = await post(client, database_url, order_id, "decisions", operator,
                           await reasoned(database_url, order_id, "Send it back", outcome="permit"))
    assert permitted.status_code == 200, permitted.text

    path = f"/v1/refunds/{order_id}"
    # A permitted return that has not arrived is not due.
    assert (await client.get("/v1/refunds", headers=operator)).json()["due"] == []
    early = await client.post(path, headers=keyed(operator),
                              json={"expected_revision": await revision_of(database_url, order_id)})
    assert early.status_code == 409 and early.json()["error"]["code"] == "refund_not_due", early.text

    received = await post(client, database_url, order_id, "receipts", staff,
                          await intake(database_url, order_id), selected)
    assert received.status_code == 200, received.text
    due = (await client.get("/v1/refunds", headers=operator)).json()["due"]
    assert [(item["order_id"], item["reason"], item["amount_minor"]) for item in due] == [
        (order_id, "returned", 120000)]

    # Neither the buyer, the shop nor another team member can see or make it.
    assert (await client.get("/v1/refunds", headers=buyer)).json()["due"] == []
    _, stranger = person(roles=["buyer", "operator"])
    assert (await client.get("/v1/refunds", headers=stranger)).json()["due"] == []
    body = {"expected_revision": due[0]["order_revision"]}
    # A member of the selling business never refunds its sale, even acting personally.
    identity, member = person(["business.records.read"], UUID(selected["organization_id"]), ["buyer", "operator"])
    await run(database_url, "UPDATE l13_payment_recovery_assignments SET operator_id=$2 WHERE order_id=$1",
              UUID(order_id), UUID(identity))
    assert (await client.get("/v1/refunds", headers=member)).json()["due"] == []
    assert (await client.post(path, headers=keyed(member), json=body)).status_code == 403
    await run(database_url, "UPDATE l13_payment_recovery_assignments SET operator_id=$2 WHERE order_id=$1",
              UUID(order_id), UUID(reviewer))
    for other in (buyer, staff, stranger):
        refused = await client.post(path, headers=keyed(other), json=body)
        assert refused.status_code == 403, refused.text

    headers = keyed(operator)
    done = await client.post(path, headers=headers, json=body)
    assert done.status_code == 200, done.text
    assert done.json()["state"] == "confirmed"
    again = await client.post(path, headers=headers, json=body)
    assert again.status_code == 200 and again.json() == done.json(), again.text
    second = await client.post(path, headers=keyed(operator),
                               json={"expected_revision": await revision_of(database_url, order_id)})
    assert second.status_code == 409 and second.json()["error"]["code"] == "refund_not_due", second.text

    mine = (await client.get("/v1/refunds", headers=buyer)).json()["items"]
    assert [(item["order_id"], item["state"], item["amount_minor"]) for item in mine] == [
        (order_id, "confirmed", 120000)]
    assert (await client.get("/v1/refunds", headers=operator)).json()["due"] == []
    money = await run(
        database_url,
        "SELECT e.account,e.amount_minor FROM l13_journal_entries e JOIN l13_journal_postings p ON p.id=e.group_id"
        " WHERE p.order_id=$1 AND p.movement_id IS NOT NULL ORDER BY e.account", UUID(order_id))
    assert [(row["account"], row["amount_minor"]) for row in money] == [
        ("buyer_held", 123600), ("fee_income", -3600), ("simulated_clearing", -120000)]
    record = await client.get(f"/v1/orders/{order_id}/record", headers=buyer)
    assert record.status_code == 200, record.text
    shown = record.json()
    assert (shown["receipt"]["refunded_minor"], shown["receipt"]["net_minor"]) == (120000, 5000), record.text
    assert (shown["money_status"], shown["next_step"]) == ("refunded", "review_after_refund"), record.text
    assert "refunded" in [milestone["kind"] for milestone in shown["milestones"]], record.text
