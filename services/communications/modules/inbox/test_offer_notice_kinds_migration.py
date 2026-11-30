"""The offer notice step only widens the inbox kind list: every older kind stays allowed and no row changes."""
import re
from pathlib import Path
from uuid import uuid4
import asyncpg
import pytest
from bt_runtime.app import db

MODULE = Path(__file__).resolve().parent
MODULES = MODULE.parent
STEP = MODULE / 'migrations/L07_0004_offer_notices.sql'
PREVIOUS = MODULE / 'migrations/L07_0003_bid_bridge.sql'
OLD_KINDS = ('quote_ready', 'bid_accepted', 'outbid', 'reservation_ready', 'payment_required', 'case_update')
OFFER_KINDS = ('offer_received', 'offer_accepted', 'offer_declined', 'offer_countered')


def allowed(sql):
    [listed] = re.findall(r"ADD CONSTRAINT l07_notices_kind_check CHECK\(kind IN \(([^)]*)\)\)", sql)
    return tuple(item.strip().strip("'") for item in listed.split(','))


async def insert(conn, kind):
    await conn.execute('''INSERT INTO l07_notices(id,recipient_id,source,occurrence_id,kind,resource_id,
        resource_owner_id,resource_revision,event_time,required,sample)
        VALUES($1,$2,'pricing',$3,$4,$5,$2,1,now(),true,true)''', uuid4(), uuid4(), 'kind-check:' + kind, kind, uuid4())


async def rows(conn):
    return [dict(row) for row in await conn.fetch('SELECT * FROM l07_notices ORDER BY id')]


def test_the_step_is_the_previous_list_exactly_plus_the_four_offer_kinds():
    assert allowed(PREVIOUS.read_text()) == OLD_KINDS
    assert allowed(STEP.read_text()) == (*OLD_KINDS, *OFFER_KINDS)


def test_the_step_writes_no_row_and_can_run_again():
    statements = [line for line in STEP.read_text().splitlines() if line.strip() and not line.startswith('--')]
    assert statements == ['ALTER TABLE l07_notices DROP CONSTRAINT IF EXISTS l07_notices_kind_check;',
                          'ALTER TABLE l07_notices ADD CONSTRAINT l07_notices_kind_check CHECK(kind IN ('
                          + ','.join(f"'{kind}'" for kind in (*OLD_KINDS, *OFFER_KINDS)) + '));']


@pytest.mark.asyncio
async def test_every_old_kind_and_each_offer_kind_is_allowed_and_nothing_else(database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    conn = await asyncpg.connect(database_owner_url)
    try:
        for kind in (*OLD_KINDS, *OFFER_KINDS):
            await insert(conn, kind)
        with pytest.raises(asyncpg.CheckViolationError):
            await insert(conn, 'offer_lost')
        assert sorted(row['kind'] for row in await rows(conn)) == sorted((*OLD_KINDS, *OFFER_KINDS))
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_running_the_step_again_keeps_every_row_and_the_same_check(database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    conn = await asyncpg.connect(database_owner_url)
    check = "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='l07_notices_kind_check'"
    try:
        for kind in (*OLD_KINDS, *OFFER_KINDS):
            await insert(conn, kind)
        before, definition = await rows(conn), await conn.fetchval(check)
        await conn.execute(STEP.read_text())
        await conn.execute(STEP.read_text())
        assert await rows(conn) == before
        assert await conn.fetchval(check) == definition
        assert await conn.fetchval("SELECT count(*) FROM pg_constraint WHERE conname='l07_notices_kind_check'") == 1
    finally:
        await conn.close()
