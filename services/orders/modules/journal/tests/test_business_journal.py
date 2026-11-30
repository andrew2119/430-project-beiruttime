"""Shop staff read the payment history of their own shop's reservations and no other."""

import importlib.util
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import pytest

# The reservation flow and its Identity double belong to allocation, so they are loaded from there.
# This file sits with the journal because only a run that loads both modules serves this route.
_spec = importlib.util.spec_from_file_location(
    "business_reservation_shop",
    Path(__file__).resolve().parents[2] / "allocation/tests/test_business_reservations.py",
)
_reservations = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_reservations)
shop = _reservations.shop


def history(order_id):
    return "/v1/orders/" + order_id + "/journal"


async def post_held_payment(database_url, order_id):
    """Write what a confirmed simulated payment leaves: the attempt, its balanced entries and the paid order."""
    connection = await asyncpg.connect(database_url)
    try:
        # One transaction, because the database checks the attempt, the entries and the order together.
        async with connection.transaction():
            order, attempt, group = UUID(order_id), uuid4(), uuid4()
            await connection.execute(
                "INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)"
                " ON CONFLICT(order_id) DO NOTHING",
                order,
                uuid4(),
            )
            await connection.execute(
                "INSERT INTO l13_payment_attempts"
                "(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,route,reference,state)"
                " SELECT $2::uuid,id,buyer_id,quote_id,1,currency,total_minor,'card',$3::text,'confirmed'"
                " FROM l08_orders WHERE id=$1",
                order,
                attempt,
                "SIM-" + str(attempt),
            )
            await connection.execute(
                "INSERT INTO l13_journal_groups(id,order_id,attempt_id,currency,total_minor)"
                " VALUES($1,$2,$3,'USD',125000)",
                group,
                order,
                attempt,
            )
            await connection.executemany(
                "INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)",
                [(group, "simulated_clearing", 125000), (group, "buyer_held", -125000)],
            )
            await connection.execute("UPDATE l08_orders SET state='paid_held' WHERE id=$1", order)
    finally:
        await connection.close()


@pytest.mark.asyncio
async def test_staff_with_business_records_read_their_shops_payment_history(shop, database_url):
    client, person, reservation = shop
    business = uuid4()
    order_id, buyer = await reservation(business)
    await post_held_payment(database_url, order_id)
    _, staff = person(["business.records.read"], business)

    answer = await client.get(history(order_id), params={"organization_id": str(business)}, headers=staff)
    assert answer.status_code == 200, answer.text
    assert [(entry["account"], entry["amount_minor"]) for entry in answer.json()["entries"]] == [
        ("buyer_held", -125000),
        ("simulated_clearing", 125000),
    ]
    assert answer.json()["group"]["order_id"] == order_id
    assert answer.json() == (await client.get(history(order_id), headers=buyer)).json()


@pytest.mark.asyncio
async def test_payment_history_stays_closed_without_the_selected_shops_read(shop):
    client, person, reservation = shop
    business, other = uuid4(), uuid4()
    order_id, _ = await reservation(business)
    selected = {"organization_id": str(business)}

    _, workshop = person(["business.stock.write", "business.jobs.write"], business)
    assert (await client.get(history(order_id), params=selected, headers=workshop)).status_code == 403

    _, neighbour = person(["business.records.read"], other)
    for params in (selected, {"organization_id": str(other)}):
        assert (await client.get(history(order_id), params=params, headers=neighbour)).status_code == 403

    # Without a selected business a staff member has no shop to read for.
    _, staff = person(["business.records.read"], business)
    assert (await client.get(history(order_id), headers=staff)).status_code == 403


@pytest.mark.asyncio
async def test_explicit_orders_read_grant_still_reads_payment_history(shop):
    client, person, reservation = shop
    business = uuid4()
    order_id, _ = await reservation(business)
    _, staff = person(["orders.read"], business)
    answer = await client.get(history(order_id), params={"organization_id": str(business)}, headers=staff)
    assert answer.status_code == 200, answer.text


async def keep_quote(database_url, order_id):
    """Keep the accepted price lines when the reservation flow did not."""
    connection = await asyncpg.connect(database_url)
    try:
        await connection.execute(
            "INSERT INTO l13_order_quotes"
            "(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)"
            " SELECT id,quote_id,1,1,'dealer',$2::jsonb FROM l08_orders WHERE id=$1",
            UUID(order_id),
            '{"price_minor":120000,"buyer_fee_minor":5000,"shipping_minor":0,"tax_minor":0}',
        )
    finally:
        await connection.close()


