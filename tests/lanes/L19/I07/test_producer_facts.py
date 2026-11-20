"""Private producer reads are independently bounded and scoped."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import pytest
import service_app
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover

RUNTIME = Path(service_app.__file__).resolve().parent.parent
MODULES = RUNTIME / 'modules'
if not MODULES.is_dir():
    MODULES = RUNTIME.parent / 'modules'


@pytest.mark.asyncio
@pytest.mark.parametrize('kind,age_hours', [('export', 25), ('delete', 1)])
async def test_producer_bytes_require_a_current_export_operation(kind, age_hours):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    current = module.load('facts.py:current')
    subject = uuid4()
    submitted_at = datetime.now(timezone.utc) - timedelta(hours=age_hours)
    stamp = module.load('policy.py:stamp')
    body = {'kind': kind, 'export_available': True, 'export_expires_at': None,
            'submitted_at': stamp(submitted_at), 'due_at': stamp(submitted_at + timedelta(days=7))}

    class Transaction:
        async def fetchrow(self, sql, *args):
            if 'identity_data_requests' in sql:
                return {'scope': json.dumps([str(subject), str(subject), None]), 'body': json.dumps(body)}
            if 'identity_accounts' in sql:
                return {'id': subject, 'status': 'active', 'access_revision': 1}
            pytest.fail('Expired export must deny before reading source bytes')

    with pytest.raises(PublicError):
        await current(Transaction(), 'test-expired-export', subject, include_bytes=True)


@pytest.mark.asyncio
async def test_byte_page_denies_if_export_closes_during_read(monkeypatch):
    from unittest.mock import AsyncMock, Mock

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    current = module.load('facts.py:current')
    facts = __import__(current.__module__, fromlist=['current'])
    stamp = module.load('policy.py:stamp')
    subject = uuid4()
    start = datetime.now(timezone.utc)
    expiry = start + timedelta(seconds=1)
    clock = Mock()
    clock.now.side_effect = [start, expiry]
    clock.fromisoformat = datetime.fromisoformat
    monkeypatch.setattr(facts, 'datetime', clock)
    tx = AsyncMock()
    tx.fetch.return_value = []
    tx.fetchrow.side_effect = [
        {'scope': json.dumps([str(subject), str(subject), None]), 'body': json.dumps({
            'kind': 'export', 'submitted_at': stamp(start - timedelta(hours=1)),
            'export_expires_at': stamp(expiry), 'revision': 1, 'domains': {},
        })},
        {'id': subject, 'status': 'active', 'access_revision': 1},
        {'revoked': 0, 'latest': None},
    ]

    with pytest.raises(PublicError) as denied:
        await current(tx, 'test-export-close-during-read', subject, include_bytes=True)
    assert denied.value.status == 403


@pytest.mark.asyncio
@pytest.mark.parametrize('include_bytes', [False, True])
async def test_producer_page_suppresses_expired_source_authority(monkeypatch, include_bytes):
    from unittest.mock import AsyncMock

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    current = module.load('facts.py:current')
    facts = __import__(current.__module__, fromlist=['current'])
    subject, first, second = (uuid4() for _ in range(3))
    source = 'identity_l19_possession_photos'
    start = datetime.now(timezone.utc)
    now = start

    class Clock:
        @staticmethod
        def now(tz):
            return now

        fromisoformat = staticmethod(datetime.fromisoformat)

    async def authority(tx, operation, source, object_id, digest, body):
        seconds = 1 if object_id == first else 60
        return {'decision': 'retain', 'revision': 1,
                'expires_at': (start + timedelta(seconds=seconds)).isoformat()}

    async def object_record(tx, storage, object_id, subject, organization):
        nonlocal now
        if object_id == second:
            now = start + timedelta(seconds=1)
        return {'size': 10, 'sha256': 'test-digest'}

    monkeypatch.setattr(facts, 'datetime', Clock)
    monkeypatch.setattr(facts, 'authority', authority)
    monkeypatch.setattr(facts, 'object_record', object_record)
    tx = AsyncMock()
    stamp = module.load('policy.py:stamp')
    tx.fetchrow.side_effect = [
        {'scope': json.dumps([str(subject), str(subject), None]), 'body': json.dumps({
            'kind': 'export', 'revision': 1, 'submitted_at': stamp(start),
            'export_expires_at': None, 'due_at': stamp(start + timedelta(days=7)), 'domains': {},
        })},
        {'id': subject, 'status': 'active', 'access_revision': 1},
        {'revoked': 0, 'latest': None},
    ]
    tx.fetch.return_value = [
        dict(kind=1, source=source, object_id=photo, removed_at=None, source_revision=None)
        for photo in (first, second)
    ]
    tx.fetchval.return_value = b'test-photo'
    page = await current(tx, 'test-expiring-authority', subject, include_bytes=include_bytes)

    expired, fresh = page['objects']
    assert expired['id'] == str(first)
    assert expired['retention'] == {'authority': 'unavailable', 'restore_allowed': False}
    assert 'content_base64' not in expired
    assert fresh['id'] == str(second)
    assert fresh['retention']['restore_allowed']
    assert ('content_base64' in fresh) == include_bytes
    assert page['next_cursor'] is None


@pytest.mark.asyncio
async def test_organization_producer_facts_never_query_account_sessions():
    from unittest.mock import AsyncMock

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    current = module.load('facts.py:current')
    session_facts = module.load('facts.py:session_facts')
    subject, organization = uuid4(), str(uuid4())
    operation = 'test-organization-privacy'
    tx = AsyncMock()
    tx.fetchrow.side_effect = [
        {'scope': json.dumps([str(subject), str(subject), organization]),
         'body': json.dumps({'kind': 'export', 'revision': 1, 'domains': {}})},
        {'id': subject, 'status': 'active', 'access_revision': 1},
    ]
    tx.fetch.return_value = []

    page = await current(tx, operation, subject, organization=organization)
    assert 'revocation' not in page
    with pytest.raises(PublicError) as denied:
        await session_facts(tx, operation, subject, organization, [uuid4()])
    assert denied.value.status == 403
    tx.fetchval.assert_not_called()
    assert tx.fetch.await_count == 1


@pytest.mark.asyncio
async def test_session_facts_check_exact_sessions_in_operation_scope(database_url):
    from bt_runtime.app.db import create_pool, unit_of_work

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    session_facts = module.load('facts.py:session_facts')
    invoke = module.load('postgres.py:invoke')
    pool = await create_pool(database_url)
    subject, other, active, revoked, expired, foreign = (uuid4() for _ in range(6))
    now = datetime.now(timezone.utc)
    operation = 'test-session-restore'
    try:
        async with unit_of_work(pool) as tx:
            for name, account in [('owner', subject), ('other', other)]:
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,$3,'test-password-hash')""", account, f'test-{name}@example.invalid', name)
            for session, owner, expiry, revocation in [
                (active, subject, now + timedelta(days=1), None),
                (revoked, subject, now + timedelta(days=1), now),
                (expired, subject, now - timedelta(days=1), None),
                (foreign, other, now + timedelta(days=1), None),
            ]:
                await tx.execute('INSERT INTO identity_sessions(id,subject_id,expires_at,revoked_at) VALUES($1,$2,$3,$4)',
                                 session, owner, expiry, revocation)
            await invoke(tx, 'create', [operation, str(subject), str(subject), None, 'export', 0, now],
                         operator='test-operator')
            result = await session_facts(tx, operation, subject, None, [active, revoked, expired, foreign])
            assert result['request_revision'] == 1
            assert [row['status'] for row in result['sessions']] == ['active', 'revoked', 'expired', 'missing']
            assert result['sessions'][1]['revoked_at'] == now.isoformat()
            with pytest.raises(PublicError):
                await session_facts(tx, operation, other, None, [active])
    finally:
        await pool.close()


