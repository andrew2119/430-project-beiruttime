"""Shop staff read the payment history of their own shop's reservations and no other."""

import importlib.util
from datetime import datetime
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

    async def write(sql, *values):
        connection = await asyncpg.connect(database_url)
        try:
            return await connection.fetchval(sql, UUID(order_id), *values)
        finally:
            await connection.close()

    handover = """INSERT INTO l24_handovers(id,order_id,kind,actor_id,from_id,to_id,actual_watch,accessories,
        condition,location,occurred_at,revision,watch_revision)
        SELECT $2::uuid,id,$3::text,seller_id,seller_id,buyer_id,'Watch','[]','Good','Beirut',clock_timestamp(),$4::bigint,1
        FROM l08_orders WHERE id=$1 RETURNING occurred_at"""
    sent_at = await write(handover, uuid4(), "to_buyer", 1)
    await write(
        """INSERT INTO l24_custody(order_id,watch_id,route,state,holder_id,operator_id)
        SELECT id,watch_id,'dealer','handed_to_buyer',seller_id,seller_id FROM l08_orders WHERE id=$1""")
    handed = (await client.get(record(order_id), headers=buyer)).json()
    assert (handed["waiting_on"], handed["next_step"]) == ("buyer", "confirm_receipt")

    got_at = await write(handover, uuid4(), "buyer_receipt", 2)
    await write(
        """UPDATE l24_custody SET state='received',buyer_receipt_id=$2,buyer_received_at=clock_timestamp(),
        window_hours=168,closes_at=clock_timestamp()+interval '168 hours' WHERE order_id=$1""", uuid4())
    asked_at = await write(
        """INSERT INTO l19_returns(order_id,watch_id,buyer_id,organization_id,state,reason)
        SELECT id,watch_id,buyer_id,organization_id,'requested','Not as described'
        FROM l08_orders WHERE id=$1 RETURNING requested_at""")
    expected = [("handed_to_buyer", sent_at), ("buyer_received", got_at), ("return_requested", asked_at)]
    for params, headers in (({}, buyer), ({"organization_id": str(business)}, staff)):
        seen = (await client.get(record(order_id), params=params, headers=headers)).json()
        assert (seen["waiting_on"], seen["next_step"]) == ("beirut_time", "return_waiting")
        assert [(item["kind"], datetime.fromisoformat(item["at"])) for item in seen["milestones"]][-3:] == expected

    await write(
        """UPDATE l19_returns SET state='received',decided_by=$2,decision_reason='Allowed',
        decided_at=clock_timestamp(),updated_at=clock_timestamp() WHERE order_id=$1""", uuid4())
    await write("UPDATE l24_custody SET state='returned' WHERE order_id=$1")
    owed = (await client.get(record(order_id), headers=buyer)).json()
    assert (owed["waiting_on"], owed["next_step"]) == ("beirut_time", "refund_due")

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


@pytest.mark.parametrize(
    "movement,custody,returning,expected",
    [
        ("none", "handed_to_buyer", None, ("buyer", "confirm_receipt")),
        ("none", "receipt_paused", None, (None, "receipt_paused")),
        ("none", "received", "requested", ("beirut_time", "return_waiting")),
        ("none", "received", "declined", (None, "delivery_done")),
        ("none", "returned", "received", (None, "return_done")),
        ("refund_pending", "received", "permitted", ("beirut_time", "confirm_refund")),
    ],
)
def test_a_delivery_step_follows_the_record_and_money_comes_first(movement, custody, returning, expected):
    order = {"state": "paid_held"}
    assert record_turn()(order, movement, False, False, True, True, custody, returning) == expected
    owed = ("beirut_time", "refund_due") if movement == "none" else expected
    assert record_turn()(order, movement, False, False, True, True, custody, returning, True) == owed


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


