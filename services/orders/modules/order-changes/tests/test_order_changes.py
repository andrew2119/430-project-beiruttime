"""A buyer asks for a change on a paid order; only the business that took it answers, once."""

import importlib.util
from pathlib import Path
from uuid import uuid4

import asyncpg
import pytest

# The reservation flow belongs to allocation and the simulated held payment to the journal.
_spec = importlib.util.spec_from_file_location(
    "order_change_journal_shop",
    Path(__file__).resolve().parents[2] / "journal/tests/test_business_journal.py",
)
_journal = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_journal)
shop = _journal.shop
post_held_payment = _journal.post_held_payment

ASK = "Please use the blue strap instead of the black one."


def changes(order_id):
    return "/v1/orders/" + order_id + "/changes"


def once(headers):
    return {**headers, "Idempotency-Key": str(uuid4())}


@pytest.mark.asyncio
async def test_a_buyer_asks_and_the_business_answers_once(shop, database_url):
    client, person, reservation = shop
    business = uuid4()
    selected = {"organization_id": str(business)}
    order_id, buyer = await reservation(business)
    _, staff = person(["business.records.read", "business.jobs.write"], business)

    unpaid = await client.get(changes(order_id), headers=buyer)
    assert unpaid.status_code == 200, unpaid.text
    assert unpaid.json()["can_ask"] is False
    refused = await client.post(changes(order_id), json={"request": ASK}, headers=once(buyer))
    assert refused.status_code == 409, refused.text

    await post_held_payment(database_url, order_id)
    assert (await client.get(changes(order_id), headers=buyer)).json()["can_ask"] is True
    key = once(buyer)
    asked = await client.post(changes(order_id), json={"request": "  " + ASK + " "}, headers=key)
    assert asked.status_code == 200, asked.text
    again = await client.post(changes(order_id), json={"request": "  " + ASK + " "}, headers=key)
    assert again.json()["change_id"] == asked.json()["change_id"]
    second = await client.post(changes(order_id), json={"request": "One more change please."}, headers=once(buyer))
    assert second.status_code == 409, second.text

    mine = (await client.get(changes(order_id), headers=buyer)).json()
    assert (mine["role"], mine["can_ask"], mine["can_answer"]) == ("buyer", False, False)
    assert [(entry["state"], entry["request"]) for entry in mine["items"]] == [("asked", ASK)]
    queue = (await client.get("/v1/order-changes", params=selected, headers=staff)).json()
    assert [(entry["order_id"], entry["can_answer"], entry["can_accept"]) for entry in queue["items"]] == [
        (order_id, True, True)
    ]
    assert queue["items"][0]["listing_id"]

    answer = "/v1/order-changes/" + asked.json()["change_id"] + "/answer"
    own = await client.post(answer, json={"answer": "accepted"}, headers=once(buyer))
    assert own.status_code == 403, own.text
    done = await client.post(
        answer, params=selected, json={"answer": "accepted", "reply": "Blue strap it is."}, headers=once(staff)
    )
    assert done.status_code == 200, done.text
    twice = await client.post(answer, params=selected, json={"answer": "declined"}, headers=once(staff))
    assert twice.status_code == 409, twice.text

    after = (await client.get(changes(order_id), headers=buyer)).json()
    assert after["can_ask"] is True
    assert [(entry["state"], entry["reply"]) for entry in after["items"]] == [("accepted", "Blue strap it is.")]
    assert after["items"][0]["answered_at"]
    connection = await asyncpg.connect(database_url)
    try:
        order = await connection.fetchrow("SELECT state,total_minor FROM l08_orders WHERE id=$1::text::uuid", order_id)
    finally:
        await connection.close()
    assert (order["state"], order["total_minor"]) == ("paid_held", 125000)


@pytest.mark.asyncio
async def test_other_people_and_other_businesses_stay_out(shop, database_url):
    client, person, reservation = shop
    business, other = uuid4(), uuid4()
    order_id, buyer = await reservation(business)
    await post_held_payment(database_url, order_id)
    asked = await client.post(changes(order_id), json={"request": ASK}, headers=once(buyer))
    assert asked.status_code == 200, asked.text
    answer = "/v1/order-changes/" + asked.json()["change_id"] + "/answer"

    _, stranger = person()
    assert (await client.get(changes(order_id), headers=stranger)).status_code == 403
    assert (await client.post(changes(order_id), json={"request": ASK}, headers=once(stranger))).status_code == 403
    assert (await client.get("/v1/order-changes", headers=stranger)).json()["items"] == []

    _, rival = person(["business.records.read", "business.jobs.write"], other)
    theirs = {"organization_id": str(other)}
    assert (await client.get(changes(order_id), params=theirs, headers=rival)).status_code == 403
    assert (await client.get("/v1/order-changes", params=theirs, headers=rival)).json()["items"] == []
    crossed = await client.post(answer, params=theirs, json={"answer": "declined"}, headers=once(rival))
    assert crossed.status_code == 404, crossed.text

    _, reader = person(["business.records.read"], business)
    selected = {"organization_id": str(business)}
    read = (await client.get(changes(order_id), params=selected, headers=reader)).json()
    assert (read["role"], read["can_answer"], len(read["items"])) == ("business", False, 1)
    denied = await client.post(answer, params=selected, json={"answer": "declined"}, headers=once(reader))
    assert denied.status_code == 403, denied.text

    _, answerer = person(["business.jobs.write"], business)
    hidden = await client.get(changes(order_id), params=selected, headers=answerer)
    assert hidden.status_code == 403, hidden.text
    waiting = await client.get("/v1/order-changes", params=selected, headers=answerer)
    assert [entry["can_answer"] for entry in waiting.json()["items"]] == [True]

    blank = await client.post(changes(order_id), json={"request": "   "}, headers=once(buyer))
    assert blank.status_code == 422, blank.text
