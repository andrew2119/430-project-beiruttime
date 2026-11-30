"""A private watch goes seller, assigned expert, buyer; each step only by its own person and on a current pass."""

import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from bt_bulkheads import DependencyClient

_spec = importlib.util.spec_from_file_location(
    "private_custody_setup", Path(__file__).resolve().parent / "test_handover_record.py")
record = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(record)
shop = record.shop
run, body, keyed, loaded = record.run, record.body, record.keyed, record.loaded
PERFORM = "private-inspection.perform"


async def private_sale(shop, database_url, monkeypatch):
    """A paid private sale with one open expert assignment and a Trust that answers what the test sets."""
    client, person, order_id, buyer, _, _, _ = await record.prepare(shop, database_url, monkeypatch)
    await run(database_url, "UPDATE l08_orders SET organization_id=NULL WHERE id=$1", UUID(order_id))
    expert_id, expert = person(roles=["operator"])
    stranger_id, stranger = person(roles=["operator"])
    experts = {expert_id, stranger_id}
    identity = client._transport.app.state.allocation_clients["identity"]
    answered = identity.request

    async def request(method, path, **options):
        answer = await answered(method, path, **options)
        try:
            value = answer.json() if answer.status_code == 200 else None
        except ValueError:
            value = None
        if isinstance(value, dict) and (value.get("actor") or {}).get("subject_id") in experts:
            return httpx.Response(200, json={**value, "permissions": [PERFORM]})
        return answer

    monkeypatch.setattr(identity, "request", request)
    assignment = uuid4()
    await run(database_url,
              "INSERT INTO l24_expert_assignments(id,order_id,expert_id,assigned_by) VALUES($1,$2,$3,$4)",
              assignment, UUID(order_id), UUID(expert_id), uuid4())
    trust = {"result": None}

    def answer(request):
        if request.url.path != f"/internal/v1/private-inspections/{assignment}/result" or trust["result"] is None:
            return httpx.Response(404, json={"error": {"code": "not_found"}})
        return httpx.Response(200, json=trust["result"])

    app = client._transport.app
    app.state.custody_trust = DependencyClient("trust", "http://trust", transport=httpx.MockTransport(answer))
    monkeypatch.setattr(loaded("custody/handover_routes.py"), "delivery_headers",
                        lambda destination: {"Authorization": "Bearer service"})
    return client, order_id, buyer, (expert_id, expert), stranger, assignment, trust


async def passed(database_url, order_id, assignment, expert_id, /, **more):
    """What Trust returns for a current pass on this assignment and the expert's own receipt."""
    receipt = (await run(database_url,
                         "SELECT id FROM l24_handovers WHERE assignment_id=$1 AND kind='expert_receipt'",
                         assignment))[0]["id"]
    watch = (await run(database_url,
                       "SELECT w.id,w.revision FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id"
                       " WHERE o.id=$1", UUID(order_id)))[0]
    now = datetime.now(timezone.utc)
    return {
        "schema_version": "private-inspection-result.v1", "subject_id": str(assignment), "order_id": order_id,
        "watch_id": str(watch["id"]), "watch_revision": watch["revision"], "assignment_revision": 1,
        "expert_id": expert_id, "custody_receipt_id": str(receipt), "result": "passed", "revision": 1,
        "recorded_at": now.isoformat(), "valid_until": (now + timedelta(minutes=2)).isoformat(), **more,
    }


async def custody(database_url, order_id):
    return (await run(database_url, "SELECT * FROM l24_custody WHERE order_id=$1", UUID(order_id)))[0]


