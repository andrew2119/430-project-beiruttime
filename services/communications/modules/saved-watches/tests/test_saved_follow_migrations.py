"""The three saved and followed migrations add only their own tables, and each downgrade removes exactly them and its ledger row."""
from pathlib import Path

import asyncpg
import pytest
from service_app import database

pytest_plugins = ['bt_runtime.testing']
MODULES = Path(__file__).resolve().parents[2]
CASES = [
    ('saved-watches/postgres/L22_0101_saved_watches', 'L22.saved-watches/L22_0101_saved_watches.sql',
     {'l22_saved_watches', 'l22_saved_watch_operations', 'l22_saved_watch_alerts'}),
    ('saved-searches/migrations/L22_0001_saved_searches', 'L22.saved-searches/L22_0001_saved_searches.sql',
     {'l22_saved_searches', 'l22_search_operations', 'l22_match_deliveries', 'l22_match_notices'}),
    ('seller-follows/postgres/L22_0101_seller_follows', 'L22.seller-follows/L22_0101_seller_follows.sql',
     {'l22_follows', 'l22_follow_operations', 'l22_follow_notices'}),
]
# L22_0001 for saved searches runs once, held by the ledger; L22_0002 is its file that may run again.
SEARCH_PRESENT = ('saved-searches/migrations/L22_0002_saved_searches_present',
                  'L22.saved-searches/L22_0002_saved_searches_present.sql')
RERUNNABLE = [(SEARCH_PRESENT[0], SEARCH_PRESENT[1], case[2]) if case[0].startswith('saved-searches/') else case
              for case in CASES]


async def snapshot(url):
    conn = await asyncpg.connect(url)
    try:
        tables = {row['tablename'] for row in await conn.fetch("SELECT tablename FROM pg_tables WHERE schemaname='public'")}
        rows = {table: await conn.fetchval(f'SELECT count(*)||md5(coalesce(string_agg(x::text,\'|\' ORDER BY x::text),\'\')) FROM "{table}" x')
                for table in sorted(tables - {'migration_ledger'})}
        ledger = {row['step_id']: row['checksum'] for row in await conn.fetch('SELECT step_id,checksum FROM migration_ledger')}
        indexes = {row['indexname']: (row['tablename'], row['indexdef']) for row in await conn.fetch(
            "SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public'")}
        return tables, rows, ledger, indexes
    finally:
        await conn.close()


async def ready(url):
    pool = await database.create_pool(url, 1)
    try:
        return await database.ready(pool)
    finally:
        await pool.close()


async def run(url, sql):
    conn = await asyncpg.connect(url)
    try:
        async with conn.transaction():
            await conn.execute(sql)
    finally:
        await conn.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('stem,step,owned', CASES)
async def test_downgrade_and_upgrade_touch_only_their_own_tables(database_owner_url, stem, step, owned):
    downgrade = (MODULES / f'{stem}.down.sql').read_text()
    # The service's own migrator, so the ledger holds everything the live service expects.
    await database.migrate(database_owner_url)
    assert await ready(database_owner_url)
    tables, rows, ledger, indexes = await snapshot(database_owner_url)
    assert owned <= tables and step in ledger
    others = {name: index for name, index in indexes.items() if index[0] not in owned}
    assert {index[0] for index in indexes.values()} >= owned
    await run(database_owner_url, downgrade)
    down_tables, down_rows, down_ledger, down_indexes = await snapshot(database_owner_url)
    assert tables - down_tables == owned and down_tables <= tables
    assert {key: value for key, value in ledger.items() if key != step} == down_ledger
    assert down_rows == {table: value for table, value in rows.items() if table not in owned}
    assert down_indexes == others
    await run(database_owner_url, downgrade)
    assert await snapshot(database_owner_url) == (down_tables, down_rows, down_ledger, down_indexes)
    await database.migrate(database_owner_url)
    up_tables, up_rows, up_ledger, up_indexes = await snapshot(database_owner_url)
    assert up_tables == tables and up_ledger == ledger and up_indexes == indexes
    assert {table: value for table, value in up_rows.items() if table not in owned} == down_rows
    assert all(up_rows[table].startswith('0') for table in owned)
    assert await ready(database_owner_url)


@pytest.mark.asyncio
@pytest.mark.parametrize('stem,step,owned', RERUNNABLE)
async def test_each_migration_file_can_run_again_without_change(database_owner_url, stem, step, owned):
    await database.migrate(database_owner_url)
    before = await snapshot(database_owner_url)
    await run(database_owner_url, (MODULES / f'{stem}.sql').read_text())
    assert await snapshot(database_owner_url) == before


@pytest.mark.asyncio
async def test_a_database_that_recorded_the_first_search_step_takes_only_the_second(database_owner_url):
    await database.migrate(database_owner_url)
    before = await snapshot(database_owner_url)
    await run(database_owner_url, (MODULES / f'{SEARCH_PRESENT[0]}.down.sql').read_text())
    assert SEARCH_PRESENT[1] not in (await snapshot(database_owner_url))[2]
    await database.migrate(database_owner_url)
    assert await snapshot(database_owner_url) == before
    assert await ready(database_owner_url)


@pytest.mark.asyncio
@pytest.mark.parametrize('stem,step,owned', CASES)
async def test_the_running_service_can_use_but_not_remove_the_tables(database_url, stem, step, owned):
    conn = await asyncpg.connect(database_url)
    try:
        for table in owned:
            for privilege in ('SELECT', 'INSERT', 'UPDATE', 'DELETE'):
                assert await conn.fetchval('SELECT has_table_privilege(current_user, $1, $2)', table, privilege)
    finally:
        await conn.close()
    with pytest.raises(asyncpg.InsufficientPrivilegeError):
        await run(database_url, f"DELETE FROM migration_ledger WHERE step_id='{step}'")
    for table in owned:
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await run(database_url, f'DROP TABLE {table} CASCADE')
