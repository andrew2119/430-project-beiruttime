"""Anyone may learn whether a listed watch is sold, and nothing else about the sale."""
import importlib.util
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

# A paid order needs the payment records the database checks with it, as the payment history tests write them.
_spec = importlib.util.spec_from_file_location(
    "held_payment", Path(__file__).resolve().parents[2] / "journal/tests/test_business_journal.py"
)
_journal = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_journal)


@pytest.mark.asyncio
async def test_a_listing_is_sold_only_while_a_payment_is_held(database_url):
    app = create_app(Settings(database_url=database_url, service_name="orders"))
    app.state.pool = await db.create_pool(database_url)
    watch, listing, seller, order = [uuid4() for _ in range(4)]
    try:
        await app.state.pool.execute(
            "INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode) VALUES($1,$2,$3,1,'fixed')",
            watch, listing, seller,
        )
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://orders") as client:
            path = f"/v1/listings/{listing}/sale"
            assert (await client.get(path)).json() == {"listing_id": str(listing), "sold": False}
            await app.state.pool.execute(
                "INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor,"
                "deadline) VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment','USD',125000,clock_timestamp())",
                order, watch, listing, uuid4(), seller, uuid4(),
            )
            assert (await client.get(path)).json() == {"listing_id": str(listing), "sold": False}
            await _journal.post_held_payment(database_url, str(order))
            assert (await client.get(path)).json() == {"listing_id": str(listing), "sold": True}
            assert (await client.get(f"/v1/listings/{uuid4()}/sale")).status_code == 404
    finally:
        await app.state.pool.close()
