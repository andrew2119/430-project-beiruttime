"""The business notice migration adds exactly its two tables, and its downgrade removes exactly them and its own ledger row."""
from pathlib import Path
import asyncpg
import pytest
from bt_runtime.app import db

MODULE = Path(__file__).resolve().parent
MODULES = MODULE.parent
STEP = 'L07.business-notices/L07_0001_business_notices.sql'
TABLES = {'l07_business_notices', 'l07_business_notice_operations'}
ROW = '''INSERT INTO l07_business_notices(id,organization_id,source,occurrence_id,kind,request_hash,resource_id,
    resource_revision,event_time)
    VALUES('07000000-0000-4000-8000-0000000000b1','07000000-0000-4000-8000-0000000000b2','service-operations','made-up',
           'business_chosen',repeat('a',64),'07000000-0000-4000-8000-0000000000b3',1,now())'''


async def snapshot(url):
    conn = await asyncpg.connect(url)
    try:
        tables = {row['tablename'] for row in await conn.fetch("SELECT tablename FROM pg_tables WHERE schemaname='public'")}
        counts = {table: await conn.fetchval(f'SELECT count(*) FROM "{table}"') for table in sorted(tables)}
        ledger = {row['step_id']: row['checksum'] for row in await conn.fetch('SELECT step_id,checksum FROM migration_ledger')}
        return tables, counts, ledger
    finally:
        await conn.close()


async def run(url, sql):
    conn = await asyncpg.connect(url)
    try:
        await conn.execute(sql)
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_upgrade_downgrade_upgrade_touches_only_its_own_tables(database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    await run(database_owner_url, '''INSERT INTO l07_notice_preferences(owner_id,optional_enabled,revision)
        VALUES('07000000-0000-4000-8000-0000000000a1',true,1)''')
    await run(database_owner_url, ROW)
    tables, counts, ledger = await snapshot(database_owner_url)
    assert TABLES <= tables and STEP in ledger
    await run(database_owner_url, (MODULE / 'downgrade/L07_0001_business_notices.sql').read_text())
    down_tables, down_counts, down_ledger = await snapshot(database_owner_url)
    assert tables - down_tables == TABLES and down_tables <= tables
    assert set(ledger) - set(down_ledger) == {STEP}
    assert {key: value for key, value in ledger.items() if key != STEP} == down_ledger
    assert {table: counts[table] for table in down_tables if table != 'migration_ledger'} == {
        table: count for table, count in down_counts.items() if table != 'migration_ledger'}
    assert down_counts['l07_notice_preferences'] == 1
    await db.migrate(database_owner_url, MODULES)
    up_tables, up_counts, up_ledger = await snapshot(database_owner_url)
    assert up_tables == tables and up_ledger == ledger
    assert up_counts == {**counts, 'l07_business_notices': 0}


@pytest.mark.asyncio
async def test_downgrade_twice_is_harmless(database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    downgrade = (MODULE / 'downgrade/L07_0001_business_notices.sql').read_text()
    await run(database_owner_url, downgrade)
    once = await snapshot(database_owner_url)
    await run(database_owner_url, downgrade)
    assert await snapshot(database_owner_url) == once


@pytest.mark.asyncio
async def test_running_the_migration_again_changes_nothing(database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    await run(database_owner_url, ROW)
    before = await snapshot(database_owner_url)
    await run(database_owner_url, (MODULE / 'migrations/L07_0001_business_notices.sql').read_text())
    assert await snapshot(database_owner_url) == before


@pytest.mark.asyncio
async def test_runtime_role_cannot_rewrite_its_ledger_row(database_url, database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await run(database_url, f"DELETE FROM migration_ledger WHERE step_id='{STEP}'")
    conn = await asyncpg.connect(database_url)
    try:
        await conn.execute(ROW)
        assert await conn.fetchval('SELECT count(*) FROM l07_business_notices') == 1
    finally:
        await conn.close()