async def registered_listing(database_url, order_id):
    connection = await asyncpg.connect(database_url)
    try:
        return str(await connection.fetchval(
            "SELECT w.listing_id FROM l08_orders o JOIN l08_watches w ON w.id=o.watch_id WHERE o.id=$1",
            UUID(order_id),
        ))
    finally:
        await connection.close()


def record_turn():
    from bt_runtime.modules import Module

    journal = Module(
        id="L13.journal", root=Path(__file__).resolve().parents[1], routes=(), migrations=(),
        authorization=None, fixtures={}, hooks={}, workers=(),
    )
    return journal.load("record.py:turn")


def record(order_id):
    return "/v1/orders/" + order_id + "/record"


@pytest.mark.asyncio
async def test_each_side_reads_only_its_own_recorded_amounts(shop, database_url):
    client, person, reservation = shop
    business = uuid4()
    order_id, buyer = await reservation(business)
    before = await client.get(record(order_id), headers=buyer)
    assert before.status_code == 200, before.text
    assert before.json()["receipt"] is None
    assert "paid" not in [item["kind"] for item in before.json()["milestones"]]

    await keep_quote(database_url, order_id)
    await post_held_payment(database_url, order_id)
    bought = (await client.get(record(order_id), headers=buyer)).json()
    _, staff = person(["business.records.read"], business)
    answer = await client.get(record(order_id), params={"organization_id": str(business)}, headers=staff)
    assert answer.status_code == 200, answer.text
    sold = answer.json()
    assert bought["listing_id"] == sold["listing_id"] == await registered_listing(database_url, order_id)
    assert (bought["role"], sold["role"]) == ("buyer", "seller")
    assert (sold["waiting_on"], sold["next_step"]) == (None, "not_recorded")
    assert "paid" in [item["kind"] for item in bought["milestones"]]
    receipt = bought["receipt"]
    assert (receipt["price_minor"], receipt["buyer_fee_minor"]) == (120000, 5000)
    assert receipt["net_minor"] == receipt["total_minor"] == 125000
    # No payout is confirmed, so no fee or proceeds exist yet.
    assert sold["receipt"]["commission_minor"] is None and sold["receipt"]["net_minor"] is None
    assert not {"buyer_fee_minor", "total_minor", "refunded_minor"} & set(sold["receipt"])

    _, neighbour = person(["business.records.read"], uuid4())
    assert (await client.get(record(order_id), params={"organization_id": str(business)}, headers=neighbour)).status_code == 403


@pytest.mark.parametrize(
    ("movement", "state", "open_to_pay", "elapsed", "expected"),
    [
        ("reconciliation", "paid_held", False, False, ("beirut_time", "check_money")),
        ("refund_pending", "paid_held", False, False, ("beirut_time", "confirm_refund")),
        ("release_pending", "paid_held", False, False, ("beirut_time", "confirm_payout")),
        ("none", "payment_unknown", False, False, ("beirut_time", "check_payment")),
        ("none", "awaiting_payment", True, False, ("buyer", "pay")),
        ("none", "awaiting_payment", False, True, ("beirut_time", "check_expiry")),
        ("none", "paid_held", False, True, (None, "not_recorded")),
    ],
)
def test_an_unconfirmed_result_never_reads_as_finished(movement, state, open_to_pay, elapsed, expected):
    assert record_turn()({"state": state}, movement, False, open_to_pay, elapsed) == expected


@pytest.mark.asyncio
async def test_an_order_without_an_accepted_price_is_never_asked_to_pay(shop, database_url):
    client, _, reservation = shop
    order_id, buyer = await reservation(uuid4())
    connection = await asyncpg.connect(database_url)
    try:
        await connection.execute(
            "UPDATE l08_orders SET state='awaiting_payment',notified_at=clock_timestamp(),"
            "deadline=clock_timestamp()+interval '1 hour' WHERE id=$1",
            UUID(order_id),
        )
    finally:
        await connection.close()
    unpriced = (await client.get(record(order_id), headers=buyer)).json()
    assert (unpriced["waiting_on"], unpriced["next_step"]) == (None, "not_recorded")

    await keep_quote(database_url, order_id)
    priced = (await client.get(record(order_id), headers=buyer)).json()
    assert (priced["waiting_on"], priced["next_step"]) == ("buyer", "pay")
