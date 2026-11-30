"""Deploy-applied demo seed against a real, migrated Service Operations database (hosted CI).

Covers the directory profiles of the made-up customization brand and of the demo businesses that service watches:
what the seed writes and records, a rerun, a profile it did not create, a profile write in progress, removal, and
the real pre-deploy step.
"""
import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import asyncpg
import pytest
from bt_runtime import demo_seed
from bt_runtime.app.settings import Settings

RUNTIME = Path(__file__).resolve().parents[1]
DEMO = Path(__file__).resolve().parents[4] / "demo"
STEP = "L11.directory"
# The made-up brand and the four demo businesses that service watches.
ENTRIES = 5
FIELDS = ("contact", "visit_en", "visit_ar", "scope_en", "scope_ar")


def shops():
    return [item for item in demo_seed.profiles() if "servicing" in item.capabilities]


def counts(**changes):
    return {"created": 0, "kept": 0, "foreign": 0, **changes}


def seed_settings(url):
    # The pre-deploy step runs the seed with the owner connection, right after migrations.
    return Settings(database_url=url, service_name="service-operations")


@pytest.fixture
def seeding(monkeypatch):
    monkeypatch.setenv(demo_seed.SWITCH, demo_seed.SWITCH_VALUE)
    monkeypatch.setenv("BT_DEMO_ROOT", str(DEMO))


async def fetch(url, query, *args):
    conn = await asyncpg.connect(url)
    try:
        return await conn.fetch(query, *args)
    finally:
        await conn.close()


async def ledger(url):
    rows = await fetch(url, f"SELECT table_name, row_key::text AS row_key, demo_key FROM {demo_seed.LEDGER}")
    return {(row["table_name"], row["row_key"]): row["demo_key"] for row in rows}


async def everything(url):
    tables = await fetch(url, "SELECT tablename::text AS name FROM pg_tables WHERE schemaname='public' ORDER BY 1")
    found = {}
    for table in tables:
        rows = await fetch(url, f"SELECT t::text AS text FROM {demo_seed.quote(table['name'])} t ORDER BY 1")
        found[table["name"]] = [row["text"] for row in rows]
    return found


async def test_switch_off_or_unknown_writes_nothing(database_owner_url, seeding, monkeypatch):
    before = await everything(database_owner_url)
    monkeypatch.delenv(demo_seed.SWITCH)
    assert await demo_seed.apply(seed_settings(database_owner_url)) == {}
    monkeypatch.setenv(demo_seed.SWITCH, "true")
    assert await demo_seed.apply(seed_settings(database_owner_url)) == {}
    monkeypatch.setenv(demo_seed.SWITCH, demo_seed.REMOVE_VALUE)
    assert await demo_seed.apply(seed_settings(database_owner_url)) == {"remove": {"removed": 0, "kept": 0}}
    assert await everything(database_owner_url) == before


async def test_the_made_up_brands_profile_is_published_once_and_recorded(database_owner_url, seeding):
    data, brand = json.loads((DEMO / demo_seed.CUSTOMIZATION_FILE).read_text()), demo_seed.customization_brand()
    key, settings = demo_seed.customization_key("directory"), seed_settings(database_owner_url)
    before = await everything(database_owner_url)
    assert await demo_seed.apply(settings) == {STEP: counts(created=ENTRIES)}
    rows = await fetch(database_owner_url, "SELECT * FROM directory_profiles")
    assert len(rows) == ENTRIES
    row = next(item for item in rows if item["organization_id"] == brand.id)
    assert (row["organization_id"], row["revision"], row["capabilities"], row["published"]) == (
        brand.id, 1, ["customization"], True)
    assert {name: row[name] for name in FIELDS} == {name: data["brand"][name] for name in FIELDS}
    # Only the profile and its record entry: no command receipt, no event, no buyer choice.
    seeded = await everything(database_owner_url)
    assert {name for name in seeded if seeded[name] != before[name]} == {"directory_profiles", demo_seed.LEDGER}
    recorded = await ledger(database_owner_url)
    assert len(recorded) == ENTRIES
    assert recorded[("directory_profiles", demo_seed.row_key({"organization_id": brand.id}))] == key
    # A rerun writes nothing.
    assert await demo_seed.apply(settings) == {STEP: counts(kept=ENTRIES)}
    assert await everything(database_owner_url) == seeded


async def test_watch_servicing_lists_every_demo_business_that_services_watches(database_owner_url, seeding):
    assert await demo_seed.apply(seed_settings(database_owner_url)) == {STEP: counts(created=ENTRIES)}
    # What the directory's servicing list selects: published profiles offering anything besides customization.
    rows = await fetch(database_owner_url, """SELECT * FROM directory_profiles WHERE published AND EXISTS(
        SELECT 1 FROM unnest(capabilities) capability WHERE capability!='customization')""")
    assert len(shops()) == ENTRIES - 1
    assert {row["organization_id"] for row in rows} == {item.id for item in shops()}
    for row in rows:
        # Only what the public facts support, worded in both languages, with a public page to reach the business.
        assert row["capabilities"] == ["maintenance"] and row["revision"] == 1
        assert row["contact"].startswith("https://")
        assert "not an offer from the business" in row["scope_en"]
        assert all(any("\u0600" <= letter <= "\u06ff" for letter in row[name])
                   for name in ("visit_ar", "scope_ar"))