@pytest.mark.asyncio
async def test_private_watch_goes_seller_expert_buyer_on_a_current_pass(shop, database_url, monkeypatch):
    client, order_id, buyer, (expert_id, expert), stranger, assignment, trust = await private_sale(
        shop, database_url, monkeypatch)
    path = f"/v1/order-handovers/{order_id}"

    seen = await client.get(path, headers=expert)
    assert seen.status_code == 200, seen.text
    assert (seen.json()["action"], seen.json()["assignment_id"]) == ("expert_receipt", str(assignment))
    assert (await client.get(path, headers=stranger)).status_code == 403
    assert (await client.get(path, headers=buyer)).json()["assignment_id"] is None

    sign = await body(database_url, order_id, matches="yes", assignment_id=str(assignment))
    for headers in (stranger, buyer):
        refused = await client.post(path + "/expert-receipts", headers=keyed(headers), json=sign)
        assert refused.status_code == 403, refused.text
    headers = keyed(expert)
    received = await client.post(path + "/expert-receipts", headers=headers, json=sign)
    assert (received.status_code, received.json()["state"]) == (200, "with_expert"), received.text
    again = await client.post(path + "/expert-receipts", headers=headers, json=sign)
    assert again.json() == received.json()
    row = await custody(database_url, order_id)
    assert (row["route"], row["state"], row["holder_id"]) == ("private", "with_expert", UUID(expert_id))
    assert (await client.get(path, headers=expert)).json()["action"] == "expert_handover"
    assert (await client.get(path, headers=buyer)).json()["action"] is None

    # No pass yet, so the watch stays with the expert.
    hand = await body(database_url, order_id, assignment_id=str(assignment))
    early = await client.post(path + "/expert-handovers", headers=keyed(expert), json=hand)
    assert (early.status_code, "inspection_required" in early.text) == (409, True), early.text
    trust["result"] = await passed(database_url, order_id, assignment, expert_id)
    hand = await body(database_url, order_id, assignment_id=str(assignment))
    refused = await client.post(path + "/expert-handovers", headers=keyed(stranger), json=hand)
    assert refused.status_code == 403, refused.text
    handed = await client.post(path + "/expert-handovers", headers=keyed(expert), json=hand)
    assert (handed.status_code, handed.json()["state"]) == (200, "handed_to_buyer"), handed.text
    at = datetime.now(timezone.utc)
    row = await custody(database_url, order_id)
    assert (row["state"], row["holder_id"]) == ("handed_to_buyer", UUID(expert_id))
    assert (await client.get(path, headers=buyer)).json()["action"] == "receipt"
    assert (await client.get(path, headers=expert)).json()["action"] is None

    # A pass that is no longer current is no receipt.
    trust["result"] = {**trust["result"], "result": "failed"}
    confirm = await body(database_url, order_id, matches="yes", occurred_at=at.isoformat())
    lapsed = await client.post(path + "/buyer-receipts", headers=keyed(buyer), json=confirm)
    assert (lapsed.status_code, "inspection_required" in lapsed.text) == (409, True), lapsed.text
    trust["result"] = await passed(database_url, order_id, assignment, expert_id)
    confirm = await body(database_url, order_id, matches="yes", occurred_at=at.isoformat())
    done = await client.post(path + "/buyer-receipts", headers=keyed(buyer), json=confirm)
    assert (done.status_code, done.json()["state"]) == (200, "received"), done.text
    row = await custody(database_url, order_id)
    assert (row["state"], row["holder_id"]) == ("received", UUID(buyer["Authorization"].split()[1]))
    assert row["closes_at"] - row["buyer_received_at"] == timedelta(hours=72)
    kinds = await run(database_url, "SELECT kind,actor_id,from_id,to_id FROM l24_handovers WHERE order_id=$1"
                      " ORDER BY revision", UUID(order_id))
    assert [item["kind"] for item in kinds] == ["expert_receipt", "to_buyer", "buyer_receipt"]
    assert kinds[1]["from_id"] == kinds[1]["actor_id"] == UUID(expert_id)
    assert not await run(database_url, "SELECT 1 FROM l24_business_assurance WHERE order_id=$1", UUID(order_id))


@pytest.mark.asyncio
async def test_expert_problem_holds_the_watch_and_records_no_receipt(shop, database_url, monkeypatch):
    client, order_id, _, (_, expert), _, assignment, _ = await private_sale(shop, database_url, monkeypatch)
    path = f"/v1/order-handovers/{order_id}/expert-receipts"
    problem = await client.post(path, headers=keyed(expert), json=await body(
        database_url, order_id, matches="wrong_watch", assignment_id=str(assignment)))
    assert (problem.status_code, problem.json()["state"]) == (200, "held"), problem.text
    row = await custody(database_url, order_id)
    assert (row["state"], row["problem"]) == ("held", "wrong_watch")
    assert not await run(database_url, "SELECT 1 FROM l24_handovers WHERE kind='expert_receipt' AND order_id=$1",
                         UUID(order_id))
    repeat = await client.post(path, headers=keyed(expert), json=await body(
        database_url, order_id, matches="yes", assignment_id=str(assignment)))
    assert (repeat.status_code, "handover_recorded" in repeat.text) == (409, True), repeat.text


@pytest.mark.asyncio
async def test_a_pass_for_another_receipt_or_past_its_time_moves_nothing(shop, database_url, monkeypatch):
    client, order_id, _, (expert_id, expert), _, assignment, trust = await private_sale(
        shop, database_url, monkeypatch)
    path = f"/v1/order-handovers/{order_id}"
    received = await client.post(path + "/expert-receipts", headers=keyed(expert), json=await body(
        database_url, order_id, matches="yes", assignment_id=str(assignment)))
    assert received.status_code == 200, received.text
    past = (datetime.now(timezone.utc) - timedelta(seconds=5)).isoformat()
    for more in ({"custody_receipt_id": str(uuid4())}, {"valid_until": past}, {"assignment_revision": 2},
                 {"expert_id": str(uuid4())}):
        trust["result"] = await passed(database_url, order_id, assignment, expert_id, **more)
        refused = await client.post(path + "/expert-handovers", headers=keyed(expert), json=await body(
            database_url, order_id, assignment_id=str(assignment)))
        assert (refused.status_code, "inspection_required" in refused.text) == (409, True), (more, refused.text)
    wrong = await client.post(path + "/expert-handovers", headers=keyed(expert), json=await body(
        database_url, order_id, assignment_id=str(uuid4())))
    assert wrong.status_code == 409, wrong.text
    assert (await custody(database_url, order_id))["state"] == "with_expert"
