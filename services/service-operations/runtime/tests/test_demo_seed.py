"""Deploy-applied demo seed against a real, migrated Service Operations database (hosted CI).

Covers the made-up customization brand's directory profile: what it writes and records, a rerun, a profile it did
not create, a profile write in progress, removal, and the real pre-deploy step.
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
FIELDS = ("contact", "visit_en", "visit_ar", "scope_en", "scope_ar")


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
    assert await demo_seed.apply(settings) == {STEP: counts(created=1)}
    rows = await fetch(database_owner_url, "SELECT * FROM directory_profiles")
    assert len(rows) == 1
    row = rows[0]
    assert (row["organization_id"], row["revision"], row["capabilities"], row["published"]) == (
        brand.id, 1, ["customization"], True)
    assert {name: row[name] for name in FIELDS} == {name: data["brand"][name] for name in FIELDS}
    # Only the profile and its record entry: no command receipt, no event, no buyer choice.
    seeded = await everything(database_owner_url)
    assert {name for name in seeded if seeded[name] != before[name]} == {"directory_profiles", demo_seed.LEDGER}
    assert await ledger(database_owner_url) == {
        ("directory_profiles", demo_seed.row_key({"organization_id": brand.id})): key}
    # A rerun writes nothing.
    assert await demo_seed.apply(settings) == {STEP: counts(kept=1)}
    assert await everything(database_owner_url) == seeded


async def test_a_profile_it_did_not_create_is_never_touched(database_owner_url, seeding, capsys):
    brand = demo_seed.customization_brand()
    conn = await asyncpg.connect(database_owner_url)
    try:
        await conn.execute("""INSERT INTO directory_profiles(organization_id,revision,capabilities,contact,visit_en,
            visit_ar,scope_en,scope_ar,published) VALUES($1,3,'{repair}','x','x','x','x','x',false)""", brand.id)
    finally:
        await conn.close()
    before = await everything(database_owner_url)
    for _ in range(2):
        assert await demo_seed.apply(seed_settings(database_owner_url)) == {STEP: counts(foreign=1)}
    assert await everything(database_owner_url) == before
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
    assert await demo_seed.apply(seed_settings(database_owner_url)) == {STEP: counts(created=1)}


async def test_removal_keeps_the_profile_while_a_buyer_has_chosen_it(database_owner_url, seeding, monkeypatch):
    brand, settings = demo_seed.customization_brand(), seed_settings(database_owner_url)
    before = await everything(database_owner_url)
    assert await demo_seed.apply(settings) == {STEP: counts(created=1)}
    buyer = uuid4()
    conn = await asyncpg.connect(database_owner_url)
    try:
        await conn.execute("""INSERT INTO directory_choices(actor_id,id,organization_id,capability,purpose,revision,
            profile_revision) VALUES($1,$2,$3,'customization','customization',1,1)""", buyer, uuid4(), brand.id)
    finally:
        await conn.close()
    monkeypatch.setenv(demo_seed.SWITCH, demo_seed.REMOVE_VALUE)
    assert await demo_seed.apply(settings) == {"remove": {"removed": 0, "kept": 1}}
    assert len(await ledger(database_owner_url)) == 1
    await fetch(database_owner_url, "DELETE FROM directory_choices WHERE actor_id=$1", buyer)
    assert await demo_seed.apply(settings) == {"remove": {"removed": 1, "kept": 0}}
    assert await everything(database_owner_url) == before


async def test_the_pre_deploy_step_runs_the_seed_after_its_migrations(database_owner_url):
    environment = {**os.environ, "BT_DATABASE_URL": database_owner_url, demo_seed.SWITCH: demo_seed.SWITCH_VALUE,
                   "BT_SERVICE_NAME": "service-operations", "BT_DEMO_ROOT": str(DEMO)}
    command = [sys.executable, "-m", "service_app.migrate"]
    for created, kept in ((1, 0), (0, 1)):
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
    assert len(await fetch(database_owner_url, "SELECT 1 FROM directory_profiles")) == 1