def test_self_service_download_rejects_legacy_restore_bytes():
    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    verify = module.load('exports.py:verify_attachment')
    legacy = json.dumps({'operation_id': 'test-export-generation', 'parts': []}).encode()
    with pytest.raises(HTTPException) as unavailable:
        verify('test-export-generation', legacy, len(legacy))
    assert unavailable.value.status_code == 409


@pytest.mark.asyncio
@pytest.mark.parametrize('owner', [True, False])
@pytest.mark.parametrize('metadata_only', [False, True])
async def test_ordinary_session_cannot_read_restore_facts(monkeypatch, owner, metadata_only):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    read = module.load('routes.py:producer_facts')
    metadata = module.load('routes.py:producer_metadata')
    routes = __import__(read.__module__, fromlist=['producer_facts'])
    actor = uuid4()
    subject = actor if owner else uuid4()

    class Transaction:
        async def fetchval(self, sql, *args):
            if 'identity_data_requests' in sql:
                return str(subject)
            assert 'identity_access_grants' in sql
            return None

        async def fetch(self, sql, *args):
            assert 'identity_accounts' in sql

    @asynccontextmanager
    async def transaction(pool):
        yield Transaction()

    async def live_actor(tx, request, *, lock=False):
        return {'id': actor}, None

    monkeypatch.setattr(routes, 'unit_of_work', transaction)
    monkeypatch.setattr(routes, 'live_actor', live_actor)
    request = SimpleNamespace(query_params={}, app=SimpleNamespace(state=SimpleNamespace(pool=None)))
    with pytest.raises(PublicError) as denied:
        if metadata_only:
            await metadata('test-restore', request)
        else:
            await read('test-restore', request, include_bytes=True)
    assert denied.value.status == 403


