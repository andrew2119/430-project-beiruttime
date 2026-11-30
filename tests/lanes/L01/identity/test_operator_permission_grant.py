from uuid import uuid4

import asyncpg
import pytest
from bt_runtime.app.db import migration_steps
from service_app.bootstrap_operator import bootstrap

STEP = 'L01.operator-permissions/L01_0001_operator_service_permissions.sql'
REQUEST = 'operator-service-permissions-v1'
PERFORM = 'private-inspection.perform'
MODERATE = 'listing-questions.moderate'
REVIEW = 'disputes.review'
# What a later migration runs to take back exactly the grants this one added.
WAY_BACK = """UPDATE identity_access_grants SET revoked_at=now() WHERE revoked_at IS NULL AND id IN
    (SELECT resource_id FROM identity_security_audit WHERE request_id=$1 AND action='operator.permission.grant')"""


def migration():
    return next(sql for name, _, sql in migration_steps() if name == STEP)


async def account(pool, name, status='active'):
    subject = uuid4()
    await pool.execute("INSERT INTO identity_accounts(id,email,display_name,password_hash,status) VALUES($1,$2,'Sample','not-a-login',$3)",
        subject, name + '@example.test', status)
    return subject


async def grant(pool, subject, role, permissions, organization=None, revoked=False):
    await pool.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role,permissions,revoked_at)
        VALUES($1,$2,$3,$4,$5,CASE WHEN $6::boolean THEN now() END)""",
        uuid4(), subject, organization, role, permissions, revoked)


async def table(pool, name):
    return [dict(row) for row in await pool.fetch(f'SELECT * FROM {name} ORDER BY id')]


@pytest.mark.asyncio
async def test_each_current_platform_operator_gains_only_what_they_lack(database_url):
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=1)
    try:
        lacking = await account(pool, 'lacking')
        await grant(pool, lacking, 'operator', ['moderation.review'])
        await grant(pool, lacking, 'operator', ['audit.references.read'])
        # A business-level holding is not a platform-level one.
        await grant(pool, lacking, 'seller', [PERFORM, REVIEW], organization=uuid4())
        partial = await account(pool, 'partial')
        await grant(pool, partial, 'operator', [PERFORM])
        # Neither is a revoked holding.
        await grant(pool, partial, 'operator', [MODERATE], revoked=True)
        holding = await account(pool, 'holding')
        await grant(pool, holding, 'operator', [PERFORM, MODERATE, REVIEW])
        former = await account(pool, 'former')
        await grant(pool, former, 'operator', ['moderation.review'], revoked=True)
        suspended = await account(pool, 'suspended', status='suspended')
        await grant(pool, suspended, 'operator', ['moderation.review'])
        member = await account(pool, 'member')
        await grant(pool, member, 'operator', ['moderation.review'], organization=uuid4())
        seller = await account(pool, 'seller')
        await grant(pool, seller, 'private_seller', ['identity.listings.publish'])
        # A caller may send the same request id; their audit row names a grant of their choosing.
        chosen = await pool.fetchval('SELECT id FROM identity_access_grants WHERE subject_id=$1', seller)
        await pool.execute("""INSERT INTO identity_security_audit(id,actor_id,resource_id,action,outcome,request_id)
            VALUES($1,$2,$3,'private-seller.evidence','denied',$4)""", uuid4(), seller, chosen, REQUEST)
        callers = await table(pool, 'identity_security_audit')
        grants_before = await table(pool, 'identity_access_grants')
        accounts_before = await table(pool, 'identity_accounts')

        await pool.execute(migration())

        existing = {row['id'] for row in grants_before}
        grants = await table(pool, 'identity_access_grants')
        added = [row for row in grants if row['id'] not in existing]
        assert sorted((str(row['subject_id']), row['permissions']) for row in added) == sorted([
            (str(lacking), [MODERATE]), (str(lacking), [PERFORM]), (str(lacking), [REVIEW]),
            (str(partial), [MODERATE]), (str(partial), [REVIEW])])
        assert {(row['organization_id'], row['role'], row['revoked_at']) for row in added} == {(None, 'operator', None)}
        assert [row for row in grants if row['id'] in existing] == grants_before
        assert await table(pool, 'identity_accounts') == accounts_before
        audit = await table(pool, 'identity_security_audit')
        written = [row for row in audit if row not in callers]
        assert [row for row in audit if row in callers] == callers
        assert {(row['actor_id'], row['action'], row['outcome'], row['request_id']) for row in written} == {
            (None, 'operator.permission.grant', 'accepted', REQUEST)}
        # One audit row per added grant.
        assert sorted(str(row['resource_id']) for row in written) == sorted(str(row['id']) for row in added)

        await pool.execute(migration())

        assert await table(pool, 'identity_access_grants') == grants
        assert await table(pool, 'identity_security_audit') == audit

        await pool.execute(WAY_BACK, REQUEST)

        after = await table(pool, 'identity_access_grants')
        assert [row for row in after if row['id'] in existing] == grants_before
        assert all(row['revoked_at'] is not None for row in after if row['id'] not in existing)
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_a_new_environment_gets_them_from_the_first_operator_bootstrap(database_url):
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=1)
    try:
        assert await pool.fetchval('SELECT count(*) FROM migration_ledger WHERE step_id=$1', STEP) == 1
        assert await table(pool, 'identity_access_grants') == []
        assert await table(pool, 'identity_security_audit') == []
        subject = await account(pool, 'first')
        await bootstrap(pool, 'first@example.test', 'Initial local operator authorization')
        grants = await table(pool, 'identity_access_grants')
        assert [row['subject_id'] for row in grants] == [subject]
        assert {PERFORM, MODERATE, REVIEW} <= set(grants[0]['permissions'])

        await pool.execute(migration())

        assert await table(pool, 'identity_access_grants') == grants
    finally:
        await pool.close()
