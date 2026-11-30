"""A customer's cancellation releases only conclusively unpaid stock and otherwise holds the payout."""

import importlib.util
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import pytest

_spec = importlib.util.spec_from_file_location(
    "cancellation_order_setup",
    Path(__file__).resolve().parents[2] / "journal/tests/test_business_journal.py",
)
_journal = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_journal)
shop = _journal.shop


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


async def prepare(database_url, order_id, operator=None):
    await keep_quote(database_url, order_id)
    await run(database_url,
              "INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)"
              " ON CONFLICT(order_id) DO NOTHING", UUID(order_id), operator or uuid4())


async def command(database_url, order_id, action="request"):
    order = (await run(database_url, "SELECT * FROM l08_orders WHERE id=$1", UUID(order_id)))[0]
    return {
        "schema_version": 1, "operation_id": str(uuid4()), "subject_id": order_id,
        "watch_id": str(order["watch_id"]), "organization_id": None,
        "expected_revision": order["revision"], "action": action, "reason": "Changed my mind",
    }


async def pending_attempt(database_url, order_id):
    attempt = uuid4()
    await run(database_url,
              "INSERT INTO l13_payment_attempts"
              "(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,route,reference,state)"
              " SELECT $2::uuid,id,buyer_id,quote_id,1,currency,total_minor,'card',$3::text,'pending'"
              " FROM l08_orders WHERE id=$1",
              UUID(order_id), attempt, "SIM-" + str(attempt))
    return attempt


async def seen_by(client, headers, order_id, operation_id):
    answer = await client.get(f"/v1/cancellations/operations/{operation_id}",
                              params={"subject_id": order_id}, headers=headers)
    assert answer.status_code == 200, answer.text
    return answer.json()


@pytest.mark.asyncio
async def test_an_operator_release_reads_as_completed_even_after_a_late_payment(shop, database_url):
    client, person, reservation = shop
    order_id, buyer = await reservation(uuid4())
    operator, staff = person(roles=["operator"])
    await prepare(database_url, order_id, UUID(operator))
    attempt = await pending_attempt(database_url, order_id)
    asked = await command(database_url, order_id)
    held = await client.post("/v1/cancellations", json=asked, headers=buyer)
    # A payment still in flight is what is being waited for.
    assert (held.json()["state"], held.json()["pending_reason"]) == ("pending", "payment_review"), held.text

    await run(database_url, "UPDATE l13_payment_attempts SET state='declined' WHERE id=$1", attempt)
    waiting = await seen_by(client, buyer, order_id, asked["operation_id"])
    assert (waiting["state"], waiting["pending_reason"]) == ("pending", "decision_required")

    decision = await command(database_url, order_id, "accept")
    accepted = await client.post("/v1/cancellations", json=decision, headers=staff)
    assert (accepted.json()["state"], accepted.json()["completed"]) == ("accepted", True), accepted.text
    for late in (False, True):
        if late:
            await run(database_url, "UPDATE l13_payment_attempts SET state='confirmed' WHERE id=$1", attempt)
        value = await seen_by(client, buyer, order_id, asked["operation_id"])
        assert (value["state"], value["effect"], value["completed"]) == ("accepted", "release_commitment", True)
        assert (value["pending_reason"], value["next_actor"], value["next_review_at"]) == (None, None, None)
        replay = await client.post("/v1/cancellations", json=decision, headers=staff)
        assert replay.json() == accepted.json(), replay.text


@pytest.mark.asyncio
async def test_a_declined_request_leaves_nobody_waiting(shop, database_url):
    client, person, reservation = shop
    order_id, buyer = await reservation(uuid4())
    operator, staff = person(roles=["operator"])
    await prepare(database_url, order_id, UUID(operator))
    await _journal.post_held_payment(database_url, order_id)
    asked = await command(database_url, order_id)
    assert (await client.post("/v1/cancellations", json=asked, headers=buyer)).json()["state"] == "pending"
    declined = await client.post(
        "/v1/cancellations", json=await command(database_url, order_id, "decline"), headers=staff)
    assert declined.json()["state"] == "declined", declined.text
    value = await seen_by(client, buyer, order_id, asked["operation_id"])
    assert (value["state"], value["next_actor"], value["next_review_at"]) == ("declined", None, None)


