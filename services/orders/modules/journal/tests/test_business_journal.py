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
