"""Real Auction database: the deploy demo seed opens each catalogue auction only once Orders shows its watch
committed to it, at the catalogue's price, bid steps and end; a rerun writes nothing and removal takes it all."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import asyncpg
import httpx
import pytest
import pytest_asyncio
from bt_runtime import demo_catalogue, demo_seed
from bt_runtime.app.settings import Settings
from modules.rules import deploy_seed

pytest_plugins = ["bt_runtime.testing"]

MODULES = Path(__file__).resolve().parents[2]
STEP = "L05.a-rules"
PRIMARY_KEY = """SELECT array_agg(a.attname::text ORDER BY a.attnum) FROM pg_index i
    JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
    WHERE i.indrelid=$1::text::regclass AND i.indisprimary"""
# A Buy Now watch Auction never opens, and two auction watches.
CATALOGUE = tuple(
    {
        "item": item, "photo": photo, "brand": "Seiko", "model": model, "reference": reference, "size_mm": 38,
        "movement": "Automatic, calibre 6R35", "year": 2020, "price_usd": price,
        "condition": "Worn lightly and kept in its box.", "wear": {"case": "Faint desk marks on the clasp side."},
        "included": ["box"], "seller": "private", "way": way, "location": "Achrafieh, Beirut",
    }
    for item, photo, model, reference, price, way in (
        ("c001", "IMG-101", "Presage Cocktail Time", "SRPB43", 395, "buy-now"),
        ("c002", "IMG-102", "Prospex Alpinist", "SPB121", 725, "auction"),
        ("c003", "IMG-103", "Prospex Marinemaster", "SBDX017", 2400, "auction"),
    )
)


def counts(**changes):
    return {"opened": 0, "kept": 0, "foreign": 0, "orders_waiting": 0, **changes}


async def contents(url):
    """Every row of every table except the ownership record, keyed by table and primary key."""
    conn = await asyncpg.connect(url)
    try:
        found = {}
        for (table,) in await conn.fetch("SELECT tablename::text FROM pg_tables WHERE schemaname='public'"):
            if table == demo_seed.LEDGER:
                continue
            columns = await conn.fetchval(PRIMARY_KEY, demo_seed.quote(table))
            for row in await conn.fetch(f"SELECT to_jsonb(t)::text AS data, t::text AS text FROM {demo_seed.quote(table)} t"):
                data = json.loads(row["data"])
                found[(table, demo_seed.row_key({column: data[column] for column in columns or ()}) if columns
                       else "row:" + row["text"])] = row["text"]
        return found
    finally:
        await conn.close()


async def ledger(url):
    conn = await asyncpg.connect(url)
    try:
        return {(row["table_name"], row["row_key"]): row["demo_key"]
                for row in await conn.fetch(f"SELECT table_name, row_key::text, demo_key FROM {demo_seed.LEDGER}")}
    finally:
        await conn.close()


class Orders:
    """Orders' public availability for each listing id, as Auction's seed reads it."""

    def __init__(self):
        self.answers, self.asked = {}, 0

    def answer(self, listing, **changes):
        self.answers[str(listing.id)] = {
            "watch_id": str(listing.watch_id), "listing_id": str(listing.id), "sale_mode": "auction",
            "status": "fenced", "revision": 2, "is_demo": True, **changes,
        }

    def handle(self, request):
        self.asked += 1
        listing_id = request.url.path.split("/")[3]
        if listing_id not in self.answers:
            return httpx.Response(404, json={"error": "not_found"})
        return httpx.Response(200, json=self.answers[listing_id])


@pytest.fixture
def orders(monkeypatch):
    stub, client = Orders(), httpx.AsyncClient

    def answered(**options):
        return client(transport=httpx.MockTransport(stub.handle), **options)

    monkeypatch.setattr(deploy_seed.httpx, "AsyncClient", answered)
    return stub


@pytest.fixture
def ends():
    soon = datetime.now(timezone.utc).replace(microsecond=0)
    return (soon + timedelta(days=2), soon + timedelta(days=2, minutes=45))


@pytest_asyncio.fixture
async def catalogued(monkeypatch, ends):
    monkeypatch.setattr(demo_catalogue, "WATCHES", CATALOGUE)
    monkeypatch.setattr(demo_catalogue, "AUCTION_ENDS", ends)
    monkeypatch.setenv(demo_seed.SWITCH, demo_seed.SWITCH_VALUE)
    monkeypatch.setenv("BT_MODULES_PATH", str(MODULES))
    return {listing.item: listing for listing in demo_seed.catalogue()}


async def test_an_auction_opens_only_once_orders_commits_its_watch_and_removal_takes_it_all(
    database_owner_url, catalogued, orders, ends, monkeypatch
):
    settings = Settings(database_url=database_owner_url, service_name="auction", modules_path=MODULES)
    first, second = catalogued["c002"], catalogued["c003"]
    before = await contents(database_owner_url)
    # Orders has committed neither watch yet; then it shows one at another revision and one committed.
    assert await demo_seed.apply(settings) == {STEP: counts(orders_waiting=2)}
    assert await contents(database_owner_url) == before
    orders.answer(first, revision=1, status="available")
    orders.answer(second)
    assert await demo_seed.apply(settings) == {STEP: counts(opened=1, orders_waiting=1)}
    orders.answer(first)
    assert await demo_seed.apply(settings) == {STEP: counts(opened=1, kept=1)}
    conn = await asyncpg.connect(database_owner_url)
    try:
        for listing, end in ((first, ends[0]), (second, ends[1])):
            lot = await conn.fetchrow("SELECT * FROM auction_lots WHERE id=$1", deploy_seed.auction_id(listing))
            assert (lot["listing_id"], lot["watch_id"], lot["commitment_id"]) == (
                listing.id, listing.watch_id, str(deploy_seed.auction_id(listing)))
            assert (lot["seller_id"], lot["seller_organization_id"]) == demo_seed.handoff_ids(
                listing.sample_set, listing.holder)
            assert (lot["currency"], lot["opening_minor"], lot["reserve_minor"], lot["current_minor"]) == (
                "USD", listing.watch["price_usd"] * 100, None, 0)
            assert json.loads(lot["increment_bands"]) == [
                {"from_minor": start, "step_minor": step} for start, step in demo_catalogue.AUCTION_BANDS]
            assert (lot["ends_at"], lot["scheduled_ends_at"]) == (end, end)
            assert lot["starts_at"] < end
            assert (lot["listing_revision"], lot["high_value_minor"], lot["extension_policy"], lot["leader_id"]) == (
                3, 1000000, "none.v1", None)
        events = [json.loads(row["envelope"]) for row in await conn.fetch(
            "SELECT envelope::text FROM outbox WHERE destination='catalog' ORDER BY id")]
        assert [(event["type"], event["subject"], event["data"]["listing_id"], event["data"]["status"])
                for event in events] == [
            ("auction.opened.v1", str(deploy_seed.auction_id(listing)), str(listing.id), "live")
            for listing in (second, first)]
        assert await conn.fetchval("SELECT count(*) FROM auction_operations") == 0
    finally:
        await conn.close()
    seeded = await contents(database_owner_url)
    record = await ledger(database_owner_url)
    assert set(seeded) - set(before) == set(record)
    # A rerun writes nothing and asks Orders nothing.
    asked = orders.asked
    assert await demo_seed.apply(settings) == {STEP: counts(kept=2)}
    assert orders.asked == asked
    assert await contents(database_owner_url) == seeded
    # Removal deletes every recorded row, both lots included, and nothing else.
    monkeypatch.setenv(demo_seed.SWITCH, demo_seed.REMOVE_VALUE)
    assert await demo_seed.apply(settings) == {"remove": {"removed": len(record), "kept": 0}}
    assert await contents(database_owner_url) == before
    assert await ledger(database_owner_url) == {}


async def test_an_auction_too_close_to_its_end_is_never_opened(database_owner_url, catalogued, orders, monkeypatch):
    settings = Settings(database_url=database_owner_url, service_name="auction", modules_path=MODULES)
    orders.answer(catalogued["c002"])
    orders.answer(catalogued["c003"])
    soon = datetime.now(timezone.utc) + demo_catalogue.AUCTION_LEAD - timedelta(minutes=1)
    monkeypatch.setattr(demo_catalogue, "AUCTION_ENDS", (soon, soon + timedelta(days=1)))
    # Only the auction with time left opens.
    assert await demo_seed.apply(settings) == {STEP: counts(opened=1)}
    conn = await asyncpg.connect(database_owner_url)
    try:
        assert await conn.fetchval("SELECT count(*) FROM auction_lots WHERE listing_id=$1", catalogued["c002"].id) == 0
        assert await conn.fetchval("SELECT count(*) FROM auction_lots WHERE listing_id=$1", catalogued["c003"].id) == 1
    finally:
        await conn.close()


async def test_a_pinned_auction_id_held_by_another_lot_is_left_alone(database_owner_url, catalogued, orders, ends):
    settings = Settings(database_url=database_owner_url, service_name="auction", modules_path=MODULES)
    listing = catalogued["c002"]
    orders.answer(listing)
    orders.answer(catalogued["c003"])
    conn = await asyncpg.connect(database_owner_url)
    try:
        await conn.execute(
            """INSERT INTO auction_lots(id,listing_id,watch_id,seller_id,currency,opening_minor,increment_bands,
            starts_at,ends_at,commitment_id,high_value_minor,listing_revision,scheduled_ends_at)
            VALUES($1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'USD',100,'[{"from_minor":0,"step_minor":100}]',
            now(),$2,'live',1000000,1,$2)""", deploy_seed.auction_id(listing), ends[0])
        held = await conn.fetchrow("SELECT * FROM auction_lots WHERE id=$1", deploy_seed.auction_id(listing))
        assert await demo_seed.apply(settings) == {STEP: counts(opened=1, foreign=1)}
        assert await conn.fetchrow("SELECT * FROM auction_lots WHERE id=$1", deploy_seed.auction_id(listing)) == held
    finally:
        await conn.close()
