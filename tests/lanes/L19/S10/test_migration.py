"""The authorized work migration adds exactly its three tables, and its downgrade removes exactly them and its own ledger row."""
from pathlib import Path
import asyncpg
import pytest
from bt_runtime.app import db

ROOT = Path(__file__).resolve().parents[4]
MODULES = ROOT / 'services/service-operations/modules'
MODULE = MODULES / 'authorized-work'
STEP = 'L19.authorized-work/L19_0002_authorized_work_records.sql'
TABLES = {'l19_authorized_work_operations', 'l19_authorized_work_rejections', 'l19_authorized_work_jobs'}
ROW = '''INSERT INTO l19_authorized_work_jobs(subject_id,organization_id,revision,paused)
    VALUES('19000000-0000-4000-8000-0000000000c1','19000000-0000-4000-8000-0000000000c2',1,false)'''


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
    await run(database_owner_url, '''INSERT INTO technical_intakes(id,organization_id,order_id,author_id,state,private_record)
        VALUES('19000000-0000-4000-8000-0000000000a1','19000000-0000-4000-8000-0000000000a2','19000000-0000-4000-8000-0000000000a3',
               '19000000-0000-4000-8000-0000000000a4','awaiting_intake','{}'::jsonb)''')
    await run(database_owner_url, ROW)
    tables, counts, ledger = await snapshot(database_owner_url)
    assert TABLES <= tables and STEP in ledger
    await run(database_owner_url, (MODULE / 'downgrade/L19_0002_authorized_work_records.sql').read_text())
    down_tables, down_counts, down_ledger = await snapshot(database_owner_url)
    assert tables - down_tables == TABLES and down_tables <= tables
    assert set(ledger) - set(down_ledger) == {STEP}
    assert {key: value for key, value in ledger.items() if key != STEP} == down_ledger
    assert {table: counts[table] for table in down_tables if table != 'migration_ledger'} == {
        table: count for table, count in down_counts.items() if table != 'migration_ledger'}
    assert down_counts['technical_intakes'] == 1
    await db.migrate(database_owner_url, MODULES)
    up_tables, up_counts, up_ledger = await snapshot(database_owner_url)
    assert up_tables == tables and up_ledger == ledger
    assert up_counts == {**counts, 'l19_authorized_work_jobs': 0}


@pytest.mark.asyncio
async def test_downgrade_twice_is_harmless(database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    downgrade = (MODULE / 'downgrade/L19_0002_authorized_work_records.sql').read_text()
    await run(database_owner_url, downgrade)
    once = await snapshot(database_owner_url)
    await run(database_owner_url, downgrade)
    assert await snapshot(database_owner_url) == once


@pytest.mark.asyncio
async def test_running_the_migration_again_changes_nothing(database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    await run(database_owner_url, ROW)
    before = await snapshot(database_owner_url)
    await run(database_owner_url, (MODULE / 'migrations/L19_0002_authorized_work_records.sql').read_text())
    assert await snapshot(database_owner_url) == before


@pytest.mark.asyncio
async def test_the_earlier_local_store_file_is_never_applied(database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    tables, _, ledger = await snapshot(database_owner_url)
    assert 'L19.authorized-work/L19_0001_authorized_work.sql' not in ledger
    assert not tables & {'l19_work_operations', 'l19_work_rejections', 'l19_work_jobs'}


@pytest.mark.asyncio
async def test_runtime_role_cannot_rewrite_its_ledger_row(database_url, database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await run(database_url, f"DELETE FROM migration_ledger WHERE step_id='{STEP}'")
    conn = await asyncpg.connect(database_url)
    try:
        await conn.execute(ROW)
        assert await conn.fetchval('SELECT count(*) FROM l19_authorized_work_jobs') == 1
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_the_quality_check_migration_adds_one_table_reruns_and_comes_out_alone(database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    await run(database_owner_url, ROW)
    before = await snapshot(database_owner_url)
    migration = (MODULE / 'migrations/L19_0004_job_quality_checks.sql').read_text()
    await run(database_owner_url, migration)
    assert await snapshot(database_owner_url) == before
    downgrade = (MODULE / 'downgrade/L19_0004_job_quality_checks.sql').read_text()
    await run(database_owner_url, downgrade)
    await run(database_owner_url, downgrade)
    tables, counts, ledger = await snapshot(database_owner_url)
    step = 'L19.authorized-work/L19_0004_job_quality_checks.sql'
    assert before[0] - tables == {'l19_authorized_work_checks'} and tables <= before[0]
    assert set(before[2]) - set(ledger) == {step}
    assert counts['l19_authorized_work_jobs'] == 1
    await db.migrate(database_owner_url, MODULES)
    assert await snapshot(database_owner_url) == before