@pytest.mark.asyncio
async def test_producer_pages_preserve_tombstones_and_bound_bytes(database_url):
    import base64
    from hashlib import sha256
    from uuid import UUID

    from bt_runtime.app.db import create_pool, unit_of_work

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    current = module.load('facts.py:current')
    invoke = module.load('postgres.py:invoke')
    pool = await create_pool(database_url)
    subject = uuid4()
    object_ids = [UUID(int=index) for index in range(1, 102)]
    operation = 'test-paginated-producer'
    source = 'identity_l19_possession_photos'
    now = datetime.now(timezone.utc)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-pages@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO identity_l19_possession(listing_id,subject_id,proof)
                SELECT id,$2,'{"state":"pending"}' FROM unnest($1::uuid[]) AS ids(id)""", object_ids, subject)
            await tx.execute("""INSERT INTO identity_l19_possession_photos
                (id,listing_id,subject_id,challenge_id,content,created_at,submitted_at)
                SELECT id,id,$2,id,convert_to(repeat('x', CASE WHEN position<=26 THEN 1048576 ELSE 1 END),
                'UTF8'),$3,$3 FROM unnest($1::uuid[]) WITH ORDINALITY AS ids(id,position)""",
                object_ids, subject, now)
            await tx.execute("""INSERT INTO identity_data_tombstones
                (source,object_id,subject_id,removed_at,source_revision)
                SELECT $1,gen_random_uuid(),$2,$3,1 FROM generate_series(1,1001)""", source, subject, now)
            # Model a stale backup row coexisting with its current possession tombstone.
            await tx.execute("""INSERT INTO identity_possession_tombstones
                (photo_id,listing_id,subject_id,challenge_id,removed_at,final_review_at,reviewer_id,assignment_revision)
                VALUES($1,$1,$2,$1,$3,$3,$4,1)""", object_ids[-1], subject, now, str(uuid4()))
            await invoke(tx, 'create', [operation, str(subject), str(subject), None, 'export', 0, now],
                         operator='test-operator')

        for include_bytes in (False, True):
            after = None
            found, tombstones = [], []
            for _ in range(15):
                async with unit_of_work(pool) as tx:
                    page = await current(tx, operation, subject, include_bytes=include_bytes, after=after)
                assert page['operation_id'] == operation
                assert page['request_revision'] == 1
                assert len(page['objects']) + len(page['tombstones']) <= 100
                tombstones.extend(item['object_id'] for item in page['tombstones'])
                page_size = 0
                for item in page['objects']:
                    assert len(tombstones) == 1002
                    assert item['source'] == source
                    found.append(item['id'])
                    if item['id'] == str(object_ids[-1]):
                        assert item['id'] in tombstones
                        assert not item['retention']['restore_allowed']
                        assert 'content_base64' not in item
                        continue
                    assert item['retention']['restore_allowed']
                    if include_bytes:
                        content = base64.b64decode(item['content_base64'], validate=True)
                        assert len(content) == item['size']
                        assert sha256(content).hexdigest() == item['sha256']
                        page_size += len(content)
                    else:
                        assert 'content_base64' not in item
                assert page_size <= 25 * 1024 * 1024
                after = page['next_cursor']
                if after is None:
                    break
            assert after is None
            assert len(set(tombstones)) == 1002
            assert found == list(map(str, object_ids))
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_restore_assignment_binds_reader_to_one_operation_and_current_grant(database_url, monkeypatch):
    import base64
    import sys
    from types import SimpleNamespace

    from bt_runtime.app.db import create_pool, unit_of_work

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    read = module.load('routes.py:producer_facts')
    metadata = module.load('routes.py:producer_metadata')
    sessions = module.load('routes.py:producer_session_facts')
    selection = module.load('routes.py:SessionSelection')
    owner_session, foreign_session = uuid4(), uuid4()
    remove = module.load('source.py:remove_object')
    change = module.load('restore_assignments.py:change_assignment')
    assignment = module.load('restore_assignments.py:RestoreAssignment')
    takeover = module.load('oversight.py:take_over')
    takeover_body = module.load('oversight.py:Takeover')
    pool = await create_pool(database_url)
    subject, reader, administrator, other_admin = (uuid4() for _ in range(4))
    grant, removed_photo = uuid4(), uuid4()
    operation, other = 'test-assigned-restore', 'test-unassigned-restore'
    organization, scoped_operation = uuid4(), 'test-organization-restore'

    def request(actor, scope=None):
        return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)), actor=actor,
                               query_params={'organization_id': str(scope)} if scope else {},
                               state=SimpleNamespace(request_id='test-assignment'))

    def command(revision, *, revoke=False):
        return assignment(command_id=uuid4(), reader_id=reader, expected_revision=revision,
                          reason='Authorize the recovery rehearsal', revoke=revoke)

    async def live_actor(tx, request, *, lock=False):
        return {'id': request.actor}, None

    monkeypatch.setattr(sys.modules[read.__module__], 'live_actor', live_actor)
    monkeypatch.setattr(sys.modules[change.__module__], 'live_actor', live_actor)
    monkeypatch.setattr(sys.modules[takeover.__module__], 'live_actor', live_actor)

    try:
        async with unit_of_work(pool) as tx:
            for account in (subject, reader, administrator, other_admin):
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", account, f'test-{account}@example.invalid')
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES($1,$2,'test-restore',ARRAY['identity.data-requests.restore']),
                    (gen_random_uuid(),$3,'test-operator',ARRAY['identity.membership.manage']),
                    (gen_random_uuid(),$4,'test-operator',ARRAY['identity.membership.manage'])""",
                grant, reader, administrator, other_admin)
            await tx.execute("""INSERT INTO identity_sessions(id,subject_id,expires_at,revoked_at)
                VALUES($1,$2,now()+interval '1 day',now()),($3,$4,now()+interval '1 day',NULL)""",
                owner_session, subject, foreign_session, reader)
            listing = uuid4()
            await tx.execute("""INSERT INTO identity_l19_possession(listing_id,subject_id,proof)
                VALUES($1,$2,'{}')""", listing, subject)
            await tx.execute("""INSERT INTO identity_l19_possession_photos
                (id,listing_id,subject_id,challenge_id,content,created_at,submitted_at)
                VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),$3,now(),now()),
                      ($4,$1,$2,gen_random_uuid(),$3,now(),now())""",
                listing, subject, b'test-assignment-private-photo', removed_photo)
            await remove(tx, 'identity_l19_possession_photos', removed_photo, subject, None, 1)
            for key in (operation, other):
                await invoke(tx, 'create', [key, str(subject), str(subject), None, 'export', 0,
                                            datetime.now(timezone.utc)], operator=str(administrator))
            await tx.execute("""INSERT INTO l02_businesses
                (id,legal_name,public_name,kind,capabilities,assurance_reference,created_by)
                VALUES($1,'Test business','Test business','dealer','{}','test-assurance',$2)""", organization, subject)
            for member in (subject, reader):
                await tx.execute("""INSERT INTO l02_memberships(id,business_id,subject_id,capabilities,intervention_scope)
                    VALUES(gen_random_uuid(),$1,$2,'{}','test-scope')""", organization, member)
                await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role)
                    VALUES(gen_random_uuid(),$1,$2,'dealer')""", member, organization)
            await invoke(tx, 'create', [scoped_operation, str(subject), str(subject), str(organization),
                                        'export', 0, datetime.now(timezone.utc)], operator=str(administrator))
        owner_view = await read(operation, request(subject), after=None)
        assert owner_view == {
            'schema_version': 'data-request-producer.v1',
            'operation_id': operation,
            'subject_id': str(subject),
            'organization_id': None,
            'request_revision': 1,
            'state': 'pending',
        }
        with pytest.raises(PublicError) as denied:
            await read(operation, request(reader), include_bytes=True, after=None)
        assert denied.value.status == 403
        candidate = selection(session_ids=[owner_session, foreign_session])
        assert await change(scoped_operation, command(0), request(administrator)) == {'revision': 1}
        scoped_reader = request(reader, organization)
        scoped_facts = await metadata(scoped_operation, scoped_reader)
        assert scoped_facts['operation_id'] == scoped_operation
        assert scoped_facts['organization_id'] == str(organization)
        assert 'revocation' not in scoped_facts
        scoped_bytes = await read(scoped_operation, scoped_reader, include_bytes=True, after=None)
        assert 'revocation' not in scoped_bytes
        for caller in (scoped_reader, request(subject, organization), request(reader)):
            with pytest.raises(PublicError) as denied:
                await sessions(scoped_operation, candidate, caller)
            assert denied.value.status == 403
        with pytest.raises(PublicError) as denied:
            await sessions(operation, candidate, request(reader))
        assert denied.value.status == 403
        first = command(0)
        for actor in (subject, reader, other_admin):
            with pytest.raises(PublicError) as denied:
                await change(operation, first, request(actor))
            assert denied.value.status == 403
        assert await change(operation, first, request(administrator)) == {'revision': 1}
        result = await read(operation, request(reader), include_bytes=True, after=None)
        assert result['operation_id'] == operation
        item, = result['objects']
        assert base64.b64decode(item['content_base64']) == b'test-assignment-private-photo'
        with pytest.raises(PublicError) as denied:
            await read(other, request(reader), include_bytes=True, after=None)
        assert denied.value.status == 403

        assert await change(operation, first, request(administrator)) == {'revision': 1}
        async with unit_of_work(pool) as tx:
            await tx.execute("UPDATE identity_accounts SET status='suspended' WHERE id=$1", administrator)
            await tx.execute("UPDATE identity_access_grants SET permissions=permissions || 'identity.data-requests.oversight'::text WHERE id=$1", grant)
        transfer = takeover_body(command_id=uuid4(), expected_revision=result['request_revision'],
                                 reason='Restore oversight to revoke byte access')
        with pytest.raises(PublicError) as denied:
            await takeover(operation, transfer, request(reader))
        assert denied.value.status == 403
        assert await takeover(operation, transfer, request(other_admin)) == {'revision': result['request_revision'] + 1}
        with pytest.raises(PublicError):
            await change(operation, command(1, revoke=True), request(administrator))
        await change(operation, command(1, revoke=True), request(other_admin))
        with pytest.raises(PublicError) as denied:
            await read(operation, request(reader), include_bytes=True, after=None)
        assert denied.value.status == 403

        await change(operation, command(2), request(other_admin))
        async with unit_of_work(pool) as tx:
            await tx.execute('UPDATE identity_access_grants SET revoked_at=now() WHERE id=$1', grant)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES(gen_random_uuid(),$1,'test-restore',ARRAY['identity.data-requests.restore'])""", reader)
        with pytest.raises(PublicError) as denied:
            await read(operation, request(reader), include_bytes=True, after=None)
        assert denied.value.status == 403
        with pytest.raises(PublicError) as denied:
            await metadata(operation, request(reader))
        assert denied.value.status == 403

        with pytest.raises(PublicError) as denied:
            await sessions(operation, candidate, request(reader))
        assert denied.value.status == 403

        stamp = module.load('policy.py:stamp')
        now = datetime.now(timezone.utc)
        async with unit_of_work(pool) as tx:
            await tx.execute("""UPDATE identity_data_requests SET body=(body::jsonb ||
                jsonb_build_object('submitted_at',$2::text,'export_expires_at',$3::text))::text
                WHERE id=$1""", operation, stamp(now - timedelta(days=2)), stamp(now + timedelta(hours=1)))
        replacement = command(3)
        assert await change(operation, replacement, request(other_admin)) == {'revision': 4}
        assert await change(operation, replacement, request(other_admin)) == {'revision': 4}
        with pytest.raises(PublicError) as denied:
            await read(operation, request(reader), include_bytes=True)
        assert denied.value.status == 403

        async with unit_of_work(pool) as tx:
            await tx.execute('INSERT INTO identity_data_exports(operation_id,content) VALUES($1,$2)',
                             operation, b'test-assembled-export')
            migration = next(path for path in module.migrations if path.name.startswith('L19_0027_'))
            await tx.execute(migration.read_text())
            expiry = await tx.fetchval("SELECT body::jsonb->>'export_expires_at' FROM identity_data_requests WHERE id=$1",
                                       operation)
            assert now <= module.load('store.py:parse')(expiry) <= datetime.now(timezone.utc)
            result = await invoke(tx, 'lookup', [operation, str(subject), str(subject), None,
                                                datetime.now(timezone.utc)], operator=None)
            assert not result['export_available']
        with pytest.raises(PublicError) as denied:
            await read(operation, request(reader), include_bytes=True)
        assert denied.value.status == 403
        facts = await metadata(operation, request(reader))
        assert facts['operation_id'] == operation
        assert facts['revocation']['revoked_sessions'] == 1
        assert facts['revocation']['latest_at'] is not None
        assert facts['tombstones'][0]['object_id'] == str(removed_photo)
        current_item, = facts['objects']
        assert current_item['sha256'] == item['sha256']
        assert current_item['retention']['restore_allowed']
        session_page = await sessions(operation, candidate, request(reader))
        assert session_page['operation_id'] == operation
        assert session_page['subject_id'] == str(subject)
        assert session_page['request_revision'] == facts['request_revision']
        assert [(item['session_id'], item['status']) for item in session_page['sessions']] == [
            (str(owner_session), 'revoked'), (str(foreign_session), 'missing'),
        ]
        with pytest.raises(PublicError) as denied:
            await sessions(other, candidate, request(reader))
        assert denied.value.status == 403
        assert 'content_base64' not in current_item
        await change(operation, command(4, revoke=True), request(other_admin))
        with pytest.raises(PublicError) as denied:
            await metadata(operation, request(reader))
        assert denied.value.status == 403
        with pytest.raises(PublicError) as denied:
            await sessions(operation, candidate, request(reader))
        assert denied.value.status == 403
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_operator_export_requires_independent_oversight(database_url, monkeypatch):
    from types import SimpleNamespace

    from bt_runtime.app.db import create_pool, unit_of_work

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    command = module.load('routes.py:command')
    model = module.load('routes.py:Command')
    pool = await create_pool(database_url)
    requester, delegate = uuid4(), uuid4()
    request = SimpleNamespace(query_params={}, app=SimpleNamespace(state=SimpleNamespace(pool=pool)),
                              state=SimpleNamespace(request_id='test-independent-oversight'))

    async def live_actor(tx, request, *, lock=False):
        return {'id': requester}, None

    monkeypatch.setattr(__import__(command.__module__, fromlist=['command']), 'live_actor', live_actor)
    body = model(operation_id='test-operator-export', kind='export',
                 schema_version='data-requests.v1', expected_revision=0)
    try:
        async with unit_of_work(pool) as tx:
            for account in (requester, delegate):
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", account, f'test-{account}@example.invalid')
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES(gen_random_uuid(),$1,'operator',ARRAY['identity.membership.manage'])""", requester)
        with pytest.raises(PublicError) as denied:
            await command(body, request)
        assert denied.value.status == 503
        async with unit_of_work(pool) as tx:
            assert not await tx.fetchval('SELECT 1 FROM identity_data_requests WHERE id=$1', body.operation_id)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES(gen_random_uuid(),$1,'data-requests:oversight',ARRAY['identity.data-requests.oversight'])""",
                delegate)
        created = await command(body, request)
        assert created['responsible_operator_id'] == str(delegate)
        assert await command(body, request) == created
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_owner_producer_status_only_returns_request_fields(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    read = module.load('routes.py:producer_facts')
    routes = __import__(read.__module__, fromlist=['producer_facts'])
    lookup = AsyncMock(return_value={
        'operation_id': 'test-owner-status', 'subject_id': str(uuid4()), 'organization_id': None,
        'revision': 2, 'state': 'partial', 'objects': [{'id': str(uuid4())}],
        'tombstones': [{'object_id': str(uuid4())}], 'next_cursor': 'test-private-cursor',
    })
    monkeypatch.setattr(routes, 'call', lookup)
    result = await read('test-owner-status', SimpleNamespace(), after='test-private-cursor')
    assert result == {
        'schema_version': 'data-request-producer.v1', 'operation_id': 'test-owner-status',
        'subject_id': lookup.return_value['subject_id'], 'organization_id': None,
        'request_revision': 2, 'state': 'partial',
    }
    assert lookup.await_args.args[1] == 'lookup'


@pytest.mark.asyncio
async def test_deletion_facts_include_only_removals_acknowledged_for_that_request(database_url, monkeypatch):
    from types import SimpleNamespace

    from bt_runtime.app.db import create_pool, unit_of_work

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    invoke = module.load('postgres.py:invoke')
    removals = module.load('routes.py:producer_removals')
    facts = module.load('facts.py:deletion_facts')
    remove = module.load('source.py:remove_object')
    monkeypatch.setattr(__import__(facts.__module__, fromlist=['PAGE_SIZE']), 'PAGE_SIZE', 1)

    async def live_actor(tx, request, *, lock=False):
        return {'id': request.subject}, None

    monkeypatch.setattr(__import__(removals.__module__, fromlist=['live_actor']), 'live_actor', live_actor)
    pool = await create_pool(database_url)
    subject, stranger = uuid4(), uuid4()
    organization = uuid4()
    photo_ids = sorted(uuid4() for _ in range(4))
    operation, other, export = 'test-deletion-facts', 'test-other-deletion', 'test-unrelated-export'
    source = 'l02_listing_reviews'
    now = datetime.now(timezone.utc)
    request = SimpleNamespace(subject=subject, query_params={'organization_id': str(organization)},
                              app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    try:
        async with unit_of_work(pool) as tx:
            for account in (subject, stranger):
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", account, f'test-{account}@example.invalid')
            await tx.execute("""INSERT INTO l02_businesses
                (id,legal_name,public_name,kind,capabilities,assurance_reference,created_by)
                VALUES($1,'Test business','Test business','dealer','{}','test-assurance',$2)""", organization, subject)
            for member in (subject, stranger):
                await tx.execute("""INSERT INTO l02_memberships(id,business_id,subject_id,capabilities,intervention_scope)
                    VALUES(gen_random_uuid(),$1,$2,'{}','test-scope')""", organization, member)
                await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,organization_id,role)
                    VALUES(gen_random_uuid(),$1,$2,'dealer')""", member, organization)
            for key, kind in ((operation, 'delete'), (other, 'delete'), (export, 'export')):
                await invoke(tx, 'create', [key, str(subject), str(subject), str(organization), kind, 0, now],
                             operator='test-operator')
            for photo, removal_operation in zip(photo_ids, (operation, other, None, operation)):
                await tx.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                    VALUES(gen_random_uuid(),$1::jsonb,$2::jsonb,'test-photo')""",
                    json.dumps({'actor_id': str(subject), 'organization_id': str(organization)}),
                    json.dumps({'evidence_ref': str(photo), 'revision': 3}))
                await remove(tx, source, photo, subject, str(organization), 3, removal_operation)
        first = await removals(operation, request)
        second = await removals(operation, request, after=first['next_cursor'])
        assert first['operation_id'] == second['operation_id'] == operation
        assert first['organization_id'] == str(organization)
        assert first['subject_id'] == str(subject)
        assert first['request_revision'] == 1
        for page, photo in zip((first, second), (photo_ids[0], photo_ids[3])):
            tombstone, = page['tombstones']
            assert set(tombstone) == {'source', 'object_id', 'source_revision', 'removed_at'}
            assert (tombstone['source'], tombstone['object_id'], tombstone['source_revision']) == (
                source, str(photo), 3)
        assert second['next_cursor'] is None
        with pytest.raises(PublicError) as denied:
            await removals(export, request)
        assert denied.value.status == 403
        request.subject = stranger
        with pytest.raises(PublicError) as denied:
            await removals(operation, request)
        assert denied.value.status == 403
        request.subject = subject
        request.query_params = {}
        with pytest.raises(PublicError) as denied:
            await removals(operation, request)
        assert denied.value.status == 403
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_independent_removal_read_checks_reader_scope_only(monkeypatch):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    removals = module.load('routes.py:producer_removals')
    routes = __import__(removals.__module__, fromlist=['producer_removals'])
    deletion_facts = module.load('facts.py:deletion_facts')
    facts = __import__(deletion_facts.__module__, fromlist=['deletion_facts'])
    subject, reader, organization = uuid4(), uuid4(), str(uuid4())
    operation = 'test-revoked-requester-removals'
    tx = AsyncMock()

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(routes, 'unit_of_work', transaction)
    live = AsyncMock(return_value=({'id': reader}, uuid4()))
    monkeypatch.setattr(routes, 'live_actor', live)
    monkeypatch.setattr(routes, 'operation_subject', AsyncMock(return_value=subject))
    scope = AsyncMock(return_value=organization)
    monkeypatch.setattr(routes, 'organization_scope', scope)
    assigned = AsyncMock(return_value=None)
    monkeypatch.setattr(routes, 'assigned', assigned)
    result = {'operation_id': operation, 'tombstones': [], 'next_cursor': None}
    read = AsyncMock(return_value=result)
    monkeypatch.setattr(facts, 'deletion_facts', read)
    request = SimpleNamespace(query_params={'organization_id': organization},
                              app=SimpleNamespace(state=SimpleNamespace(pool=None)),
                              state=SimpleNamespace(request_id='test-removal-read'))

    with pytest.raises(PublicError) as denied:
        await removals(operation, request)
    assert denied.value.status == 403
    read.assert_not_awaited()
    tx.execute.assert_not_awaited()

    scope.reset_mock()
    assigned.return_value = 1
    assert await removals(operation, request) == result
    live.assert_awaited_with(tx, request, lock=True)
    scope.assert_awaited_once_with(tx, reader, organization)
    assigned.assert_awaited_with(tx, operation, subject, reader, organization)
    read.assert_awaited_once_with(tx, operation, subject, organization, None)
    assert 'data-request.removals.read' in tx.execute.await_args.args[0]


