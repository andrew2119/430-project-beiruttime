"""Real Orders database: the deploy demo seed registers the catalogue's watches and commits an auction watch to
the seed's auction only once Catalog shows it published; a rerun writes nothing and removal takes it all."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import asyncpg
import httpx
import pytest
import pytest_asyncio
from bt_runtime import demo_catalogue, demo_seed
from bt_runtime.app.settings import Settings
from modules.allocation import deploy_seed

pytest_plugins = ["bt_runtime.testing"]

MODULES = Path(__file__).resolve().parents[2]
STEP = "L08.allocation"
PRIMARY_KEY = """SELECT array_agg(a.attname::text ORDER BY a.attnum) FROM pg_index i
    JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
    WHERE i.indrelid=$1::text::regclass AND i.indisprimary"""
# The private seller's Buy Now watch, and their auction watch.
CATALOGUE = (
    {
        "item": "c001", "photo": "IMG-101", "brand": "Tissot", "model": "PRX Powermatic 80", "reference": "T137.407",
        "size_mm": 40, "movement": "Automatic, calibre Powermatic 80", "year": 2022, "price_usd": 495,
        "condition": "Worn often, with light marks.", "wear": {"case": "Light marks on the bezel."},
        "included": ["links"], "seller": "private", "way": "buy-now", "location": "Hamra, Beirut",
    },
    {
        "item": "c002", "photo": "IMG-102", "brand": "Seiko", "model": "Prospex Alpinist", "reference": "SPB121",
        "size_mm": 38, "movement": "Automatic, calibre 6R35", "year": 2020, "price_usd": 725,
        "condition": "Worn lightly and kept in its box.", "wear": {"case": "Faint desk marks on the clasp side."},
        "included": ["box"], "seller": "private", "way": "auction", "location": "Achrafieh, Beirut",
    },
)


def counts(**changes):
    return {"created": 0, "kept": 0, "foreign": 0, "fenced": 0, "catalog_waiting": 0, **changes}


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


class Catalog:
    """Catalog's public listing for each listing id, as Orders' seed reads it."""

    def __init__(self):
        self.answers, self.asked = {}, 0

    def answer(self, listing, **changes):
        self.answers[str(listing.id)] = {
            "id": str(listing.id), "status": "published", "revision": 3, "is_demo": True,
            "physical_watch_id": str(listing.watch_id),
            "registration": {"watch_id": str(listing.watch_id), "listing_id": str(listing.id),
                             "sale_mode": "auction", "revision": 1},
            **changes,
        }

    def handle(self, request):
        self.asked += 1
        listing_id = request.url.path.split("/")[3]
        if listing_id not in self.answers:
            return httpx.Response(404, json={"error": "not_found"})
        return httpx.Response(200, json=self.answers[listing_id])


@pytest.fixture
def catalog(monkeypatch):
    stub, client = Catalog(), httpx.AsyncClient

    def answered(**options):
        return client(transport=httpx.MockTransport(stub.handle), **options)

    monkeypatch.setattr(deploy_seed.httpx, "AsyncClient", answered)
    return stub


@pytest_asyncio.fixture
async def catalogued(monkeypatch):
    monkeypatch.setattr(demo_catalogue, "WATCHES", CATALOGUE)
    monkeypatch.setattr(demo_catalogue, "AUCTION_ENDS", (datetime.now(timezone.utc) + timedelta(days=2),))
    monkeypatch.setenv(demo_seed.SWITCH, demo_seed.SWITCH_VALUE)
    monkeypatch.setenv("BT_MODULES_PATH", str(MODULES))
    return {listing.item: listing for listing in demo_seed.catalogue()}


async def test_an_auction_watch_is_committed_only_once_catalog_publishes_it_and_removal_takes_it_all(
    database_owner_url, catalogued, catalog, monkeypatch
):
    settings = Settings(database_url=database_owner_url, service_name="orders", modules_path=MODULES)
    buy_now, auction = catalogued["c001"], catalogued["c002"]
    before = await contents(database_owner_url)
    # Both watches are registered; Catalog has not published the auction watch yet.
    assert await demo_seed.apply(settings) == {STEP: counts(created=2, catalog_waiting=1)}
    # Catalog shows it published, but at another revision: it still waits.
    catalog.answer(auction, revision=4)
    assert await demo_seed.apply(settings) == {STEP: counts(kept=2, catalog_waiting=1)}
    catalog.answer(auction)
    assert await demo_seed.apply(settings) == {STEP: counts(kept=2, fenced=1)}
    conn = await asyncpg.connect(database_owner_url)
    try:
        row = await conn.fetchrow("SELECT * FROM l08_watches WHERE id=$1", auction.watch_id)
        assert (row["status"], row["source_kind"], row["auction_committed"], row["revision"]) == (
            "fenced", "auction_open", False, 2)
        assert (row["source_id"], row["sale_mode"], row["listing_revision"], row["is_demo"]) == (
            deploy_seed.auction_id(auction), "auction", 3, True)
        assert (row["seller_id"], row["organization_id"]) == demo_seed.handoff_ids(auction.sample_set, auction.holder)
        other = await conn.fetchrow("SELECT status, sale_mode, revision FROM l08_watches WHERE id=$1", buy_now.watch_id)
        assert tuple(other) == ("available", "fixed", 1)
        audit = await conn.fetchrow("SELECT * FROM l08_audit WHERE resource_id=$1 AND action='auction_open'",
                                    auction.watch_id)
        assert (audit["actor_key"], audit["reason"], audit["revision"]) == ("service:auction", "Open ordinary auction", 2)
        events = await conn.fetch("SELECT destination, envelope::text FROM outbox")
        changed = [(row["destination"], json.loads(row["envelope"])) for row in events
                   if json.loads(row["envelope"])["type"] == "orders.commitment-changed.v1"]
        assert [(destination, envelope["subject"], envelope["data"]) for destination, envelope in changed] == [(
            "communications-order-timeline", str(auction.watch_id),
            {"resource_id": str(auction.watch_id), "revision": 2, "listing_id": str(auction.id),
             "status": "fenced", "kind": "auction_open"})]
    finally:
        await conn.close()
    seeded = await contents(database_owner_url)
    record = await ledger(database_owner_url)
    assert set(seeded) - set(before) == set(record)
    # A rerun writes nothing and asks Catalog nothing.
    asked = catalog.asked
    assert await demo_seed.apply(settings) == {STEP: counts(kept=2)}
    assert catalog.asked == asked
    assert await contents(database_owner_url) == seeded
    # Removal deletes every recorded row, the committed watch included, and nothing else.
    monkeypatch.setenv(demo_seed.SWITCH, demo_seed.REMOVE_VALUE)
    assert await demo_seed.apply(settings) == {"remove": {"removed": len(record), "kept": 0}}
    assert await contents(database_owner_url) == before
    assert await ledger(database_owner_url) == {}


async def test_an_auction_too_close_to_its_end_is_left_alone(database_owner_url, catalogued, catalog, monkeypatch):
    settings = Settings(database_url=database_owner_url, service_name="orders", modules_path=MODULES)
    monkeypatch.setattr(demo_catalogue, "AUCTION_ENDS",
                        (datetime.now(timezone.utc) + demo_catalogue.AUCTION_LEAD - timedelta(minutes=1),))
    catalog.answer(catalogued["c002"])
    # Only the Buy Now watch is registered, there is no auction to commit, and Catalog is never asked.
    assert await demo_seed.apply(settings) == {STEP: {"created": 1, "kept": 0, "foreign": 0}}
    assert catalog.asked == 0
    conn = await asyncpg.connect(database_owner_url)
    try:
        assert await conn.fetchval("SELECT count(*) FROM l08_watches WHERE id=$1", catalogued["c002"].watch_id) == 0
    finally:
        await conn.close()
