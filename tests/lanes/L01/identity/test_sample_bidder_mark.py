import asyncio
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import asyncpg
import pytest
from service_app.mark_sample_bidder import MarkDenied, ROLE, mark


async def account(pool, email, status='active'):
    subject = uuid4()
    await pool.execute("INSERT INTO identity_accounts(id,email,display_name,password_hash,status) VALUES($1,$2,'Sample','not-a-login',$3)",
        subject, email, status)
    return subject


async def session(pool, subject):
    await pool.execute('INSERT INTO identity_sessions(id,subject_id,expires_at) VALUES($1,$2,$3)',
        uuid4(), subject, datetime.now(timezone.utc) + timedelta(hours=1))


async def current_roles(pool, subject):
    # The same active-grant read the principal projection turns into roles.
    rows = await pool.fetch('SELECT role FROM identity_access_grants WHERE subject_id=$1 AND revoked_at IS NULL', subject)
    return {row['role'] for row in rows}


async def audit(pool, action):
    return await pool.fetchval("SELECT count(*) FROM identity_security_audit WHERE action=$1 AND outcome='accepted'", action)


@pytest.mark.asyncio
async def test_sample_bidder_mark_is_audited_current_and_repeatable(database_url):
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=3)
    try:
        subject = await account(pool, 'bidder@example.test')
        other = await account(pool, 'buyer@example.test')
        results = await asyncio.gather(mark(pool, ' BIDDER@example.test '), mark(pool, 'bidder@example.test'))
        assert sorted(changed for _, changed in results) == [False, True]
        assert {sid for sid, _ in results} == {str(subject)}
        grant = await pool.fetchrow('SELECT * FROM identity_access_grants WHERE subject_id=$1', subject)
        assert grant['role'] == ROLE and grant['organization_id'] is None and list(grant['permissions']) == []
        assert await current_roles(pool, subject) == {ROLE}
        assert await current_roles(pool, other) == set()
        assert await pool.fetchval('SELECT access_revision FROM identity_accounts WHERE id=$1', subject) == 2
        assert await pool.fetchval('SELECT access_revision FROM identity_accounts WHERE id=$1', other) == 1
        assert await audit(pool, 'sample-bidder.grant') == 1
        assert await pool.fetchval('SELECT resource_id FROM identity_security_audit') == subject
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_sample_bidder_unmark_revokes_the_role_and_ends_its_sessions(database_url):
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=1)
    try:
        subject = await account(pool, 'bidder@example.test')
        other = await account(pool, 'buyer@example.test')
        await mark(pool, 'bidder@example.test')
        await session(pool, subject)
        await session(pool, other)
        assert await mark(pool, 'bidder@example.test', revoke=True) == (str(subject), True)
        assert await current_roles(pool, subject) == set()
        assert await pool.fetchval('SELECT count(*) FROM identity_sessions WHERE subject_id=$1 AND revoked_at IS NULL', subject) == 0
        assert await pool.fetchval('SELECT count(*) FROM identity_sessions WHERE subject_id=$1 AND revoked_at IS NULL', other) == 1
        assert await pool.fetchval('SELECT access_revision FROM identity_accounts WHERE id=$1', subject) == 3
        assert await mark(pool, 'bidder@example.test', revoke=True) == (str(subject), False)
        assert await pool.fetchval('SELECT access_revision FROM identity_accounts WHERE id=$1', subject) == 3
        assert await audit(pool, 'sample-bidder.revoke') == 1
        assert await mark(pool, 'bidder@example.test') == (str(subject), True)
        assert await current_roles(pool, subject) == {ROLE}
        assert await audit(pool, 'sample-bidder.grant') == 2
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_sample_bidder_mark_needs_an_active_registered_sign_in(database_url):
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=1)
    try:
        await account(pool, 'held@example.test', status='suspended')
        for email in ('absent@example.test', 'held@example.test', '', 'not-an-email'):
            with pytest.raises(MarkDenied):
                await mark(pool, email)
        assert await pool.fetchval('SELECT count(*) FROM identity_access_grants') == 0
        assert await pool.fetchval('SELECT count(*) FROM identity_security_audit') == 0
        assert await pool.fetchval('SELECT max(access_revision) FROM identity_accounts') == 1
    finally:
        await pool.close()