@pytest.mark.asyncio
@pytest.mark.parametrize('stage', ['audit', 'session', 'commit'])
@pytest.mark.parametrize('window', ['operation', 'source'])
async def test_restore_rechecks_deadlines_before_returning_bytes(monkeypatch, stage, window):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, Mock

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    restore = module.load('routes.py:restore_facts')
    routes = __import__(restore.__module__, fromlist=['restore_facts'])
    current = module.load('facts.py:current')
    facts = __import__(current.__module__, fromlist=['current'])
    reader, subject = uuid4(), uuid4()
    start = datetime.now(timezone.utc)
    cutoff = start + timedelta(seconds=1)
    later = cutoff + timedelta(seconds=1)
    clock = Mock()
    clock.now.return_value = start
    tx = AsyncMock()

    def advance(at):
        if stage == at:
            clock.now.return_value = cutoff

    @asynccontextmanager
    async def transaction(pool):
        yield tx
        advance('commit')

    async def audit(*args):
        advance('audit')

    async def live_actor(tx, request, *, lock=False):
        if lock:
            advance('session')
        return {'id': reader}, None

    expired = {'retention': {'restore_allowed': True, 'expires_at': cutoff.isoformat()},
               'content_base64': 'test-private-bytes'}
    fresh = {'retention': {'restore_allowed': True, 'expires_at': later.isoformat()},
             'content_base64': 'test-fresh-bytes'}
    page = {'producer_bytes_expires_at': (cutoff if window == 'operation' else later).isoformat(),
            'objects': [expired, fresh]}
    tx.execute.side_effect = audit
    monkeypatch.setattr(routes, 'datetime', clock)
    monkeypatch.setattr(routes, 'unit_of_work', transaction)
    monkeypatch.setattr(routes, 'live_actor', live_actor)
    monkeypatch.setattr(routes, 'operation_subject', AsyncMock(return_value=subject))
    monkeypatch.setattr(routes, 'restore_scope', AsyncMock(return_value=None))
    monkeypatch.setattr(facts, 'current', AsyncMock(return_value=page))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None)),
                              state=SimpleNamespace(request_id='test-response-deadline'))

    if window == 'operation':
        with pytest.raises(PublicError) as denied:
            await restore('test-response-deadline', request, include_bytes=True, after=None)
        assert denied.value.status == 403
    else:
        result = await restore('test-response-deadline', request, include_bytes=True, after=None)
        assert result['objects'] == [
            {'retention': {'authority': 'unavailable', 'restore_allowed': False}}, fresh,
        ]