@pytest.mark.asyncio
async def test_no_new_payment_starts_while_a_cancellation_is_open(shop, database_url, monkeypatch):
    monkeypatch.setenv("BT_SIMULATED_PAYMENT_SECRET", "synthetic-signing-secret-for-local-proofs-only")
    client, _, reservation = shop
    order_id, buyer = await reservation(uuid4())
    await prepare(database_url, order_id)
    await run(database_url,
              "UPDATE l08_orders SET state='awaiting_payment',notified_at=clock_timestamp(),"
              "deadline=clock_timestamp()+interval '1 hour' WHERE id=$1", UUID(order_id))
    page = f"/v1/orders/{order_id}/checkout"
    assert (await client.get(page, headers=buyer)).json()["payable"] is True
    await run(database_url,
              "INSERT INTO l13_cancellations(order_id,state,held_at) VALUES($1,'pending',clock_timestamp())",
              UUID(order_id))
    assert (await client.get(page, headers=buyer)).json()["payable"] is False
    order = (await run(database_url, "SELECT revision FROM l08_orders WHERE id=$1", UUID(order_id)))[0]
    started = await client.post(
        f"/v1/orders/{order_id}/payment-attempts",
        json={"expected_revision": order["revision"], "route": "card"},
        headers={**buyer, "Idempotency-Key": str(uuid4())})
    assert "cancellation_hold" in started.text, started.text
    assert not await run(database_url, "SELECT 1 FROM l13_payment_attempts WHERE order_id=$1", UUID(order_id))


@pytest.mark.asyncio
async def test_unpaid_request_releases_once_and_replays_the_same_answer(shop, database_url):
    client, _, reservation = shop
    order_id, buyer = await reservation(uuid4())
    await prepare(database_url, order_id)
    body = await command(database_url, order_id)
    first = await client.post("/v1/cancellations", json=body, headers=buyer)
    assert first.status_code == 200, first.text
    assert (first.json()["state"], first.json()["completed"]) == ("accepted", True)
    again = await client.post("/v1/cancellations", json=body, headers=buyer)
    assert again.json() == first.json()
    receipts = await run(database_url,
                         "SELECT origin FROM l13_unpaid_release_receipts WHERE order_id=$1", UUID(order_id))
    assert [row["origin"] for row in receipts] == ["cancellation"]
    watch = await run(database_url, "SELECT status,source_id FROM l08_watches WHERE id=$1", UUID(body["watch_id"]))
    assert tuple(watch[0]) == ("available", None)


@pytest.mark.asyncio
@pytest.mark.parametrize(("received", "reason"), [(False, "decision_required"), (True, "return_pending")])
async def test_paid_request_is_held_and_only_an_operator_may_decide(shop, database_url, received, reason):
    client, person, reservation = shop
    order_id, buyer = await reservation(uuid4())
    operator, staff = person()
    await prepare(database_url, order_id, UUID(operator))
    await _journal.post_held_payment(database_url, order_id)
    if received:
        await run(database_url,
                  "INSERT INTO l08_audit(resource_id,actor_key,action,reason,revision)"
                  " VALUES($1,'test','pre-release-intake','Received',1)", UUID(order_id))
    held = await client.post("/v1/cancellations", json=await command(database_url, order_id), headers=buyer)
    assert held.status_code == 200, held.text
    assert (held.json()["state"], held.json()["pending_reason"]) == ("pending", reason)
    assert (held.json()["next_actor"], held.json()["refundable_minor"]) == (operator, 0)
    state = await run(database_url, "SELECT state FROM l13_cancellations WHERE order_id=$1", UUID(order_id))
    assert state[0]["state"] == "pending"
    watch = await run(database_url, "SELECT status FROM l08_watches WHERE source_id=$1", UUID(order_id))
    assert watch[0]["status"] == "reserved"

    # The assignment alone is not enough without the operator role, and nobody else may act.
    for headers in (buyer, staff, person()[1]):
        refused = await client.post(
            "/v1/cancellations", json=await command(database_url, order_id, "decline"), headers=headers)
        assert refused.status_code == 403, refused.text


@pytest.mark.asyncio
async def test_a_request_without_a_recorded_assignment_stays_unavailable(shop, database_url):
    client, _, reservation = shop
    order_id, buyer = await reservation(uuid4())
    await keep_quote(database_url, order_id)
    await run(database_url, "DELETE FROM l13_payment_recovery_assignments WHERE order_id=$1", UUID(order_id))
    answer = await client.post("/v1/cancellations", json=await command(database_url, order_id), headers=buyer)
    assert answer.status_code == 503
    assert not await run(database_url, "SELECT 1 FROM l13_cancellations WHERE order_id=$1", UUID(order_id))