def after_order():
    spec = importlib.util.spec_from_file_location(
        "journal_after_order", Path(__file__).resolve().parents[1] / "after_order.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def released_read(database_url, order_id):
    connection = await asyncpg.connect(database_url)
    try:
        async with connection.transaction():
            return await after_order().released_purchase(connection, UUID(order_id))
    finally:
        await connection.close()


async def execute(database_url, query, *values):
    connection = await asyncpg.connect(database_url)
    try:
        await connection.execute(query, *values)
    finally:
        await connection.close()


@pytest.mark.asyncio
async def test_a_buyer_lists_only_their_own_refunds_without_declined_ones(shop, database_url):
    client, person, reservation = shop
    business = uuid4()
    order_id, buyer = await reservation(business)
    await post_held_payment(database_url, order_id)
    for state in ("declined", "pending"):
        await execute(
            database_url,
            "INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,state,next_actor)"
            " VALUES($1,$2,'refund','{}'::jsonb,'{}'::jsonb,120000,0,$3,$4)",
            uuid4(), UUID(order_id), state, uuid4(),
        )

    mine = await client.get("/v1/refunds", headers=buyer)
    assert mine.status_code == 200, mine.text
    assert [(item["order_id"], item["state"], item["amount_minor"]) for item in mine.json()["items"]] == [
        (order_id, "pending", 120000)]
    assert (await client.get("/v1/refunds", headers=person()[1])).json()["items"] == []
    _, staff = person(["business.records.read"], business)
    refused = await client.get("/v1/refunds", params={"organization_id": str(business)}, headers=staff)
    assert refused.status_code == 403, refused.text


@pytest.mark.asyncio
async def test_a_shop_sees_its_own_sales_waiting_for_receipt_with_no_fee_claimed(shop, database_url):
    client, person, reservation = shop
    business, other = uuid4(), uuid4()
    order_id, buyer = await reservation(business)
    await keep_quote(database_url, order_id)
    await post_held_payment(database_url, order_id)
    _, staff = person(["business.records.read"], business)

    seen = await client.get("/v1/payouts", params={"organization_id": str(business)}, headers=staff)
    assert seen.status_code == 200, seen.text
    assert [(item["order_id"], item["state"], item["price_minor"], item["fee_minor"], item["payout_minor"])
            for item in seen.json()["items"]] == [(order_id, "awaiting_receipt", 120000, None, None)]
    # The buyer sells nothing, and another business cannot read these sales.
    assert (await client.get("/v1/payouts", headers=buyer)).json()["items"] == []
    _, neighbour = person(["business.records.read"], other)
    refused = await client.get("/v1/payouts", params={"organization_id": str(business)}, headers=neighbour)
    assert refused.status_code == 403, refused.text
    # A paid job is not a watch sale.
    connection = await asyncpg.connect(database_url)
    try:
        await connection.execute("UPDATE l08_orders SET order_kind='service_job' WHERE id=$1", UUID(order_id))
    finally:
        await connection.close()
    jobs = await client.get("/v1/payouts", params={"organization_id": str(business)}, headers=staff)
    assert jobs.json()["items"] == []


@pytest.mark.parametrize(
    ("facts", "expected"),
    [
        ({"review": True, "release_state": "confirmed"}, "review"),
        ({"release_state": "confirmed"}, "paid"),
        ({"fully_refunded": True, "release_state": "confirmed"}, "refunded"),
        ({"fully_refunded": True, "custody": "received", "window_closed": True}, "refunded"),
        ({"release_state": "pending", "custody": "received", "window_closed": True}, "confirming"),
        ({"cancelling": True, "custody": "received", "window_closed": True}, "on_hold"),
        ({"custody": "held"}, "on_hold"),
        ({"custody": "handed_to_buyer"}, "awaiting_receipt"),
        ({"custody": "received", "window_closed": False}, "window_open"),
        ({"custody": "received", "window_closed": True}, "due"),
        ({"returning": True, "custody": "received", "window_closed": True}, "on_hold"),
    ],
)
def test_a_payout_never_reads_as_paid_before_it_is_confirmed(facts, expected):
    row = dict.fromkeys(
        ("review", "fully_refunded", "release_state", "cancelling", "returning", "refunding", "custody",
         "window_closed"))
    assert after_order().position(row | facts) == expected


async def confirm_movement(database_url, order_id, movement, total, entries, recognized=0):
    """Confirm a waiting movement with its balanced posting, in the one transaction the database requires."""
    connection = await asyncpg.connect(database_url)
    try:
        async with connection.transaction():
            await connection.execute(
                "UPDATE l13_money_operations SET state='confirmed',sequence=1,revision=revision+1,"
                "recognized_fee_minor=$2 WHERE id=$1",
                movement, recognized,
            )
            await connection.execute(
                "INSERT INTO l13_journal_postings(id,order_id,movement_id,currency,total_minor)"
                " VALUES($1,$2,$1,'USD',$3)",
                movement, UUID(order_id), total,
            )
            await connection.executemany(
                "INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)",
                [(movement, account, amount) for account, amount in entries],
            )
    finally:
        await connection.close()


async def waiting_release(database_url, order_id, total, transfer):
    movement = uuid4()
    await execute(
        database_url,
        "INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)"
        " VALUES($1,$2,'release',$3::jsonb,'{}'::jsonb,$4,0,$5)",
        movement, UUID(order_id), '{"release_amounts":{"transfer_minor":%d,"business_fee_minor":0}}' % transfer,
        total, uuid4(),
    )
    return movement


async def open_reconciliation(database_url, order_id, movement):
    await execute(
        database_url,
        "INSERT INTO l13_money_reconciliations(event_id,operation_id,order_id,next_actor) VALUES($1,$2,$3,$4)",
        uuid4(), movement, UUID(order_id), uuid4(),
    )


@pytest.mark.asyncio
async def test_a_purchase_is_released_only_by_a_confirmed_payment_to_the_seller(shop, database_url):
    client, person, reservation = shop
    business = uuid4()
    order_id, buyer = await reservation(business)
    await keep_quote(database_url, order_id)
    await post_held_payment(database_url, order_id)
    path = f"/internal/v1/orders/{order_id}/released-purchase"
    trust = {"Authorization": "Bearer " + client.service_token("trust")}
    assert (await client.get(path, headers=buyer)).status_code == 401
    other = {"Authorization": "Bearer " + client.service_token("catalog")}
    assert (await client.get(path, headers=other)).status_code == 403

    async def read():
        answer = await client.get(path, headers=trust)
        assert answer.status_code == 200, answer.text
        return answer.json()

    async def reviewable(headers=buyer):
        answer = await client.get("/v1/releases/reviewable", headers=headers)
        assert answer.status_code == 200, answer.text
        return answer.json()["items"]

    held = await read()
    assert (held["state"], held["released_at"]) == ("not_released", None)
    movement = await waiting_release(database_url, order_id, 125000, 114000)
    waiting = await read()
    assert (waiting["state"], waiting["released_at"]) == ("pending", None)
    assert await reviewable() == []

    await confirm_movement(
        database_url, order_id, movement, 125000, [("buyer_held", 125000), ("simulated_clearing", -125000)])
    fact = await read()
    assert fact["state"] == "released" and fact["released_at"]
    assert (fact["purchase_id"], fact["organization_id"], fact["quote_revision"], fact["policy_revision"]) == (
        order_id, str(business), 1, 1)
    assert fact["buyer_id"] != fact["seller_id"]
    [listed] = await reviewable()
    shared = ("purchase_id", "watch_id", "listing_id", "organization_id", "seller_id", "released_at",
              "source_revision", "quote_revision", "policy_revision")
    assert listed == {name: fact[name] for name in shared}
    # Only the person who bought sees it, and never while acting for a business.
    assert await reviewable(person()[1]) == []
    _, staff = person(["business.records.read"], business)
    refused = await client.get(
        "/v1/releases/reviewable", params={"organization_id": str(business)}, headers=staff)
    assert refused.status_code == 403, refused.text

    await open_reconciliation(database_url, order_id, movement)
    disputed = await read()
    assert (disputed["state"], disputed["released_at"]) == ("review", None)
    assert await reviewable() == []


@pytest.mark.asyncio
async def test_releasing_charges_after_a_full_refund_is_not_a_released_purchase(shop, database_url):
    client, person, reservation = shop
    business = uuid4()
    order_id, buyer = await reservation(business)
    await execute(
        database_url,
        "INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)"
        " SELECT id,quote_id,1,1,'dealer',$2::jsonb FROM l08_orders WHERE id=$1",
        UUID(order_id), '{"price_minor":115000,"buyer_fee_minor":5000,"shipping_minor":5000,"tax_minor":0}',
    )
    await post_held_payment(database_url, order_id)
    refund = uuid4()
    await execute(
        database_url,
        "INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)"
        " VALUES($1,$2,'refund','{}'::jsonb,$3::jsonb,115000,0,$4)",
        refund, UUID(order_id), '{"refundable_max_minor":115000,"buyer_fee_minor":5000}', uuid4(),
    )
    await confirm_movement(
        database_url, order_id, refund, 115000,
        [("buyer_held", 120000), ("fee_income", -5000), ("simulated_clearing", -115000)], recognized=5000)
    charges = await waiting_release(database_url, order_id, 5000, 0)
    await confirm_movement(
        database_url, order_id, charges, 5000, [("buyer_held", 5000), ("transport_payable", -5000)])

    trust = {"Authorization": "Bearer " + client.service_token("trust")}
    fact = (await client.get(f"/internal/v1/orders/{order_id}/released-purchase", headers=trust)).json()
    assert (fact["state"], fact["released_at"]) == ("not_released", None)
    assert (await client.get("/v1/releases/reviewable", headers=buyer)).json()["items"] == []
    _, staff = person(["business.records.read"], business)
    sold = await client.get("/v1/payouts", params={"organization_id": str(business)}, headers=staff)
    assert [(item["state"], item["payout_minor"], item["paid_at"]) for item in sold.json()["items"]] == [
        ("refunded", None, None)]


@pytest.mark.asyncio
async def test_receipts_list_only_orders_that_have_one(shop, database_url):
    client, person, reservation = shop
    business = uuid4()
    order_id, buyer = await reservation(business)
    unpaid, unpaid_buyer = await reservation(business)
    await keep_quote(database_url, unpaid)

    async def listed(headers, **params):
        answer = await client.get("/v1/receipts", params=params, headers=headers)
        assert answer.status_code == 200, answer.text
        return [(item["order_id"], item["buying"], item["total_minor"]) for item in answer.json()["items"]]

    assert await listed(unpaid_buyer) == []
    await keep_quote(database_url, order_id)
    await post_held_payment(database_url, order_id)
    assert await listed(buyer) == [(order_id, True, 125000)]
    assert await listed(person()[1]) == []
    _, staff = person(["business.records.read"], business)
    # The business reads that the order has a receipt, not what the buyer paid in total.
    assert await listed(staff, organization_id=str(business)) == [(order_id, False, None)]
    _, neighbour = person(["business.records.read"], uuid4())
    refused = await client.get("/v1/receipts", params={"organization_id": str(business)}, headers=neighbour)
    assert refused.status_code == 403, refused.text

    refund = uuid4()
    await execute(
        database_url,
        "INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)"
        " VALUES($1,$2,'refund','{}'::jsonb,'{}'::jsonb,120000,0,$3)",
        refund, UUID(order_id), uuid4(),
    )
    await open_reconciliation(database_url, order_id, refund)
    assert await listed(buyer) == []
