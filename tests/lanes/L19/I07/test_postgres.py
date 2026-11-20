"""The mounted coordinator keeps immutable retries across real transactions."""
from datetime import datetime, timezone
from pathlib import Path

import pytest
import service_app
from bt_runtime.app.db import create_pool, unit_of_work
from bt_runtime.modules import discover

pytest_plugins = ['bt_runtime.testing']

RUNTIME = Path(service_app.__file__).resolve().parent.parent
MODULES = RUNTIME / 'modules'
if not MODULES.is_dir():
    MODULES = RUNTIME.parent / 'modules'


@pytest.mark.asyncio
async def test_postgres_request_and_outbox_survive_reentry(database_url):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    pool = await create_pool(database_url)
    args = ['test-operation', 'test-subject', 'test-subject', None]
    now = datetime.now(timezone.utc)
    try:
        async with unit_of_work(pool) as tx:
            created = await invoke(tx, 'create', [*args, 'delete', 0, now], operator='test-operator')
        async with unit_of_work(pool) as tx:
            repeated = await invoke(tx, 'create', [*args, 'delete', 0, now], operator='test-operator')
            first = await invoke(tx, 'dispatch', args, operator='test-operator')
        async with unit_of_work(pool) as tx:
            second = await invoke(tx, 'dispatch', args, operator='test-operator')
            assert await tx.fetchval('SELECT count(*) FROM identity_data_requests') == 1
            assert await tx.fetchval('SELECT count(*) FROM identity_data_outbox WHERE attempts=0') == 9
        assert created == repeated
        assert first == second
        assert len({item['command_id'] for item in first}) == 9
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_private_export_assembly_delivery_and_acknowledged_expiry(database_url):
    import base64
    import hashlib
    import json
    from datetime import timedelta
    from uuid import UUID, uuid4

    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    admit = module.load('exports.py:admit')
    assemble = module.load('exports.py:assemble')
    cleanup = module.load('exports.py:cleanup')
    identity_export = module.load('exports.py:identity_export')
    verify = module.load('exports.py:verify_attachment')
    remove = module.load('source.py:remove_object')
    domains = module.load('policy.py:DOMAINS')
    pool = await create_pool(database_url)
    subject = str(uuid4())
    scope = ['test-export-operation', subject, subject, None]
    now = datetime.now(timezone.utc)
    first, second = uuid4(), uuid4()
    source = 'l02_listing_reviews'
    photo = b'test-review-photo'
    objects = [dict(source=source, id=str(photo_id), sha256=hashlib.sha256(photo).hexdigest(),
                    content_base64=base64.b64encode(photo).decode()) for photo_id in (first, second)]
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-assembly@example.invalid','Test person','test-password-hash')""", UUID(subject))
            await invoke(tx, 'create', [*scope, 'export', 0, now], operator='test-operator')
            for photo_id in (first, second):
                await tx.execute('''INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                    VALUES($1,$2::jsonb,$3::jsonb,$4)''', uuid4(), json.dumps({'actor_id': subject}),
                    json.dumps({'evidence_ref': str(photo_id), 'revision': 1}), photo)
            for domain in domains:
                content = ('test-private-content-' + domain).encode()
                if domain == 'identity':
                    content = await identity_export(tx, subject, None)
                elif domain == 'catalog':
                    content = b'x' * (20 * 1024 * 1024)
                await admit(tx, scope[0], domain, content, 1)
                await admit(tx, scope[0], domain, content, 1)
                receipt = dict(receipt_id='test-receipt-' + domain, domain=domain,
                               operation_id=scope[0], expected_revision=1, source_revision=1,
                               facts_revision=1, policy_revision='D31.v1', state='exported',
                               reasons=[], next_review_at=None, obligations_closed_at=None)
                await invoke(tx, 'acknowledge', [*scope, domain, receipt, now], operator='test-operator')
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', scope[0]))
            await remove(tx, source, first, subject, None, 1, scope[0])
            await assemble(tx, body)
            refs = await invoke(tx, 'download_refs', [*scope, now], operator='test-operator')
            content = await tx.fetchval('SELECT content FROM identity_data_exports WHERE operation_id=$1', scope[0])
            assert len(content) > 25 * 1024 * 1024
            parts = {part['domain']: part for part in json.loads(content)['parts']}
            assert set(parts) == set(domains)
            captured = json.loads(base64.b64decode(parts['identity']['content_base64']))
            assert captured == {'schema_version': 'identity-self-service-export.v2',
                                'membership': None,
                                'profile': {'email': 'test-assembly@example.invalid', 'display_name': 'Test person',
                                            'verified_email': None, 'verified_phone': None},
                                'private_evidence': 'redacted'}
            assert all(item['content_base64'] not in json.dumps(captured) for item in objects)
            verify(scope[0], content, refs[0]['size'])
            await remove(tx, source, second, subject, None, 1, scope[0])
            verify(scope[0], content, refs[0]['size'])
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', scope[0]))
            body['export_expires_at'] = (now - timedelta(seconds=1)).isoformat().replace('+00:00', 'Z')
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', scope[0], json.dumps(body))
            with pytest.raises(ValueError, match='denied'):
                await invoke(tx, 'download_refs', [*scope, now], operator='test-operator')
            retry = await invoke(tx, 'create', [*scope, 'export', 0, now], operator=None)
            assert retry == await invoke(tx, 'lookup', [*scope, now], operator=None)
            assert retry['operation_id'] == scope[0]
            assert not retry['export_available']
            assert retry['next_action'] == 'remove_export_files'
            await cleanup(tx, body)
            await cleanup(tx, body)
            removed = await tx.fetchrow('SELECT content,removed_at FROM identity_data_exports WHERE operation_id=$1', scope[0])
            assert removed['content'] is None and removed['removed_at'] is not None
            public = await invoke(tx, 'lookup', [*scope, now], operator='test-operator')
            assert not public['export_available']
            with pytest.raises(HTTPException):
                await admit(tx, scope[0], 'identity', b'test-replaced-export', 1)
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('microsecond', [0, 123000])
async def test_invalidated_export_migration_preserves_expiry_and_enables_removal(database_url, microsecond):
    import json
    from datetime import timedelta

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    migration = next(path for path in module.migrations if path.name == 'L19_0040_invalidated_exports.sql')
    invoke = module.load('postgres.py:invoke')
    cleanup = module.load('exports.py:cleanup')
    stamp = module.load('policy.py:stamp')
    pool = await create_pool(database_url)
    operation = 'test-invalidated-export'
    now = datetime.now(timezone.utc)
    expires_at = stamp((now - timedelta(seconds=2)).replace(microsecond=microsecond))
    try:
        async with unit_of_work(pool) as tx:
            await invoke(tx, 'create', [operation, 'test-subject', 'test-subject', None,
                                       'export', 0, now - timedelta(days=2)], operator='test-operator')
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            content = b'test-private-export'
            body.update(state='partial', export_available=True, export_expires_at=expires_at,
                        _files=[{'ref': 'assembled-export', 'size': len(content)}])
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            await tx.execute('INSERT INTO identity_data_exports(operation_id,content) VALUES($1,$2)',
                             operation, content)
            await tx.execute(migration.read_text())
            updated = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            assert updated['export_expires_at'] == expires_at
            assert not updated['export_available']
            await cleanup(tx, updated)
        async with unit_of_work(pool) as tx:
            removed = await tx.fetchrow('SELECT content,removed_at FROM identity_data_exports WHERE operation_id=$1',
                                        operation)
            assert removed['content'] is None and removed['removed_at'] is not None
            acknowledged = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1',
                                                        operation))
            assert acknowledged['_files'] == []
            assert acknowledged['_removed_files'] == ['assembled-export']
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_incomplete_parts_expire_with_durable_acknowledgement(database_url):
    from datetime import timedelta

    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    admit = module.load('exports.py:admit')
    cleanup = module.load('exports.py:cleanup_parts')
    pool = await create_pool(database_url)
    operation = 'test-incomplete-export'
    submitted = datetime.now(timezone.utc) - timedelta(days=2)
    try:
        async with unit_of_work(pool) as tx:
            await invoke(tx, 'create', [operation, 'test-subject', 'test-subject', None,
                                       'export', 0, submitted], operator='test-operator')
            await admit(tx, operation, 'identity', b'test-private-part', 1)
            assert await tx.fetchval('SELECT expires_at FROM identity_data_export_parts') == (
                submitted + timedelta(days=7))
            await cleanup(tx, operation)
            await admit(tx, operation, 'catalog', b'test-day-two-part', 1)
            assert await tx.fetchval('SELECT count(*) FROM identity_data_export_parts') == 2
            await tx.execute("UPDATE identity_data_export_parts SET expires_at=now()-interval '1 second'")
        async with unit_of_work(pool) as tx:
            await cleanup(tx, operation)
            await cleanup(tx, operation)
            assert await tx.fetchval('SELECT count(*) FROM identity_data_export_parts') == 0
            receipts = await tx.fetch('SELECT * FROM identity_data_part_removals WHERE operation_id=$1', operation)
            assert {receipt['domain'] for receipt in receipts} == {'identity', 'catalog'}
            assert all(receipt['command_revision'] == 1 and receipt['removed_at'] for receipt in receipts)
        async with unit_of_work(pool) as tx:
            with pytest.raises(HTTPException):
                await admit(tx, operation, 'pricing', b'test-late-part', 1)
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_creation_publishes_once_and_rolls_back_with_delivery(database_url, monkeypatch):
    import asyncio
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from uuid import uuid4

    from bt_contracts_core.errors import PublicError

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    call = module.load('routes.py:call')
    command = module.load('routes.py:command')
    model = module.load('routes.py:Command')
    routes = __import__(call.__module__, fromlist=['call'])
    pool = await create_pool(database_url)
    subject, operator = uuid4(), uuid4()
    published = []

    class Transaction:
        def __init__(self, tx):
            self.tx = tx

        def __getattr__(self, name):
            return getattr(self.tx, name)

        async def fetchval(self, sql, *args):
            if 'SELECT g.subject_id' in sql:
                return operator
            return await self.tx.fetchval(sql, *args)

    @asynccontextmanager
    async def transaction(pool, *, lock_key=None):
        async with unit_of_work(pool, lock_key=lock_key) as tx:
            yield Transaction(tx)

    async def actor(tx, request, **kwargs):
        return {'id': request.subject}, None

    async def publish(tx, event, destinations):
        published.append((event, destinations))
        if event.data['operation_id'] == 'test-rollback':
            raise RuntimeError('test-publication-interrupted')

    monkeypatch.setattr(routes, 'unit_of_work', transaction)
    monkeypatch.setattr(routes, 'live_actor', actor)
    monkeypatch.setattr(routes, 'enqueue', publish)
    request = SimpleNamespace(query_params={}, app=SimpleNamespace(state=SimpleNamespace(pool=pool)),
                              state=SimpleNamespace(request_id='test-publication'), subject=subject)

    async def create(operation, caller=request):
        body = model(schema_version='data-requests.v1', operation_id=operation, kind='delete', expected_revision=0)
        return await command(body, caller)

    try:
        first = await create('test-publish')
        repeated = await create('test-publish')
        assert first == repeated
        assert len(published) == 9
        assert len({str(event.id) for event, _ in published}) == 9
        assert {destinations[0].removeprefix('data-request:') for _, destinations in published} == set(module.load('policy.py:DOMAINS'))
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT count(*) FROM identity_data_outbox WHERE attempts=0') == 9
        with pytest.raises(RuntimeError, match='test-publication-interrupted'):
            await create('test-rollback')
        async with unit_of_work(pool) as tx:
            assert not await tx.fetchval("SELECT 1 FROM identity_data_requests WHERE id='test-rollback'")
        other = SimpleNamespace(**{**vars(request), 'subject': uuid4()})
        results = await asyncio.gather(create('test-conflict'), create('test-conflict', other),
                                       return_exceptions=True)
        winner, = (item for item in results if isinstance(item, dict))
        conflict, = (item for item in results if isinstance(item, PublicError))
        assert conflict.status == 409
        assert winner['subject_id'] in {str(subject), str(other.subject)}
        assert sum(event.data['operation_id'] == 'test-conflict' for event, _ in published) == 9
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('http_accepted, failed_receipt', [(False, False), (True, False), (True, True)])
async def test_delivery_exhausts_and_recovers_same_command(database_url, monkeypatch, http_accepted, failed_receipt):
    import asyncio
    import json
    from types import SimpleNamespace
    from uuid import uuid4

    from bt_bulkheads import Unavailable
    from bt_contracts_core.models import EventEnvelope
    from bt_events import enqueue
    from fastapi import HTTPException
    from service_app.data_delivery import DataRequestRelay

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    pool = await create_pool(database_url)
    recover = module.load('routes.py:recover_dispatch')
    recovery = module.load('routes.py:Recovery')
    takeover = module.load('oversight.py:take_over')
    takeover_body = module.load('oversight.py:Takeover')
    oversight = __import__(takeover.__module__, fromlist=['take_over'])
    from bt_contracts_core.errors import PublicError
    consume = module.load('transport.py:consume_event')
    routes = __import__(recover.__module__, fromlist=['recover_dispatch'])
    attempted = []

    async def live_actor(tx, request, *, lock):
        return {'id': request.operator}, None

    monkeypatch.setattr(routes, 'live_actor', live_actor)
    monkeypatch.setattr(oversight, 'live_actor', live_actor)

    async def request(*args, **kwargs):
        attempted.append(kwargs['json']['id'])
        return SimpleNamespace(status_code=202) if http_accepted else Unavailable('catalog', 'network')

    try:
        async with unit_of_work(pool) as tx:
            subject, operator = uuid4(), uuid4()
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-relay@example.invalid','Test relay','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-relay-operator@example.invalid','Test operator','test-password-hash')""", operator)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES($1,$2,'operator',ARRAY['identity.membership.manage'])""", uuid4(), operator)
            scope = ['test-bounded-delivery', str(subject), str(subject), None]
            await invoke(tx, 'create', [*scope, 'delete', 0, datetime.now(timezone.utc)], operator=str(operator))
            commands = await invoke(tx, 'dispatch', scope, operator=str(operator))
            command = next(c for c in commands if c['domain'] == 'catalog')
            event = EventEnvelope(id=uuid4(), type='data-requests.command.v1', source='identity',
                                  subject=str(subject), request_id='test-delivery', data=command)
            await enqueue(tx, event, ['data-request:catalog'])
        relay = DataRequestRelay(pool, {'data-request:catalog': SimpleNamespace(timeout=1, request=request)},
                                 headers=lambda destination: {})
        payload = dict(receipt_id='test-relay-receipt', domain='catalog', operation_id=scope[0],
                       expected_revision=1, source_revision=2, facts_revision=2, policy_revision='D31.v1',
                       state='deleted', reasons=[], next_review_at=None, obligations_closed_at=None)

        def receipt(data):
            return EventEnvelope(type='data-requests.catalog.receipt.v1', source='catalog',
                                 subject=str(subject), request_id='test-receipt', data=data)

        if failed_receipt:
            await relay.tick()
            failed = receipt({**payload, 'receipt_id': 'test-failed-receipt', 'state': 'failed',
                              'source_revision': 1, 'facts_revision': 1})
            assert await consume(pool, failed)
            assert not await consume(pool, failed)
            async with unit_of_work(pool) as tx:
                assert await tx.fetchval('SELECT delivered_at FROM outbox WHERE event_id=$1', event.id) is None
                assert await tx.fetchval('SELECT attempts FROM outbox WHERE event_id=$1', event.id) == 1
        for _ in range(3 if failed_receipt else 4):
            async with unit_of_work(pool) as tx:
                await tx.execute('UPDATE outbox SET available_at=now()')
            await relay.tick()
        async with unit_of_work(pool) as tx:
            await tx.execute('UPDATE outbox SET available_at=now()')
        async with unit_of_work(pool) as tx:
            await tx.fetchval('SELECT id FROM identity_data_requests WHERE id=$1 FOR UPDATE', scope[0])
            assert await asyncio.wait_for(relay.tick(), timeout=0.5) == 0
            assert len(attempted) == 4
            assert not await tx.fetchval('SELECT leased_until FROM outbox WHERE event_id=$1', event.id)
        for _ in range(3):
            await relay.tick()
        assert len(attempted) == 5
        assert len(set(attempted)) == 1
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT attempts FROM identity_data_outbox WHERE id=$1', command['command_id']) == 5
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', scope[0]))
            assert body['next_actor'] == 'operator'
            assert await tx.fetchval('SELECT delivered_at FROM outbox WHERE event_id=$1', event.id) is None
        replacement = uuid4()
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-successor@example.invalid','Test person','test-password-hash')""", replacement)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES(gen_random_uuid(),$1,'data-requests:oversight',ARRAY['identity.data-requests.oversight'])""",
                replacement)
        req = SimpleNamespace(operator=replacement, app=SimpleNamespace(state=SimpleNamespace(pool=pool)),
                              state=SimpleNamespace(request_id='test-takeover'))
        transfer = takeover_body(command_id=uuid4(), expected_revision=body['revision'],
                                 reason='Restore oversight for exhausted dispatch')
        with pytest.raises(PublicError) as conflict:
            await takeover(scope[0], transfer, req)
        assert conflict.value.status == 409
        async with unit_of_work(pool) as tx:
            await tx.execute('UPDATE identity_access_grants SET revoked_at=now() WHERE subject_id=$1', operator)
        with pytest.raises(PublicError) as stale:
            await takeover(scope[0], transfer.model_copy(update={'expected_revision': body['revision'] - 1}), req)
        assert stale.value.code == 'stale'
        handoff = await takeover(scope[0], transfer, req)
        assert handoff == {'revision': body['revision'] + 1}
        assert await takeover(scope[0], transfer, req) == handoff
        with pytest.raises(PublicError) as conflict:
            await takeover(scope[0], transfer.model_copy(update={'reason': 'Different reason for the transfer'}), req)
        assert conflict.value.status == 409
        async with unit_of_work(pool) as tx:
            audit = await tx.fetchrow('SELECT * FROM identity_data_oversight_transfers WHERE command_id=$1',
                                      transfer.command_id)
            assert (audit['previous_operator_id'], audit['operator_id'], audit['reason']) == (
                operator, replacement, transfer.reason)
            assert await tx.fetchval('SELECT attempts FROM outbox WHERE event_id=$1', event.id) == 5
        await recover(scope[0], recovery(expected_revision=handoff['revision']), req)
        await relay.tick()
        assert attempted == [str(event.id)] * 6

        with pytest.raises(HTTPException):
            await consume(pool, receipt({**payload, 'expected_revision': 2}))
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT delivered_at FROM outbox WHERE event_id=$1', event.id) is None
        accepted = receipt(payload)
        assert await consume(pool, accepted)
        assert not await consume(pool, accepted)
        async with unit_of_work(pool) as tx:
            await tx.execute('UPDATE outbox SET available_at=now()')
            assert await tx.fetchval('SELECT delivered_at FROM outbox WHERE event_id=$1', event.id)
        assert await relay.tick() == 0
        assert len(attempted) == 6

        async with unit_of_work(pool) as tx:
            assert await tx.fetchval(
                'SELECT command_revision FROM identity_data_outbox WHERE id=$1', command['command_id']
            ) == command['expected_revision']
            commands = await invoke(tx, 'dispatch', scope, operator=None)
            assert all(item['domain'] != 'catalog' for item in commands)
            if failed_receipt:
                # Reproduce the missing command binding left by an earlier release.
                await tx.execute('DELETE FROM identity_data_outbox WHERE id=$1', command['command_id'])
                migration = next(path for path in module.migrations if path.name.startswith('L19_0038_'))
                await tx.execute(migration.read_text())
        hold = receipt({**payload, 'receipt_id': 'test-new-custody-receipt',
                        'source_revision': 3, 'facts_revision': 3, 'state': 'retained',
                        'reasons': ['custody'], 'next_review_at': '2099-01-01T00:00:00Z'})
        assert await consume(pool, hold)
        assert not await consume(pool, hold)
        async with unit_of_work(pool) as tx:
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', scope[0]))
            assert body['state'] == 'held'
            assert body['domains']['catalog']['reasons'] == ['custody']
            assert await tx.fetchval('SELECT delivered_at FROM outbox WHERE event_id=$1', event.id)
        assert await relay.tick() == 0
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_current_source_admission_removes_bytes_and_retains_acknowledgement(database_url):
    import hashlib
    import json
    from datetime import timedelta
    from types import SimpleNamespace
    from uuid import uuid4

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    remove = module.load('source.py:remove')
    stamp = module.load('policy.py:stamp')
    retention = module.load('transport.py:retention_decision')
    subject, application, evidence = uuid4(), uuid4(), uuid4()
    content = b'test-private-evidence-bytes'
    digest = hashlib.sha256(content).hexdigest()
    operation = 'test-source-removal'
    pool = await create_pool(database_url)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute('''INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-source@example.invalid','Test person','test-password-hash')''', subject)
            await tx.execute('''INSERT INTO identity_private_applications
                (id,subject_id,revision,status,identity_name,contact,payout_reference)
                VALUES($1,$2,1,'pending','Test person','test-contact','DEMO-test-payout')''', application, subject)
            await tx.execute('''INSERT INTO identity_private_evidence
                (id,application_id,subject_id,kind,content,sha256) VALUES($1,$2,$3,'identity',$4,$5)''',
                evidence, application, subject, content, digest)
            await invoke(tx, 'create', [operation, str(subject), str(subject), None, 'delete', 0,
                                       datetime.now(timezone.utc)], operator='test-operator')
            assert not await remove(tx, operation, subject)
            assert await tx.fetchval('SELECT content FROM identity_private_evidence WHERE id=$1', evidence) == content
            decision = dict(operation_id=operation, source='identity_private_evidence', object_id=str(evidence),
                            subject_id=str(subject), revision=1, sha256=digest, decision='remove',
                            expires_at=(datetime.now(timezone.utc) + timedelta(seconds=60)).isoformat())
            await retention(tx, SimpleNamespace(data=decision, subject=str(subject)))
            assert await tx.fetchval('SELECT content FROM identity_private_evidence WHERE id=$1', evidence) == content
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            assert body['domains']['identity']['state'] == 'failed'
            domains = module.load('policy.py:DOMAINS')
            past = datetime.now(timezone.utc) - timedelta(days=31)
            body['due_at'] = stamp(past)
            body['domains'].update({domain: {'state': 'deleted', 'reasons': []}
                                    for domain in domains if domain != 'identity'})
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            # Even with closed domain obligations and a due request, a pending review protects the bytes.
            assert not await remove(tx, operation, subject)
            reviewer, review = uuid4(), uuid4()
            await tx.execute("UPDATE identity_private_applications SET status='rejected',revision=2 WHERE id=$1",
                             application)
            await tx.execute("""INSERT INTO l02_private_reviews
                (id,application_id,applicant_id,reviewer_id,application_revision,state)
                VALUES($1,$2,$3,$4,2,'rejected')""", review, application, subject, reviewer)
            await tx.execute("""INSERT INTO l02_private_review_history
                (review_id,actor_id,revision,state,reason,created_at)
                VALUES($1,$2,1,'rejected','Test final review',$3)""", review, reviewer, past)
            body['domains']['orders']['reasons'] = ['custody']
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            assert not await remove(tx, operation, subject)
            body['domains']['orders']['reasons'] = []
            body['due_at'] = stamp(datetime.now(timezone.utc) + timedelta(days=1))
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            assert not await remove(tx, operation, subject)
            body['due_at'] = stamp(past)
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            held = {**decision, 'revision': 2, 'decision': 'retain'}
            await retention(tx, SimpleNamespace(data=held, subject=str(subject)))
            await tx.execute("""UPDATE identity_data_source_authority
                SET body=jsonb_set(body::jsonb,'{expires_at}',to_jsonb(now()-interval '1 second'))::text
                WHERE operation_id=$1""", operation)
            reconcile = module.load('scheduled_retention.py:reconcile')
            await reconcile(tx, 'identity_private_evidence', evidence, subject, None)
            assert not await remove(tx, operation, subject)
            assert await tx.fetchval('SELECT content FROM identity_private_evidence WHERE id=$1', evidence) == content
            authorize = module.load('source.py:authorize')
            released = {**decision, 'revision': 3}
            before_release = datetime.now(timezone.utc)
            await authorize(tx, SimpleNamespace(data=released))
            assert not await remove(tx, operation, subject)
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            assert datetime.fromisoformat(body['due_at']) >= before_release + timedelta(days=30)
            body['due_at'] = stamp(past)
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            assert await remove(tx, operation, subject)
            assert await tx.fetchval('SELECT content FROM identity_private_evidence WHERE id=$1', evidence) is None
        async with unit_of_work(pool) as tx:
            ack = await tx.fetchrow('SELECT * FROM identity_data_tombstones WHERE object_id=$1', evidence)
            assert ack['operation_id'] == operation and ack['source_revision'] == 3
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_native_export_uses_current_review_and_denies_suspended_part(database_url):
    import base64
    import hashlib
    import json
    from types import SimpleNamespace
    from uuid import uuid4

    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    current = module.load('facts.py:current')
    receive = module.load('transport.py:source_command')
    receive_part = module.load('transport.py:export_part')('catalog')
    subject, application, evidence = uuid4(), uuid4(), uuid4()
    operation = 'test-native-review'
    scope = [operation, str(subject), str(subject), None]
    content = b'test-review-evidence'
    pool = await create_pool(database_url)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-export@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO identity_private_applications
                (id,subject_id,revision,status,identity_name,contact,payout_reference)
                VALUES($1,$2,1,'pending','Test person','test-contact','DEMO-test-payout')""", application, subject)
            await tx.execute("""INSERT INTO identity_private_evidence
                (id,application_id,subject_id,kind,content,sha256) VALUES($1,$2,$3,'identity',$4,$5)""",
                evidence, application, subject, content, hashlib.sha256(content).hexdigest())
            await invoke(tx, 'create', [*scope, 'export', 0, datetime.now(timezone.utc)], operator='test-operator')
            facts = await current(tx, operation, subject, include_bytes=True)
            assert facts['domains'] == {}
            assert facts['organization_id'] is None
            assert facts['producer_bytes_expires_at']
            item, = facts['objects']
            assert item['size'] == len(content)
            assert item['sha256'] == hashlib.sha256(content).hexdigest()
            assert item['retention']['restore_allowed']
            assert base64.b64decode(item['content_base64']) == content
            commands = await invoke(tx, 'dispatch', scope, operator='test-operator')
            command = next(c for c in commands if c['domain'] == 'identity')
            await receive(tx, SimpleNamespace(data=command, subject=str(subject)))
        async with unit_of_work(pool) as tx:
            await receive(tx, SimpleNamespace(data=command, subject=str(subject)))
            part = json.loads(await tx.fetchval("""SELECT content FROM identity_data_export_parts
                WHERE operation_id=$1 AND domain='identity'""", operation))
            assert part == {'schema_version': 'identity-self-service-export.v2',
                            'membership': None,
                            'profile': {'email': 'test-export@example.invalid', 'display_name': 'Test person',
                                        'verified_email': None, 'verified_phone': None},
                            'private_evidence': 'redacted'}
            assert await tx.fetchval('SELECT count(*) FROM identity_data_inbox WHERE operation=$1', operation) == 1
            await tx.execute("UPDATE identity_accounts SET status='suspended' WHERE id=$1", subject)
            with pytest.raises(HTTPException) as denied:
                await receive_part(tx, SimpleNamespace(subject=str(subject), data=dict(operation_id=operation, expected_revision=1,
                    content_base64=base64.b64encode(content).decode(), sha256=hashlib.sha256(content).hexdigest())))
            assert denied.value.status_code == 403
            assert await tx.fetchval('SELECT count(*) FROM identity_data_export_parts WHERE operation_id=$1', operation) == 1
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_operation_scope_requires_current_membership(database_url):
    from uuid import uuid4

    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    locked_operation = module.load('scope.py:locked_operation')
    pool = await create_pool(database_url)
    subject, organization = uuid4(), uuid4()
    scope = ['test-scoped-request', str(subject), str(subject), str(organization)]
    now = datetime.now(timezone.utc)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-scope@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO l02_businesses
                (id,legal_name,public_name,kind,capabilities,assurance_reference,created_by)
                VALUES($1,'Test business','Test business','dealer','{}','test-assurance',$2)""", organization, subject)
            await tx.execute("""INSERT INTO l02_memberships(id,business_id,subject_id,capabilities,intervention_scope)
                VALUES($1,$2,$3,'{}','test-scope')""", uuid4(), organization, subject)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role)
                VALUES($1,$2,$3,'dealer')""", uuid4(), subject, organization)
            created = await invoke(tx, 'create', [*scope, 'export', 0, now], operator='test-operator')
            assert created['organization_id'] == str(organization)
            with pytest.raises(ValueError, match='denied'):
                await invoke(tx, 'lookup', [*scope[:3], None, now], operator='test-operator')
            await tx.execute("UPDATE l02_memberships SET state='revoked' WHERE business_id=$1", organization)
        async with unit_of_work(pool) as tx:
            for method, args in [('lookup', [*scope, now]), ('dispatch', scope), ('download_refs', [*scope, now])]:
                with pytest.raises(HTTPException) as denied:
                    await invoke(tx, method, args, operator='test-operator')
                assert denied.value.status_code == 403
            with pytest.raises(HTTPException) as denied:
                await locked_operation(tx, scope[0])
            assert denied.value.status_code == 403
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_export_admission_reserves_delivered_size(database_url, monkeypatch):
    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    admit = module.load('exports.py:admit')
    exports = __import__(admit.__module__, fromlist=['admit'])
    operation = 'test-export-budget'
    monkeypatch.setattr(exports, 'LIMIT', 24)
    pool = await create_pool(database_url)
    try:
        async with unit_of_work(pool) as tx:
            await invoke(tx, 'create', [operation, 'test-subject', 'test-subject', None, 'export', 0,
                                        datetime.now(timezone.utc)], operator='test-operator')
            for revision in (True, 1.0):
                with pytest.raises(HTTPException) as denied:
                    await admit(tx, operation, 'identity', b'test-content', revision)
                assert denied.value.status_code == 409
            await admit(tx, operation, 'identity', b'test-content', 1)
            for revision in (True, 1.0):
                with pytest.raises(HTTPException) as denied:
                    await admit(tx, operation, 'identity', b'test-content', revision)
                assert denied.value.status_code == 409
            with pytest.raises(HTTPException):
                await admit(tx, operation, 'catalog', b'test-content-too-large', 1)
            await admit(tx, operation, 'catalog', b'test-content', 1)
            assert await tx.fetchval('SELECT count(*) FROM identity_data_export_parts') == 2
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_bounded_deletion_advances_across_transactions_without_skipping_holds(database_url):
    import json
    from datetime import timedelta
    from uuid import UUID, uuid4

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    remove = module.load('source.py:remove')
    stamp = module.load('policy.py:stamp')
    domains = module.load('policy.py:DOMAINS')
    pool = await create_pool(database_url)
    subject, application, review, reviewer = (uuid4() for _ in range(4))
    first = UUID(int=1)
    operation = 'test-large-removal'
    past = datetime.now(timezone.utc) - timedelta(days=31)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-large-removal@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO identity_private_applications
                (id,subject_id,revision,status,identity_name,contact,payout_reference)
                VALUES($1,$2,1,'pending','Test person','test-contact','DEMO-test-payout')""", application, subject)
            await tx.execute("""INSERT INTO identity_private_evidence
                (id,application_id,subject_id,kind,content,sha256)
                SELECT id,$2,$3,'identity',$4,encode(sha256($4),'hex') FROM unnest($1::uuid[]) AS ids(id)""",
                [UUID(int=n) for n in range(1, 102)], application, subject, b'test-private-bytes')
            await tx.execute("UPDATE identity_private_applications SET revision=2,status='rejected' WHERE id=$1",
                             application)
            await tx.execute("""INSERT INTO l02_private_reviews
                (id,application_id,applicant_id,reviewer_id,application_revision,state)
                VALUES($1,$2,$3,$4,2,'rejected')""", review, application, subject, reviewer)
            await tx.execute("""INSERT INTO l02_private_review_history
                (review_id,actor_id,revision,state,reason,created_at)
                VALUES($1,$2,1,'rejected','Test final review',$3)""", review, reviewer, past)
            body = await invoke(tx, 'create', [operation, str(subject), str(subject), None, 'delete', 0, past],
                                operator='test-operator')
            body.update(due_at=stamp(past), domains={domain: {'state': 'deleted', 'reasons': []}
                                                         for domain in domains if domain != 'identity'})
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            await tx.execute("""INSERT INTO identity_data_source_authority(operation_id,source,object_id,body)
                SELECT $1,'identity_private_evidence',id,jsonb_build_object('decision','retain','revision',1,
                    'expires_at',now()+interval '5 minutes','sha256',sha256)::text
                FROM identity_private_evidence WHERE id=$2""", operation, first)
        for batch in range(6):
            async with unit_of_work(pool) as tx:
                assert not await remove(tx, operation, subject)
                if batch == 0:
                    assert await tx.fetchval('SELECT count(*) FROM identity_private_evidence') == 82
        async with unit_of_work(pool) as tx:
            assert [row['id'] for row in await tx.fetch('SELECT id FROM identity_private_evidence')] == [first]
            await tx.execute('DELETE FROM identity_data_source_authority WHERE object_id=$1', first)
            assert await remove(tx, operation, subject)
            assert await tx.fetchval('SELECT count(*) FROM identity_data_tombstones') == 101
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_existing_requests_remain_readable_without_oversight(database_url, monkeypatch):
    import base64
    import hashlib
    import json
    from datetime import timedelta
    from types import SimpleNamespace
    from uuid import uuid4

    from bt_contracts_core.errors import PublicError
    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    call = module.load('routes.py:call')
    export = module.load('routes.py:export')
    invoke = module.load('postgres.py:invoke')
    pool = await create_pool(database_url)
    subject = uuid4()
    request = SimpleNamespace(query_params={}, app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    session_active = True

    async def live_actor(tx, request, *, lock=False):
        if not session_active:
            raise HTTPException(401)
        return {'id': subject}, None

    monkeypatch.setattr(__import__(call.__module__, fromlist=['call']), 'live_actor', live_actor)
    operation = 'test-read-without-oversight'
    encode = module.load('exports.py:encode')
    domains = module.load('policy.py:DOMAINS')
    part = json.dumps({
        'schema_version': 'identity-self-service-export.v2', 'membership': None, 'private_evidence': 'redacted',
        'profile': {'email': 'test-export@example.invalid', 'display_name': 'Test person',
                    'verified_email': None, 'verified_phone': None},
    }).encode()
    content = encode(operation, [dict(
        domain=domain, sha256=hashlib.sha256(part).hexdigest(),
        content_base64=base64.b64encode(part).decode()) for domain in domains])
    now = datetime.now(timezone.utc)
    def command(scope, at):
        return [operation, *scope, 'export', 0, at]
    try:
        async with unit_of_work(pool) as tx:
            created = await invoke(tx, 'create', command([str(subject), str(subject), None], now),
                                   operator='test-former-operator')
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            body.update(state='complete', _files=[{'ref': 'assembled-export', 'size': len(part) * len(domains)}], export_available=True,
                        export_expires_at=(now + timedelta(hours=1)).isoformat().replace('+00:00', 'Z'))
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            await tx.execute('INSERT INTO identity_data_exports(operation_id,content) VALUES($1,$2)', operation, content)
        result = await call(request, 'lookup', lambda scope, at: [operation, *scope, at])
        assert result['responsible_operator_id'] == created['responsible_operator_id']
        assert (await call(request, 'page', lambda scope, at: [*scope, at]))['items'] == [result]
        assert (await call(request, 'create', command)) == result
        response = await export(operation, request)
        assert response.body == content and response.headers['cache-control'] == 'no-store'
        routes = __import__(export.__module__, fromlist=['verify_attachment'])
        verify = routes.verify_attachment

        def verify_as_session_expires(*args):
            nonlocal session_active
            verify(*args)
            session_active = False

        with monkeypatch.context() as patch:
            patch.setattr(routes, 'verify_attachment', verify_as_session_expires)
            with pytest.raises(HTTPException) as expired:
                await export(operation, request)
            assert expired.value.status_code == 401
        session_active = True
        with pytest.raises(PublicError) as denied:
            await call(request, 'create', lambda scope, at: ['test-new-operation', *scope, 'export', 0, at])
        assert denied.value.status == 503
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_personal_deletion_redacts_empty_evidence_profile_before_success(database_url, monkeypatch):
    import json
    from datetime import timedelta
    from uuid import uuid4

    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from httpx import ASGITransport, AsyncClient

    from bt_contracts_core.models import EventEnvelope
    from bt_events import enqueue
    from bt_runtime.app.settings import Settings
    from service_app.main import create_app

    modules = {m.id: m for m in discover(MODULES)}
    module = modules['L19.data-requests']
    hash_password = modules['L01.accounts'].load('security.py:hash_password')
    invoke = module.load('postgres.py:invoke')
    process_source = module.load('transport.py:process_source')
    domains = module.load('policy.py:DOMAINS')
    admit = module.load('exports.py:admit')
    stamp = module.load('policy.py:stamp')
    pool = await create_pool(database_url)
    subject, application, challenge, other, organization = (uuid4() for _ in range(5))
    operation = 'test-personal-redaction'
    scope = [operation, str(subject), str(subject), None]
    now = datetime.now(timezone.utc)
    submitted = now - timedelta(days=31)
    staged = ['test-staged-before-redaction', *scope[1:]]
    assembled = ['test-assembled-before-redaction', *scope[1:]]
    organization_staged = ['test-organization-staged', *scope[1:3], str(organization)]
    organization_assembled = ['test-organization-assembled', *scope[1:3], str(organization)]
    email, password = 'test-redaction@example.invalid', 'test-redaction-password'
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv('BT_AUTH_PRIVATE_KEY', key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    monkeypatch.setenv('BT_ALLOWED_WEB_ORIGINS', 'http://test')
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,$2,'Test person',$3)""", subject, email, hash_password(password))
            await tx.execute("""INSERT INTO identity_private_applications
                (id,subject_id,revision,status,identity_name,contact,payout_reference,reason)
                VALUES($1,$2,2,'approved','Test person','test-contact','DEMO-test-payout','Test note')""",
                application, subject)
            await tx.execute("""INSERT INTO identity_private_operations(subject_id,key,digest,result)
                VALUES($1,'test-submission','test-digest',$2::jsonb)""", subject,
                json.dumps({'application': {'id': str(application), 'identity_name': 'Test person',
                                           'contact': 'test-contact', 'payout_reference': 'DEMO-test-payout',
                                           'reason': 'Test note'}}))
            await tx.execute("""INSERT INTO l02_contacts
                (subject_id,email,phone,email_verified_at,phone_verified_at,email_sample)
                VALUES($1,'test-verified@example.invalid','+12025550123',$3,$3,true),
                      ($2,'test-other@example.invalid',NULL,$3,NULL,false)""", subject, other, now)
            await tx.execute("""INSERT INTO l02_contact_challenges
                (id,subject_id,channel,recipient,code_digest,expires_at,contact_revision)
                VALUES($1,$2,'email','test-challenge@example.invalid','test-digest',$3,1)""",
                challenge, subject, now + timedelta(minutes=10))
            await tx.execute("""INSERT INTO l02_contact_operations VALUES
                ($1,'test-verify','test-fingerprint',
                '{"revision":1,"email":"test-verified@example.invalid","phone":"+12025550123",
                  "email_verified":true,"phone_verified":true,"email_sample":true,"phone_sample":false}')""",
                subject)
            await enqueue(tx, EventEnvelope(type='identity.contact-challenge.v1', source='identity',
                subject=str(subject), request_id='test-redaction',
                data={'recipient': 'test-challenge@example.invalid'}), ['communications'])
            body = await invoke(tx, 'create', [*scope, 'delete', 0, submitted], operator='test-operator')
            await tx.execute("""INSERT INTO l02_businesses
                (id,legal_name,public_name,kind,capabilities,assurance_reference,created_by)
                VALUES($1,'Test business','Test business','dealer','{}','test-assurance',$2)""", organization, subject)
            await tx.execute("""INSERT INTO l02_memberships
                (id,business_id,subject_id,capabilities,intervention_scope)
                VALUES(gen_random_uuid(),$1,$2,ARRAY['business.records.read'],'test-scope')""", organization, subject)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role,permissions)
                VALUES(gen_random_uuid(),$1,$2,'dealer',ARRAY['business.records.read'])""", subject, organization)
            for export_scope in (staged, assembled, organization_staged, organization_assembled):
                await invoke(tx, 'create', [*export_scope, 'export', 0, now], operator='test-operator')
            for export_scope in (staged, organization_staged):
                await admit(tx, export_scope[0], 'identity', b'test-staged-data', 1)
            for export_scope in (assembled, organization_assembled):
                await tx.execute('INSERT INTO identity_data_exports(operation_id,content) VALUES($1,$2)',
                                 export_scope[0], b'test-assembled-data')
                prior = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1',
                                                     export_scope[0]))
                prior.update(state='complete', export_expires_at=stamp(now + timedelta(hours=24)), export_available=True,
                             _files=[{'ref': 'assembled-export', 'size': 19}])
                await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1',
                                 export_scope[0], json.dumps(prior))
                assert await invoke(tx, 'download_refs', [*export_scope, now], operator=None)
            await process_source(tx, body)
            assert await tx.fetchval('SELECT email FROM identity_accounts WHERE id=$1', subject) == (
                'test-redaction@example.invalid')
            assert await tx.fetchval('SELECT email FROM l02_contacts WHERE subject_id=$1', subject) == (
                'test-verified@example.invalid')
            assert await tx.fetchval('SELECT 1 FROM l02_contact_challenges WHERE id=$1', challenge)

            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            body['domains'].update({domain: {'state': 'deleted', 'reasons': []}
                                    for domain in domains if domain != 'identity'})
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            await process_source(tx, body)

        async with unit_of_work(pool) as tx:
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            receipt = body['domains']['identity']
            assert receipt['state'] == 'redacted' and body['state'] == 'complete'
            contact = await tx.fetchrow('''SELECT email,phone,email_verified_at,phone_verified_at,
                email_sample,phone_sample,revision FROM l02_contacts WHERE subject_id=$1''', subject)
            assert tuple(contact.values()) == (None, None, None, None, False, False, 2)
            assert await tx.fetchval('SELECT email FROM l02_contacts WHERE subject_id=$1', other) == (
                'test-other@example.invalid')
            assert not await tx.fetchval('SELECT 1 FROM l02_contact_challenges WHERE id=$1', challenge)
            assert not await tx.fetchval("SELECT 1 FROM outbox WHERE envelope->>'subject'=$1", str(subject))
            saved = await tx.fetchrow('SELECT * FROM l02_contact_operations WHERE subject_id=$1', subject)
            assert saved['operation_key'] == 'test-verify' and saved['fingerprint'] == 'test-fingerprint'
            assert json.loads(saved['result']) == {
                'revision': 1, 'email': None, 'phone': None, 'email_verified': False,
                'phone_verified': False, 'email_sample': False, 'phone_sample': False,
            }

            with pytest.raises(ValueError, match='denied'):
                await invoke(tx, 'download_refs', [*assembled, datetime.now(timezone.utc)], operator=None)
            attachment = await tx.fetchrow('SELECT content,removed_at FROM identity_data_exports WHERE operation_id=$1',
                                           assembled[0])
            assert attachment['content'] is None and attachment['removed_at'] is not None
            assert not await tx.fetchval('SELECT 1 FROM identity_data_export_parts WHERE operation_id=$1', staged[0])
            assert await tx.fetchval('SELECT 1 FROM identity_data_part_removals WHERE operation_id=$1', staged[0])
            assert await tx.fetchval('SELECT content FROM identity_data_export_parts WHERE operation_id=$1',
                                     organization_staged[0]) == b'test-staged-data'
            assert await tx.fetchval('SELECT content FROM identity_data_exports WHERE operation_id=$1',
                                     organization_assembled[0]) == b'test-assembled-data'
            assert await invoke(tx, 'download_refs', [*organization_assembled, now], operator=None)
            await process_source(tx, body)
            assert await tx.fetchval('SELECT count(*) FROM identity_data_inbox WHERE id=$1', receipt['receipt_id']) == 1
            account = await tx.fetchrow('SELECT email,display_name,access_revision FROM identity_accounts WHERE id=$1',
                                        subject)
            assert tuple(account.values()) == (email, 'Redacted', 2)
            result = await tx.fetchrow('''SELECT identity_name,contact,payout_reference,reason,revision,status
                FROM identity_private_applications WHERE id=$1''', application)
            assert tuple(result.values()) == ('', '', 'DEMO-redacted', '', 2, 'approved')
            cached = json.loads(await tx.fetchval('SELECT result FROM identity_private_operations WHERE subject_id=$1',
                                                  subject))
            assert cached['application'] == dict(id=str(application), identity_name='', contact='',
                                                  payout_reference='DEMO-redacted', reason='')

            # Recreate a contact left by an earlier successful deletion.
            await tx.execute("UPDATE l02_contacts SET phone='+12025550123' WHERE subject_id=$1", subject)
            migration = next(path for path in module.migrations if path.name.startswith('L19_0019_'))
            await tx.execute(migration.read_text())
            reopened = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            assert reopened['state'] == 'partial' and reopened['domains']['identity']['state'] == 'failed'
            assert reopened['domains']['identity']['receipt_id'] == receipt['receipt_id']
            await process_source(tx, reopened)
            complete = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            assert complete['state'] == 'complete' and complete['domains']['identity']['state'] == 'redacted'
            assert not await tx.fetchval('SELECT phone FROM l02_contacts WHERE subject_id=$1', subject)

        app = create_app(Settings(database_url=database_url, service_name='identity', modules_path=MODULES))
        app.state.pool = pool
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            signed_in = await client.post('/v1/accounts/login', headers={'Origin': 'http://test'},
                                          json={'email': email, 'password': password})
        assert signed_in.status_code == 200
        assert signed_in.json()['account']['id'] == str(subject)
        assert signed_in.json()['principal']['organization_grants'] == [
            {'organization_id': str(organization), 'roles': ['dealer'], 'permissions': ['business.records.read']},
        ]
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_expired_exports_without_parts_release_scope_slots(database_url):
    from datetime import timedelta

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    pool = await create_pool(database_url)
    scope = ['test-subject', 'test-subject', None]
    submitted = datetime.now(timezone.utc) - timedelta(days=7)
    deadline = submitted + timedelta(days=7)
    try:
        async with unit_of_work(pool) as tx:
            for index in range(100):
                await invoke(tx, 'create', [f'test-expired-{index}', *scope, 'export', 0, submitted],
                             operator='test-operator')
            with pytest.raises(ValueError, match='limit'):
                await invoke(tx, 'create', ['test-new-delete', *scope, 'delete', 0,
                                           deadline - timedelta(microseconds=1)], operator='test-operator')
            await invoke(tx, 'create', ['test-new-delete', *scope, 'delete', 0, deadline],
                         operator='test-operator')
            await invoke(tx, 'create', ['test-new-export', *scope, 'export', 0, deadline],
                         operator='test-operator')
            expired = await invoke(tx, 'lookup', ['test-expired-0', *scope, deadline], operator=None)
            assert expired['operation_id'] == 'test-expired-0'
            assert expired['state'] == 'partial' and expired['next_action'] is None
            assert not expired['domains'] and not expired['export_available']
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_identity_export_receipt_covers_personal_and_organization_records(database_url):
    import json
    from types import SimpleNamespace
    from uuid import uuid4

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    receive = module.load('transport.py:source_command')
    pool = await create_pool(database_url)
    subject, organization, membership, other = (uuid4() for _ in range(4))
    now = datetime.now(timezone.utc)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-account@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO l02_contacts(subject_id,email,phone,email_verified_at)
                VALUES($1,'test-verified@example.invalid','+12025550123',$3),
                      ($2,'test-other@example.invalid',NULL,$3)""", subject, other, now)
            await tx.execute("""INSERT INTO l02_businesses
                (id,legal_name,public_name,kind,capabilities,assurance_reference,created_by)
                VALUES($1,'Test business','Test business','dealer','{}','test-assurance',$2)""", organization, subject)
            await tx.execute("""INSERT INTO l02_memberships
                (id,business_id,subject_id,capabilities,qualifications,intervention_scope)
                VALUES($1,$2,$3,ARRAY['business.records.read'],ARRAY['test-qualification'],'test-scope'),
                      ($4,$2,$4,ARRAY['business.jobs.write'],'{}','test-scope')""",
                membership, organization, subject, other)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role)
                VALUES(gen_random_uuid(),$1,$2,'dealer')""", subject, organization)

            parts = []
            for key, selected in [('test-personal-export', None), ('test-scoped-export', str(organization))]:
                scope = [key, str(subject), str(subject), selected]
                await invoke(tx, 'create', [*scope, 'export', 0, now], operator='test-operator')
                commands = await invoke(tx, 'dispatch', scope, operator=None)
                command = next(item for item in commands if item['domain'] == 'identity')
                await receive(tx, SimpleNamespace(data=command, subject=str(subject)))
                result = await invoke(tx, 'lookup', [*scope, now], operator=None)
                assert result['domains']['identity']['state'] == 'exported'
                parts.append(json.loads(await tx.fetchval("""SELECT content FROM identity_data_export_parts
                    WHERE operation_id=$1 AND domain='identity'""", key)))
            personal, scoped = parts
            assert personal['profile'] == {
                'email': 'test-account@example.invalid', 'display_name': 'Test person',
                'verified_email': 'test-verified@example.invalid', 'verified_phone': None,
            }
            assert personal['membership'] is None
            assert scoped['profile'] is None
            assert scoped['membership'] == {
                'id': str(membership), 'organization_id': str(organization), 'organization_name': 'Test business',
                'organization_kind': 'dealer', 'state': 'active', 'revision': 1,
                'capabilities': ['business.records.read'], 'qualifications': ['test-qualification'],
            }
            assert all(part['private_evidence'] == 'redacted' for part in parts)
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('change', ['membership', 'grant', 'lease'])
async def test_queued_delivery_rechecks_scope_and_lease(database_url, change):
    import asyncio
    from types import SimpleNamespace
    from uuid import uuid4

    from bt_contracts_core.models import EventEnvelope
    from bt_events import enqueue
    from service_app.data_delivery import DataRequestRelay

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    subject, organization, grant = uuid4(), uuid4(), uuid4()
    operation = 'test-revoked-queued-delivery'
    scope = [operation, str(subject), str(subject), str(organization)]
    pool = await create_pool(database_url)
    claimed = asyncio.Event()
    sent = []

    class WaitingRelay(DataRequestRelay):
        async def _deliver(self, row, lease):
            claimed.set()
            await super()._deliver(row, lease)

    async def send(*args, **kwargs):
        sent.append(kwargs['json']['id'])

    relay = WaitingRelay(pool, {'data-request:catalog': SimpleNamespace(timeout=1, request=send)},
                         headers=lambda destination: {}, concurrency=1)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-queued@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO l02_businesses
                (id,legal_name,public_name,kind,capabilities,assurance_reference,created_by)
                VALUES($1,'Test business','Test business','dealer','{}','test-assurance',$2)""", organization, subject)
            await tx.execute("""INSERT INTO l02_memberships(id,business_id,subject_id,capabilities,intervention_scope)
                VALUES(gen_random_uuid(),$1,$2,'{}','test-scope')""", organization, subject)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role)
                VALUES($1,$2,$3,'dealer')""", grant, subject, organization)
            await invoke(tx, 'create', [*scope, 'export', 0, datetime.now(timezone.utc)], operator='test-operator')
            commands = await invoke(tx, 'dispatch', scope, operator='test-operator')
            command = next(item for item in commands if item['domain'] == 'catalog')
            event = EventEnvelope(type='data-requests.command.v1', source='identity', subject=str(subject),
                                  request_id='test-queued', data=command)
            await enqueue(tx, event, ['data-request:catalog'])
        async with asyncio.TaskGroup() as tasks:
            async with relay.slots:
                delivery = tasks.create_task(relay.tick())
                await asyncio.wait_for(claimed.wait(), timeout=3)
                async with unit_of_work(pool) as tx:
                    if change == 'membership':
                        await tx.execute("UPDATE l02_memberships SET state='revoked' WHERE subject_id=$1", subject)
                    elif change == 'grant':
                        await tx.execute('UPDATE identity_access_grants SET revoked_at=now() WHERE id=$1', grant)
                    else:
                        await tx.execute('UPDATE outbox SET leased_until=now() WHERE event_id=$1', event.id)
        assert delivery.result() == 1
        assert not sent
        async with unit_of_work(pool) as tx:
            saved = await tx.fetchrow('SELECT lease_token,delivered_at FROM outbox WHERE event_id=$1', event.id)
            assert tuple(saved.values()) == (None, None)
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('revocation', ['account', 'membership'])
async def test_source_releases_export_hold_after_requester_revocation(database_url, revocation):
    import hashlib
    import json
    from datetime import timedelta
    from uuid import uuid4

    from bt_contracts_core.models import EventEnvelope
    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    consume = module.load('transport.py:consume_event')
    remove = module.load('source.py:remove')
    locked_operation = module.load('scope.py:locked_operation')
    domains = module.load('policy.py:DOMAINS')
    pool = await create_pool(database_url)
    subject, business, listing, photo = (uuid4() for _ in range(4))
    organization = str(business) if revocation == 'membership' else None
    export, deletion = 'test-held-export', 'test-later-deletion'
    source = 'l02_listing_reviews'
    now = datetime.now(timezone.utc)
    reviewed = now - timedelta(days=31)
    content = b'test-held-listing-photo'
    decision = dict(operation_id=export, source=source, object_id=str(photo), subject_id=str(subject),
                    revision=1, sha256=hashlib.sha256(content).hexdigest(), decision='retain',
                    expires_at=(now + timedelta(seconds=60)).isoformat())

    def event(data, *, subject_id=subject, event_type='data-requests.identity.retention.v1'):
        return EventEnvelope(type=event_type, source='identity', subject=str(subject_id),
                             request_id='test-hold-release', data=data)

    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-hold-release@example.invalid','Test person','test-password-hash')""", subject)
            if organization:
                await tx.execute("""INSERT INTO l02_businesses
                    (id,legal_name,public_name,kind,capabilities,assurance_reference,created_by)
                    VALUES($1,'Test business','Test business','dealer','{}','test-assurance',$2)""", business, subject)
                await tx.execute("""INSERT INTO l02_memberships
                    (id,business_id,subject_id,capabilities,intervention_scope)
                    VALUES(gen_random_uuid(),$1,$2,'{}','test-scope')""", business, subject)
                await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role)
                    VALUES(gen_random_uuid(),$1,$2,'dealer')""", subject, business)
            await tx.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                VALUES($1,$2::jsonb,$3::jsonb,$4)""", listing,
                json.dumps(dict(actor_id=str(subject), organization_id=organization)),
                json.dumps(dict(state='approved', revision=3, evidence_ref=str(photo),
                                submitted_at=(reviewed - timedelta(days=1)).isoformat())), content)
            await tx.execute("""INSERT INTO l02_listing_review_audit(listing_id,action,revision,created_at)
                VALUES($1,'decide',3,$2)""", listing, reviewed)
            scope = [str(subject), str(subject), organization]
            await invoke(tx, 'create', [export, *scope, 'export', 0, now], operator='test-operator')
            commands = await invoke(tx, 'dispatch', [export, *scope], operator='test-operator')
            command = next(item for item in commands if item['domain'] == 'identity')
            body = await invoke(tx, 'create', [deletion, *scope, 'delete', 0, reviewed], operator='test-operator')
            body['domains'] = {domain: {'state': 'deleted', 'reasons': []}
                               for domain in domains if domain != 'identity'}
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', deletion, json.dumps(body))
        assert await consume(pool, event(decision))

        async with unit_of_work(pool) as tx:
            await tx.execute("""UPDATE identity_data_source_authority SET body=jsonb_set(
                body::jsonb,'{expires_at}',to_jsonb(now()-interval '1 second'))::text WHERE operation_id=$1""",
                export)
            if organization:
                await tx.execute("UPDATE l02_memberships SET state='revoked' WHERE subject_id=$1", subject)
            else:
                await tx.execute("UPDATE identity_accounts SET status='suspended' WHERE id=$1", subject)
            assert not await remove(tx, deletion, subject)
            with pytest.raises(HTTPException) as denied:
                await locked_operation(tx, export, source_work=True)
            assert denied.value.status_code == 403

        with pytest.raises(HTTPException) as denied:
            await consume(pool, event(command, event_type='data-requests.command.v1'))
        assert denied.value.status_code == 403

        release = {**decision, 'revision': 2, 'decision': 'remove'}
        for invalid, expected in [
            (event({**decision, 'revision': 2}), 403),
            (event({**release, 'revision': 1}), 409),
            (event(release, subject_id=uuid4()), 403),
            (event({**release, 'object_id': str(uuid4())}), 403),
        ]:
            with pytest.raises(HTTPException) as denied:
                await consume(pool, invalid)
            assert denied.value.status_code == expected
        released = event(release)
        before_release = datetime.now(timezone.utc)
        assert await consume(pool, released)
        assert not await consume(pool, released)
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT photo FROM l02_listing_reviews WHERE listing_id=$1', listing) == content
            assert not await remove(tx, deletion, subject)
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', deletion))
            assert datetime.fromisoformat(body['due_at']) >= before_release + timedelta(days=30)
        assert await consume(pool, event(release))
        async with unit_of_work(pool) as tx:
            assert json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', deletion)) == body
            body['due_at'] = reviewed.isoformat()
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', deletion, json.dumps(body))
            assert await remove(tx, deletion, subject)
            assert await tx.fetchval('SELECT operation_id FROM identity_data_tombstones WHERE object_id=$1',
                                     photo) == deletion
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_audit_only_deletion_releases_slot_after_scoped_removal(database_url):
    import json
    from datetime import timedelta
    from uuid import uuid4

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    process_source = module.load('transport.py:process_source')
    domains = module.load('policy.py:DOMAINS')
    stamp = module.load('policy.py:stamp')
    remove = module.load('source.py:remove')
    sweep = module.load('scheduled_retention.py:sweep')
    deletion_facts = module.load('facts.py:deletion_facts')
    pool = await create_pool(database_url)
    subject, organization, listing, photo = (uuid4() for _ in range(4))
    operation = 'test-scoped-audit'
    scope = [str(subject), str(subject), str(organization)]
    now = datetime.now(timezone.utc)

    async def create(tx, key, kind):
        return await invoke(tx, 'create', [key, *scope, kind, 0, now], operator='test-operator')

    later_listing, later_photo = uuid4(), uuid4()
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-audit-slot@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO l02_businesses
                (id,legal_name,public_name,kind,capabilities,assurance_reference,created_by)
                VALUES($1,'Test business','Test business','dealer','{}','test-assurance',$2)""", organization, subject)
            await tx.execute("""INSERT INTO l02_memberships(id,business_id,subject_id,capabilities,intervention_scope)
                VALUES(gen_random_uuid(),$1,$2,'{}','test-scope')""", organization, subject)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role)
                VALUES(gen_random_uuid(),$1,$2,'dealer')""", subject, organization)
            reviewed = now - timedelta(days=31)
            await tx.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                VALUES($1,$2::jsonb,$3::jsonb,'test-photo')""", listing,
                json.dumps({'actor_id': str(subject), 'organization_id': str(organization)}),
                json.dumps({'state': 'approved', 'revision': 3, 'evidence_ref': str(photo),
                            'submitted_at': stamp(reviewed - timedelta(days=1))}))
            await tx.execute("""INSERT INTO l02_listing_review_audit(listing_id,action,revision,created_at)
                VALUES($1,'decide',3,$2)""", listing, reviewed)
            await create(tx, operation, 'delete')
            for index in range(99):
                await create(tx, f'test-pending-export-{index}', 'export')
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            body['domains'] = {domain: {'state': 'deleted', 'reasons': []}
                               for domain in domains if domain != 'identity'}
            body['domains']['orders'] = {'state': 'retained', 'reasons': ['audit'],
                                        'next_review_at': stamp(now + timedelta(days=1))}
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            await process_source(tx, body)
            assert await tx.fetchval('SELECT photo FROM l02_listing_reviews WHERE listing_id=$1', listing) == b'test-photo'
            with pytest.raises(ValueError, match='limit'):
                await create(tx, 'test-blocked-export', 'export')
            body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            assert body['domains']['identity']['reasons'] == ['audit']
            body['due_at'] = stamp(now - timedelta(days=1))
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            await process_source(tx, body)
            assert await tx.fetchval('SELECT operation_id FROM identity_data_tombstones WHERE object_id=$1', photo) == operation
            assert await create(tx, 'test-new-export', 'export')
            retry = await create(tx, operation, 'delete')
            assert retry['state'] == 'held'
            assert retry['domains']['identity'] == {'state': 'retained', 'reasons': ['audit']}
            assert '_identity_removal' not in retry
            with pytest.raises(ValueError, match='limit'):
                await create(tx, 'test-still-limited', 'delete')
            assert not await tx.fetchval(
                'SELECT source_recheck_at FROM identity_data_requests WHERE id=$1', operation)
            await tx.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                VALUES($1,$2::jsonb,$3::jsonb,'test-later-photo')""", later_listing,
                json.dumps({'actor_id': str(subject), 'organization_id': str(organization)}),
                json.dumps({'state': 'approved', 'revision': 3, 'evidence_ref': str(later_photo),
                            'submitted_at': stamp(reviewed - timedelta(days=1))}))
            await tx.execute("""INSERT INTO l02_listing_review_audit(listing_id,action,revision,created_at)
                VALUES($1,'decide',3,$2)""", later_listing, reviewed)
            settled = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation))
            await process_source(tx, settled)
            assert not await remove(tx, operation, subject)
            assert await tx.fetchval('SELECT photo FROM l02_listing_reviews WHERE listing_id=$1',
                                     later_listing) == b'test-later-photo'

        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            tombstone = await tx.fetchrow('SELECT operation_id FROM identity_data_tombstones WHERE object_id=$1',
                                          later_photo)
            assert tombstone is not None and tombstone['operation_id'] is None
            facts = await deletion_facts(tx, operation, subject, str(organization), None)
            assert [entry['object_id'] for entry in facts['tombstones']] == [str(photo)]
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('microsecond', [0, 123000])
async def test_due_deletion_uses_its_own_deadline_and_current_scope_holds(database_url, microsecond):
    import json
    from datetime import timedelta
    from uuid import uuid4

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    process_source = module.load('transport.py:process_source')
    domains = module.load('policy.py:DOMAINS')
    stamp = module.load('policy.py:stamp')
    pool = await create_pool(database_url)
    subject, listing, photo = (uuid4() for _ in range(3))
    scope = [str(subject), str(subject), None]
    first, second = 'test-due-delete', 'test-later-delete'
    now = datetime.now(timezone.utc).replace(microsecond=microsecond)
    reviewed = now - timedelta(days=31)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-overlap@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                VALUES($1,$2::jsonb,$3::jsonb,'test-photo')""", listing,
                json.dumps({'actor_id': str(subject)}),
                json.dumps({'state': 'approved', 'revision': 3, 'evidence_ref': str(photo),
                            'submitted_at': (reviewed - timedelta(days=1)).isoformat()}))
            await tx.execute("""INSERT INTO l02_listing_review_audit(listing_id,action,revision,created_at)
                VALUES($1,'decide',3,$2)""", listing, reviewed)
            due = await invoke(tx, 'create', [first, *scope, 'delete', 0, reviewed], operator='test-operator')
            due['domains'] = {domain: {'state': 'deleted', 'reasons': []}
                              for domain in domains if domain != 'identity'}
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', first, json.dumps(due))
            later = await invoke(tx, 'create', [second, *scope, 'delete', 0, now], operator='test-operator')

            async def receipt(revision, state, reasons, *, closed=None):
                await invoke(tx, 'acknowledge', [second, *scope, 'orders', {
                    'receipt_id': f'test-overlap-receipt-{revision}', 'domain': 'orders',
                    'operation_id': second, 'expected_revision': 1, 'source_revision': revision,
                    'facts_revision': revision, 'policy_revision': 'D31.v1', 'state': state,
                    'reasons': reasons, 'obligations_closed_at': closed,
                    'next_review_at': stamp(now + timedelta(days=1)) if reasons else None,
                }, now], operator='test-operator')

            await receipt(1, 'retained', ['custody'])
            await process_source(tx, due)
            assert await tx.fetchval('SELECT photo FROM l02_listing_reviews WHERE listing_id=$1', listing)
            assert await tx.fetchval('SELECT display_name FROM identity_accounts WHERE id=$1', subject) == 'Test person'

            await receipt(2, 'deleted', [], closed=stamp(now))
            updated = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', first))
            assert updated['due_at'] == stamp(now + timedelta(days=30))
            assert updated['revision'] > due['revision']
            await process_source(tx, updated)
            assert await tx.fetchval('SELECT photo FROM l02_listing_reviews WHERE listing_id=$1', listing)
            assert await tx.fetchval('SELECT display_name FROM identity_accounts WHERE id=$1', subject) == 'Test person'

            # Move this request past the shared closure window to exercise eventual removal.
            updated = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', first))
            updated['due_at'] = stamp(reviewed)
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', first, json.dumps(updated))
            await process_source(tx, updated)
            assert await tx.fetchval('SELECT photo FROM l02_listing_reviews WHERE listing_id=$1', listing) is None
            assert await tx.fetchval('SELECT operation_id FROM identity_data_tombstones WHERE object_id=$1',
                                     photo) == first
            assert await tx.fetchval('SELECT display_name FROM identity_accounts WHERE id=$1', subject) == 'Redacted'
            assert (await invoke(tx, 'lookup', [first, *scope, now], operator=None))['state'] == 'complete'
            pending = await invoke(tx, 'lookup', [second, *scope, now], operator=None)
            assert pending['operation_id'] == second and pending['due_at'] == later['due_at']
            assert pending['state'] == 'partial' and set(pending['domains']) == {'orders'}
    finally:
        await pool.close()
