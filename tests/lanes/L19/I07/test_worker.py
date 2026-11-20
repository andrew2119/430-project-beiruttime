"""The scheduled worker repeats bounded passes until shutdown."""
import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
import service_app
from bt_runtime.modules import discover

RUNTIME = Path(service_app.__file__).resolve().parent.parent
MODULES = RUNTIME / 'modules'
if not MODULES.is_dir():
    MODULES = RUNTIME.parent / 'modules'


@pytest.mark.asyncio
async def test_worker_honors_runtime_stop(monkeypatch):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    relay = module.load('worker.py:relay')
    worker = __import__(relay.__module__, fromlist=['relay'])
    stop = asyncio.Event()
    calls = []

    async def tick(app):
        calls.append(app)
        stop.set()

    monkeypatch.setattr(worker, 'tick', tick)
    app = SimpleNamespace()
    await relay(app, stop)
    await relay(app, stop)
    assert calls == [app]


@pytest.mark.asyncio
async def test_expiry_releases_first_account_before_locking_next(database_url, monkeypatch):
    from datetime import datetime, timedelta, timezone
    from uuid import UUID

    from bt_runtime.app.db import create_pool, unit_of_work
    from service_app.identity import lock_accounts

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    tick = module.load('worker.py:tick')
    worker = __import__(tick.__module__, fromlist=['tick'])
    cleanup_parts = worker.cleanup_parts
    invoke = module.load('postgres.py:invoke')
    admit = module.load('exports.py:admit')
    lower, higher = UUID(int=1), UUID(int=2)
    first, second = 'test-expiry-first', 'test-expiry-second'
    first_cleaned = asyncio.Event()
    pool = await create_pool(database_url)

    async def observe_cleanup(tx, operation):
        await cleanup_parts(tx, operation)
        if operation == first:
            first_cleaned.set()

    monkeypatch.setattr(worker, 'cleanup_parts', observe_cleanup)
    try:
        async with unit_of_work(pool) as tx:
            for operation, account in ((first, higher), (second, lower)):
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""",
                    account, f'{operation}@example.invalid')
                await invoke(tx, 'create', [operation, str(account), str(account), None, 'export', 0,
                                           datetime.now(timezone.utc)], operator='test-operator')
                await admit(tx, operation, 'identity', b'test-expiring-part', 1)
            await tx.execute('UPDATE identity_data_export_parts SET expires_at=$1',
                             datetime.now(timezone.utc) - timedelta(seconds=1))

        app = SimpleNamespace(state=SimpleNamespace(pool=pool))
        async with asyncio.TaskGroup() as tasks:
            async with unit_of_work(pool) as tx:
                await tx.execute("SET LOCAL lock_timeout = '3s'")
                await lock_accounts(tx, lower)
                tasks.create_task(tick(app))
                await asyncio.wait_for(first_cleaned.wait(), timeout=3)
                # Assignment locks the lower account before requesting the higher one.
                await lock_accounts(tx, lower, higher)
                assert await tx.fetchval('SELECT operation_id FROM identity_data_part_removals') == first

        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT count(*) FROM identity_data_export_parts') == 0
            assert await tx.fetchval(
                'SELECT array_agg(operation_id ORDER BY operation_id) FROM identity_data_part_removals',
            ) == [first, second]
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_worker_prunes_removal_references_at_utc_anniversary(database_url):
    from uuid import uuid4

    from bt_runtime.app.db import create_pool, unit_of_work

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    tick = module.load('worker.py:tick')
    invoke = module.load('postgres.py:invoke')
    from datetime import datetime, timedelta, timezone

    pool = await create_pool(database_url)
    old, current, subject = uuid4(), uuid4(), uuid4()
    operation = 'test-expired-part-removal'
    scope = [operation, str(subject), str(subject), None]
    now = datetime.now(timezone.utc)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_data_tombstones
                (source,object_id,subject_id,removed_at,source_revision) VALUES
                ('l02_listing_reviews',$1,$3,now()-interval '1 year 1 day',1),
                ('identity_private_evidence',$2,$3,now()-interval '1 year'+interval '1 day',1)""",
                old, current, subject)
            await invoke(tx, 'create', [*scope, 'export', 0, now - timedelta(days=370)], operator='test-operator')
            await tx.execute("""INSERT INTO identity_data_part_removals
                (operation_id,domain,sha256,command_revision,removed_at) VALUES
                ($1,'catalog','test-digest',1,now()-interval '1 year 1 day'),
                ($1,'orders','test-digest',1,now()-interval '1 year'+interval '1 day')""", operation)
            active_hold = uuid4()
            await tx.execute("""INSERT INTO identity_data_source_authority
                (operation_id,source,object_id,body,settled_at) VALUES
                ($1,'identity_private_evidence',$2,'{"decision":"remove"}',now()-interval '1 year 1 day'),
                ($1,'identity_private_evidence',$3,'{"decision":"remove"}',now()-interval '1 year'+interval '1 day'),
                ($1,'identity_private_evidence',$4,'{"decision":"retain","expires_at":"2024-01-01T00:00:00Z"}',NULL)""",
                operation, old, current, active_hold)
        await tick(SimpleNamespace(state=SimpleNamespace(pool=pool)))
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT array_agg(object_id) FROM identity_data_tombstones') == [current]
            assert {row['object_id'] for row in await tx.fetch(
                'SELECT object_id FROM identity_data_source_authority',
            )} == {current, active_hold}
            assert await tx.fetchval('SELECT array_agg(domain) FROM identity_data_part_removals') == ['orders']
            result = await invoke(tx, 'lookup', [*scope, now], operator=None)
            assert result['operation_id'] == operation and not result['export_available']
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('organization_scoped, orders_audit', [(False, False), (True, False), (False, True), (True, True)])
@pytest.mark.parametrize('recheck_delayed', [False, True])
async def test_accepted_deletion_completes_after_access_revocation(
    database_url, organization_scoped, orders_audit, recheck_delayed, monkeypatch,
):
    import json
    from datetime import datetime, timedelta, timezone
    from uuid import uuid4

    from fastapi import HTTPException

    from bt_contracts_core.errors import PublicError
    from bt_contracts_core.models import EventEnvelope
    from bt_events import enqueue
    from bt_runtime.app.db import create_pool, unit_of_work
    from service_app.data_delivery import DataRequestRelay, IdentityCommandClient

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    recover = module.load('routes.py:recover_dispatch')
    recovery = module.load('routes.py:Recovery')
    consume = module.load('transport.py:consume_event')
    locked_operation = module.load('scope.py:locked_operation')
    tick = module.load('worker.py:tick')
    removals = module.load('routes.py:producer_removals')
    change_assignment = module.load('restore_assignments.py:change_assignment')
    assignment = module.load('restore_assignments.py:RestoreAssignment')
    domains = module.load('policy.py:DOMAINS')
    stamp = module.load('policy.py:stamp')
    pool = await create_pool(database_url)
    subject, organization, listing, photo, operator, reader = (uuid4() for _ in range(6))
    operation = 'test-delete-after-revocation'
    scope = [operation, str(subject), str(subject), str(organization) if organization_scoped else None]
    async def live_actor(tx, request, *, lock):
        return {'id': request.actor}, None

    monkeypatch.setattr(__import__(recover.__module__, fromlist=['recover_dispatch']), 'live_actor', live_actor)
    monkeypatch.setattr(__import__(change_assignment.__module__, fromlist=['live_actor']), 'live_actor', live_actor)

    def request(actor, organization_id=scope[-1]):
        query = {'organization_id': organization_id} if organization_id else {}
        return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)), actor=actor,
                               query_params=query, state=SimpleNamespace(request_id='test-removal-reader'))
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-requester@example.invalid','Test requester','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-recovery@example.invalid','Test operator','test-password-hash')""", operator)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES(gen_random_uuid(),$1,'operator',ARRAY['identity.data-requests.oversight'])""", operator)
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-removal-reader@example.invalid','Test reader','test-password-hash')""", reader)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES(gen_random_uuid(),$1,'test-reader',ARRAY['identity.data-requests.restore'])""", reader)
            if organization_scoped:
                await tx.execute("""INSERT INTO l02_businesses
                    (id,legal_name,public_name,kind,capabilities,assurance_reference,created_by)
                    VALUES($1,'Test business','Test business','dealer','{}','test-assurance',$2)""",
                    organization, subject)
                await tx.execute("""INSERT INTO l02_memberships
                    (id,business_id,subject_id,capabilities,intervention_scope)
                    VALUES(gen_random_uuid(),$1,$2,ARRAY['business.records.read'],'test-scope')""", organization, subject)
                await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role)
                    VALUES(gen_random_uuid(),$1,$2,'dealer')""", subject, organization)
                await tx.execute("""INSERT INTO l02_memberships(id,business_id,subject_id,capabilities,intervention_scope)
                    VALUES(gen_random_uuid(),$1,$2,'{}','test-reader-scope')""", organization, reader)
                await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role)
                    VALUES(gen_random_uuid(),$1,$2,'dealer')""", reader, organization)
                binding = json.dumps({'actor_id': str(subject), 'organization_id': str(organization)})
                proof = json.dumps({'state': 'approved', 'revision': 3, 'evidence_ref': str(photo),
                                    'submitted_at': (datetime.now(timezone.utc) - timedelta(days=35)).isoformat()})
                await tx.execute('''INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                    VALUES($1,$2::jsonb,$3::jsonb,'test-photo')''', listing, binding, proof)
                await tx.execute('''INSERT INTO l02_listing_review_audit(listing_id,action,revision,created_at)
                    VALUES($1,'decide',3,now()-interval '32 days')''', listing)
            else:
                await tx.execute('''INSERT INTO identity_l19_possession(listing_id,subject_id,proof)
                    VALUES($1,$2,'{}')''', listing, subject)
                await tx.execute('''INSERT INTO identity_l19_possession_photos
                    (id,listing_id,subject_id,challenge_id,content,created_at)
                    VALUES($1,$2,$3,gen_random_uuid(),'test-photo',now()-interval '8 days')''',
                    photo, listing, subject)
            await invoke(tx, 'create', [*scope, 'delete', 0, datetime.now(timezone.utc) - timedelta(days=31)],
                         operator=str(operator))
            commands = await invoke(tx, 'dispatch', scope, operator=str(operator))
            command = next(item for item in commands if item['domain'] == 'identity')
            event = EventEnvelope(type='data-requests.command.v1', source='identity',
                subject=str(subject), request_id='test-source-delivery', data=command)
            await enqueue(tx, event, ['data-request:identity'])
            await tx.execute('UPDATE outbox SET attempts=5 WHERE event_id=$1', event.id)
            await tx.execute('UPDATE identity_data_outbox SET attempts=5 WHERE id=$1', command['command_id'])
            if organization_scoped:
                await tx.execute("UPDATE l02_memberships SET state='revoked' WHERE subject_id=$1", subject)
            else:
                await tx.execute("UPDATE identity_accounts SET status='suspended' WHERE id=$1", subject)
        async with unit_of_work(pool) as tx:
            with pytest.raises(HTTPException) as denied:
                await locked_operation(tx, operation)
            assert denied.value.status_code == 403
        client = IdentityCommandClient(pool, consume)
        relay = DataRequestRelay(pool, {'data-request:identity': client}, headers=lambda destination: {})
        assert await relay.tick() == 0
        await recover(operation, recovery(expected_revision=1), request(operator))
        with pytest.raises(PublicError) as unassigned:
            await removals(operation, request(reader))
        assert unassigned.value.status == 403
        grant = assignment(command_id=uuid4(), reader_id=reader, expected_revision=0,
                           reason='Verify acknowledged removals')
        assert await change_assignment(operation, grant, request(operator)) == {'revision': 1}
        assert await change_assignment(operation, grant, request(operator)) == {'revision': 1}
        if organization_scoped:
            with pytest.raises(PublicError) as wrong_scope:
                await removals(operation, request(reader, None))
            assert wrong_scope.value.status == 403
        async with unit_of_work(pool) as tx:
            row = await tx.fetchrow('SELECT attempts,envelope FROM outbox WHERE event_id=$1', event.id)
            assert row['attempts'] == 0
            assert json.loads(row['envelope'])['data'] == command
        assert await relay.tick() == 1
        for domain in domains:
            if domain == 'identity':
                continue
            receipt = dict(receipt_id=f'test-delete-{domain}', domain=domain, operation_id=operation,
                           expected_revision=1, source_revision=1, facts_revision=1, policy_revision='D31.v1',
                           state='deleted', reasons=[], next_review_at=None, obligations_closed_at=None)
            if orders_audit and domain == 'orders':
                receipt.update(state='retained', reasons=['audit'],
                               next_review_at=stamp(datetime.now(timezone.utc) + timedelta(days=1)))
            assert await consume(pool, EventEnvelope(type=f'data-requests.{domain}.receipt.v1', source=domain,
                subject=str(subject), request_id='test-domain-receipt', data=receipt))
        app = SimpleNamespace(state=SimpleNamespace(pool=pool))
        if recheck_delayed:
            async with unit_of_work(pool) as tx:
                await tx.execute("""UPDATE identity_data_requests SET source_recheck_at=now()+interval '5 minutes'
                    WHERE id=$1""", operation)
            await tick(app)
            before = await removals(operation, request(reader))
            assert before['tombstones'] == []
            async with unit_of_work(pool) as tx:
                assert not await tx.fetchval('SELECT 1 FROM identity_data_tombstones WHERE object_id=$1', photo)
        async with unit_of_work(pool) as tx:
            await tx.execute('UPDATE identity_data_requests SET source_recheck_at=now() WHERE id=$1', operation)
        await tick(app)
        async with unit_of_work(pool) as tx:
            row = await tx.fetchrow('SELECT body,source_recheck_at FROM identity_data_requests WHERE id=$1',
                                    operation)
            body = json.loads(row['body'])
            assert body['organization_id'] == scope[-1]
            receipt = body['domains']['identity']
            if organization_scoped:
                assert body['state'] == 'held'
                assert receipt['state'] == 'retained' and receipt['reasons'] == ['audit']
                assert datetime.fromisoformat(receipt['next_review_at']) > datetime.now(timezone.utc)
                assert row['source_recheck_at'] is None
                membership = await tx.fetchrow(
                    'SELECT state,capabilities FROM l02_memberships WHERE subject_id=$1', subject)
                assert tuple(membership.values()) == ('revoked', ['business.records.read'])
            else:
                assert body['state'] == ('held' if orders_audit else 'complete')
                assert receipt['state'] == 'redacted'
                assert row['source_recheck_at'] is None
                assert await tx.fetchval('SELECT email FROM identity_accounts WHERE id=$1', subject) == (
                    f'redacted:{subject}')
            if orders_audit:
                assert body['domains']['orders']['state'] == 'retained'
                assert body['domains']['orders']['reasons'] == ['audit']
            tombstone = await tx.fetchrow('''SELECT subject_id,organization_id
                FROM identity_data_tombstones WHERE object_id=$1''', photo)
            assert tuple(tombstone.values()) == (subject, scope[-1])
        facts = await removals(operation, request(reader))
        assert facts['operation_id'] == operation
        assert facts['subject_id'] == str(subject)
        assert facts['organization_id'] == scope[-1]
        removal, = facts['tombstones']
        assert set(removal) == {'source', 'object_id', 'source_revision', 'removed_at'}
        assert removal['object_id'] == str(photo)
        assert removal['source_revision'] == (3 if organization_scoped else 1)

        byte_read = module.load('routes.py:producer_facts')
        with pytest.raises(PublicError) as denied:
            await byte_read(operation, request(reader), include_bytes=True)
        assert denied.value.status == 403
        session_read = module.load('routes.py:producer_session_facts')
        selection = module.load('routes.py:SessionSelection')
        with pytest.raises(PublicError) as denied:
            await session_read(operation, selection(session_ids=[uuid4()]), request(reader))
        assert denied.value.status == 403
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval("""SELECT 1 FROM identity_security_audit WHERE actor_id=$1
                AND resource_id=$2 AND action='data-request.removals.read'""", reader, subject)
            await tx.execute('UPDATE identity_access_grants SET revoked_at=now() WHERE subject_id=$1 AND organization_id IS NULL',
                             reader)
        with pytest.raises(PublicError) as revoked:
            await removals(operation, request(reader))
        assert revoked.value.status == 403
    finally:
        await pool.close()
