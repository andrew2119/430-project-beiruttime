"""Anyone reads which watches a shop sold and when, and nothing about who bought or for how much."""

import importlib.util
from datetime import datetime
from pathlib import Path
from uuid import uuid4

import pytest

# The reservation, the release of the sale and the Identity double are the journal tests' own.
_spec = importlib.util.spec_from_file_location(
    "completed_sales_journal", Path(__file__).with_name("test_business_journal.py")
)
_journal = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_journal)
shop = _journal.shop


async def released_sale(database_url, reservation, business):
    order_id, buyer = await reservation(business)
    await _journal.keep_quote(database_url, order_id)
    await _journal.post_held_payment(database_url, order_id)
    movement = await _journal.waiting_release(database_url, order_id, 125000, 114000)
    await _journal.confirm_movement(
        database_url, order_id, movement, 125000, [("buyer_held", 125000), ("simulated_clearing", -125000)])
    return order_id, buyer


@pytest.mark.asyncio
async def test_a_shop_page_lists_only_released_sales_without_buyer_order_or_price(shop, database_url):
    client, _, reservation = shop
    business = uuid4()
    order_id, buyer = await released_sale(database_url, reservation, business)
    # A paid sale whose money is not released yet is not a completed sale.
    held_id, _ = await reservation(business)
    await _journal.keep_quote(database_url, held_id)
    await _journal.post_held_payment(database_url, held_id)
    # Another shop's released sale stays on that shop's page.
    await released_sale(database_url, reservation, uuid4())

    [purchase] = (await client.get("/v1/releases/reviewable", headers=buyer)).json()["items"]
    for seller in (str(business), purchase["seller_id"]):
        answer = await client.get("/v1/sellers/" + seller + "/completed-sales")
        assert answer.status_code == 200, answer.text
        body = answer.json()
        assert body["simulated"] is True
        [sale] = body["items"]
        assert set(sale) == {"listing_id", "released_at"}
        assert sale["listing_id"] == purchase["listing_id"]
        assert datetime.fromisoformat(sale["released_at"]) == datetime.fromisoformat(purchase["released_at"])
        assert order_id not in answer.text and held_id not in answer.text


@pytest.mark.asyncio
async def test_a_shop_with_no_released_sale_lists_none(shop):
    client, _, _ = shop
    answer = await client.get("/v1/sellers/" + str(uuid4()) + "/completed-sales")
    assert answer.status_code == 200, answer.text
    assert answer.json() == {"simulated": True, "items": []}
    assert (await client.get("/v1/sellers/not-a-shop/completed-sales")).status_code == 422