@pytest.mark.asyncio
async def test_the_buyer_sees_an_accepted_request_without_a_completed_refund(shop, database_url):
    client, _, reservation = shop
    order_id, buyer = await reservation(uuid4())
    await prepare(database_url, order_id)
    await _journal.post_held_payment(database_url, order_id)
    body = await command(database_url, order_id)
    held = await client.post("/v1/cancellations", json=body, headers=buyer)
    assert held.json()["state"] == "pending", held.text
    await run(database_url, "UPDATE l13_cancellations SET state='accepted' WHERE order_id=$1", UUID(order_id))
    seen = await client.get(f"/v1/cancellations/operations/{body['operation_id']}",
                            params={"subject_id": order_id}, headers=buyer)
    assert seen.status_code == 200, seen.text
    value = seen.json()
    assert (value["state"], value["pending_reason"], value["completed"]) == ("accepted", "refund_review", False)
    assert value["refundable_minor"] == 120000


@pytest.mark.asyncio
async def test_a_reservation_that_ended_first_is_not_shown_as_cancelled_by_the_request(shop, database_url):
    client, person, reservation = shop
    order_id, buyer = await reservation(uuid4())
    operator, staff = person(roles=["operator"])
    await prepare(database_url, order_id, UUID(operator))
    attempt = await pending_attempt(database_url, order_id)
    body = await command(database_url, order_id)
    held = await client.post("/v1/cancellations", json=body, headers=buyer)
    assert held.json()["state"] == "pending", held.text
    await run(database_url, "UPDATE l13_payment_attempts SET state='declined' WHERE id=$1", attempt)
    await run(database_url, "UPDATE l08_orders SET state='expired_released' WHERE id=$1", UUID(order_id))
    seen = await client.get(f"/v1/cancellations/operations/{body['operation_id']}",
                            params={"subject_id": order_id}, headers=buyer)
    assert seen.status_code == 200, seen.text
    value = seen.json()
    assert (value["state"], value["pending_reason"], value["completed"]) == ("denied", "reservation_ended", False)
    assert (value["next_actor"], value["next_review_at"]) == (None, None)
    late = await client.post(
        "/v1/cancellations", json=await command(database_url, order_id, "decline"), headers=staff)
    assert late.status_code == 409, late.text


@pytest.mark.asyncio
async def test_a_refunded_cancellation_reads_as_refunded(shop, database_url, monkeypatch):
    monkeypatch.setenv("BT_SIMULATED_PAYMENT_SECRET", "test-only-simulated-payment-signing-value")
    client, person, reservation = shop
    order_id, buyer = await reservation(uuid4())
    operator, staff = person(roles=["operator"])
    await run(database_url,
              "INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)"
              " ON CONFLICT(order_id) DO UPDATE SET operator_id=EXCLUDED.operator_id",
              UUID(order_id), UUID(operator))
    await run(database_url,
              "INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)"
              " SELECT id,quote_id,1,1,'dealer',$2::jsonb FROM l08_orders WHERE id=$1",
              UUID(order_id),
              '{"currency":"USD","price_minor":120000,"buyer_fee_minor":3600,"seller_commission_minor":6000,'
              '"seller_net_minor":114000,"shipping_minor":1400,"tax_minor":0,"payable_minor":125000}')
    await _journal.post_held_payment(database_url, order_id)
    body = await command(database_url, order_id)
    held = await client.post("/v1/cancellations", json=body, headers=buyer)
    assert held.json()["state"] == "pending", held.text
    assert (await client.get("/v1/refunds", headers=staff)).json()["due"] == []
    accepted = await client.post(
        "/v1/cancellations", json=await command(database_url, order_id, "accept"), headers=staff)
    assert (accepted.status_code, accepted.json()["state"]) == (200, "accepted"), accepted.text

    due = (await client.get("/v1/refunds", headers=staff)).json()["due"]
    assert [(item["order_id"], item["reason"], item["amount_minor"]) for item in due] == [
        (order_id, "cancelled", 120000)]
    done = await client.post(f"/v1/refunds/{order_id}", json={"expected_revision": due[0]["order_revision"]},
                             headers=staff | {"Idempotency-Key": str(uuid4())})
    assert done.status_code == 200, done.text
    value = await seen_by(client, buyer, order_id, body["operation_id"])
    assert (value["state"], value["pending_reason"], value["completed"]) == ("accepted", "refund_recorded", False)
    assert value["refundable_minor"] == 0
    # A later conflicting payment result puts the money back under review.
    await run(database_url,
              "INSERT INTO l13_money_reconciliations(event_id,attempt_id,order_id,buyer_contact_id,next_actor,next_action)"
              " SELECT $2,id,order_id,buyer_id,$3,'reconcile_original_payment' FROM l13_payment_attempts"
              " WHERE order_id=$1 LIMIT 1", UUID(order_id), uuid4(), UUID(operator))
    value = await seen_by(client, buyer, order_id, body["operation_id"])
    assert (value["pending_reason"], value["completed"]) == ("refund_review", False), value