async def test_a_profile_it_did_not_create_is_never_touched(database_owner_url, seeding, capsys):
    brand = demo_seed.customization_brand()
    conn = await asyncpg.connect(database_owner_url)
    try:
        await conn.execute("""INSERT INTO directory_profiles(organization_id,revision,capabilities,contact,visit_en,
            visit_ar,scope_en,scope_ar,published) VALUES($1,3,'{repair}','x','x','x','x','x',false)""", brand.id)
    finally:
        await conn.close()
    select = "SELECT t::text AS text FROM directory_profiles t WHERE organization_id=$1"
    before = await fetch(database_owner_url, select, brand.id)
    for changes in ({"created": ENTRIES - 1}, {"kept": ENTRIES - 1}):
        assert await demo_seed.apply(seed_settings(database_owner_url)) == {STEP: counts(foreign=1, **changes)}
    assert await fetch(database_owner_url, select, brand.id) == before
    key = demo_seed.customization_key("directory")
    log = capsys.readouterr().err
    assert f"DEMO SEED service-operations-directory: foreign {key}: the profile id is already in use\n" in log
    assert "DEMO SEED seed: partial; not finished: L11.directory\n" in log


async def test_the_step_never_waits_for_a_profile_write_in_progress(database_owner_url, seeding):
    brand = demo_seed.customization_brand()
    conn = await asyncpg.connect(database_owner_url)
    try:
        async with conn.transaction():
            # The profile write's own lock, held by a write for this brand right now.
            await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", f"directory:{brand.id}")
            result = await demo_seed.apply(seed_settings(database_owner_url))
    finally:
        await conn.close()
    assert result == {STEP: {"skipped": "busy"}}
    assert await ledger(database_owner_url) == {}
    assert await demo_seed.apply(seed_settings(database_owner_url)) == {STEP: counts(created=ENTRIES)}


async def test_removal_keeps_the_profile_while_a_buyer_has_chosen_it(database_owner_url, seeding, monkeypatch):
    brand, settings = demo_seed.customization_brand(), seed_settings(database_owner_url)
    before = await everything(database_owner_url)
    assert await demo_seed.apply(settings) == {STEP: counts(created=ENTRIES)}
    buyer = uuid4()
    conn = await asyncpg.connect(database_owner_url)
    try:
        await conn.execute("""INSERT INTO directory_choices(actor_id,id,organization_id,capability,purpose,revision,
            profile_revision) VALUES($1,$2,$3,'customization','customization',1,1)""", buyer, uuid4(), brand.id)
    finally:
        await conn.close()
    monkeypatch.setenv(demo_seed.SWITCH, demo_seed.REMOVE_VALUE)
    assert await demo_seed.apply(settings) == {"remove": {"removed": ENTRIES - 1, "kept": 1}}
    assert len(await ledger(database_owner_url)) == 1
    await fetch(database_owner_url, "DELETE FROM directory_choices WHERE actor_id=$1", buyer)
    assert await demo_seed.apply(settings) == {"remove": {"removed": 1, "kept": 0}}
    assert await everything(database_owner_url) == before


async def test_the_pre_deploy_step_runs_the_seed_after_its_migrations(database_owner_url):
    environment = {**os.environ, "BT_DATABASE_URL": database_owner_url, demo_seed.SWITCH: demo_seed.SWITCH_VALUE,
                   "BT_SERVICE_NAME": "service-operations", "BT_DEMO_ROOT": str(DEMO)}
    command = [sys.executable, "-m", "service_app.migrate"]
    for created, kept in ((ENTRIES, 0), (0, ENTRIES)):
        step = await asyncio.to_thread(
            subprocess.run, command, cwd=RUNTIME, env=environment, capture_output=True, text=True, timeout=90
        )
        assert step.returncode == 0, step.stderr
        assert f"DEMO SEED L11.directory: created={created} foreign=0 kept={kept}\n" in step.stderr
        assert "DEMO SEED seed: complete\n" in step.stderr
    # Unset, the step only migrates.
    del environment[demo_seed.SWITCH]
    step = await asyncio.to_thread(
        subprocess.run, command, cwd=RUNTIME, env=environment, capture_output=True, text=True, timeout=90
    )
    assert step.returncode == 0 and "DEMO SEED" not in step.stderr
    assert len(await fetch(database_owner_url, "SELECT 1 FROM directory_profiles")) == ENTRIES
