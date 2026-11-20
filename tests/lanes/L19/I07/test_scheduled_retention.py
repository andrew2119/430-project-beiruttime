"""Retention acts on current producer records and preserves generation-specific acknowledgements."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import pytest
import service_app
from bt_runtime.app.db import create_pool, unit_of_work
from bt_runtime.modules import discover

RUNTIME = Path(service_app.__file__).resolve().parent.parent
MODULES = RUNTIME / 'modules'
if not MODULES.is_dir():
    MODULES = RUNTIME.parent / 'modules'


@pytest.mark.asyncio
async def test_hold_release_acknowledges_photo_removal_once():
    module = next(m for m in discover(MODULES) if m.id == 'L01.private-seller')
    reconcile = module.load('retention.py:reconcile_photo')
    now = datetime.now(timezone.utc)
    photo = dict(id=uuid4(), subject_id=uuid4(), listing_id=uuid4(), challenge_id=uuid4())
    review = dict(reviewer_id=uuid4(), revision=1, final_review_at=now - timedelta(days=31), active_case=True)
    facts = {key: str(photo[key]) for key in ('subject_id', 'listing_id', 'challenge_id')}
    facts.update(photo_id=str(photo['id']), reviewer_id=str(review['reviewer_id']),
                 final_review_at=review['final_review_at'])

    class Transaction:
        has_photo = True

        def __init__(self):
            self.writes = []

        async def fetchrow(self, sql, *args):
            if 'FROM identity_accounts' in sql:
                assert 'FOR UPDATE' in sql and args == (photo['subject_id'],)
                return {'id': photo['subject_id']}
            assert args == (photo['id'],)
            return photo if self.has_photo else None

        async def execute(self, sql, *args):
            self.writes.append((sql, args))
            if sql.startswith('DELETE'):
                self.has_photo = False
                return 'DELETE 1'
            if sql.startswith('INSERT'):
                assert 'identity_data_subject_has_hold' in sql
                assert args[2:] == (facts['reviewer_id'], review['revision'], review['active_case'])
                return 'INSERT 0 1'

    tx = Transaction()
    held = {**facts, 'active_case': True, 'assignment_revision': 1}
    assert not await reconcile(tx, photo['id'], held, now)
    assert tx.has_photo and tx.writes[-1][1][-1] is True
    assert all('tombstones' not in sql for sql, _ in tx.writes)

    review.update(active_case=False, revision=2)
    released = {**facts, 'active_case': False, 'assignment_revision': 2}
    assert await reconcile(tx, photo['id'], released, now)
    assert not await reconcile(tx, photo['id'], released, now)
    assert sum(sql.startswith('DELETE') for sql, _ in tx.writes) == 1
    assert not tx.has_photo
    tombstone, = (args for sql, args in tx.writes if 'INSERT INTO identity_possession_tombstones' in sql)
    assert tombstone == (photo['id'], review['final_review_at'], facts['reviewer_id'], 2, False)


@pytest.mark.asyncio
@pytest.mark.parametrize('verdict, audit_only', [('approved', False), ('suspended', False), ('approved', True)])
async def test_sweep_expires_due_proof_without_an_evidence_hold(database_url, verdict, audit_only):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    sweep = module.load('scheduled_retention.py:sweep')
    invoke = module.load('postgres.py:invoke')
    current = module.load('facts.py:current')
    domains = module.load('policy.py:DOMAINS')
    pool = await create_pool(database_url)
    subject, listing, reviewer, first, second, challenge, upload = (uuid4() for _ in range(7))
    now = datetime.now(timezone.utc)
    submitted, reviewed = now - timedelta(days=35), now - timedelta(days=31)
    binding = json.dumps({'actor_id': str(subject), 'organization_id': None})
    proof = dict(state=verdict, revision=3, evidence_ref=str(first), submitted_at=submitted.isoformat())
    content = b'test-private-review-photo'
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-sweep@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                VALUES($1,$2::jsonb,$3::jsonb,$4)""", listing, binding, json.dumps(proof), content)
            await tx.execute("""INSERT INTO l02_listing_review_audit(listing_id,actor_id,action,revision,created_at)
                VALUES($1,$2,'decide',3,$3)""", listing, reviewer, reviewed)
            await tx.execute("""INSERT INTO identity_l19_possession(listing_id,subject_id,proof)
                VALUES($1,$2,$3::jsonb)""", listing, subject, json.dumps(
                dict(challenge_id=str(challenge), state='issued', revision=1, submitted_at=None)))
            await tx.execute("""INSERT INTO identity_l19_possession_photos
                (id,listing_id,subject_id,challenge_id,content,created_at) VALUES($1,$2,$3,$4,$5,$6)""",
                upload, listing, subject, challenge, content, now - timedelta(days=8))
            if audit_only:
                scope = [str(subject), str(subject), None]
                operation = 'test-audit-only-sweep'
                body = await invoke(tx, 'create', [operation, *scope, 'delete', 0, reviewed],
                                    operator='test-operator')
                body.update(state='held', domains={domain: {'state': 'deleted', 'reasons': []}
                                                   for domain in domains})
                body['domains']['orders'] = {'state': 'retained', 'reasons': ['audit']}
                await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1',
                                 operation, json.dumps(body))
                export = 'test-audit-only-restore'
                await invoke(tx, 'create', [export, *scope, 'export', 0, now], operator='test-operator')
                facts = await current(tx, export, subject, include_bytes=True)
                assert {item['id'] for item in facts['objects']} == {str(first), str(upload)}
                for item in facts['objects']:
                    assert not item['retention']['restore_allowed']
                    assert 'content_base64' not in item
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT photo IS NULL FROM l02_listing_reviews WHERE listing_id=$1', listing)
            assert not await tx.fetchval('SELECT 1 FROM identity_l19_possession_photos WHERE id=$1', upload)
            assert {r['object_id'] for r in await tx.fetch('SELECT object_id FROM identity_data_tombstones')} == {
                first, upload,
            }
            # Even identical bytes on the same listing belong to a new evidence generation.
            proof.update(state='pending', evidence_ref=str(second), submitted_at=now.isoformat())
            await tx.execute('UPDATE l02_listing_reviews SET photo=$2,proof=$3::jsonb WHERE listing_id=$1',
                             listing, content, json.dumps(proof))
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            row = await tx.fetchrow('SELECT photo_id,photo FROM l02_listing_reviews WHERE listing_id=$1', listing)
            assert (row['photo_id'], row['photo']) == (second, content)
            assert not await tx.fetchval('SELECT 1 FROM identity_data_tombstones WHERE object_id=$1', second)
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_possession_review_requires_current_assignment_and_preserves_pending_deletion(database_url, monkeypatch):
    from types import SimpleNamespace

    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    command = module.load('possession_facts.py:command')
    generations = module.load('possession_facts.py:generations')
    review_command = module.load('possession_facts.py:ReviewCommand')
    decision = module.load('live_retention.py:decision')
    current = module.load('facts.py:current')
    invoke = module.load('postgres.py:invoke')
    domains = module.load('policy.py:DOMAINS')
    sweep = module.load('scheduled_retention.py:sweep')
    process_source = module.load('transport.py:process_source')
    stamp = module.load('policy.py:stamp')
    pool = await create_pool(database_url)
    subject, listing, operator, reviewer, other, photo, challenge = (uuid4() for _ in range(7))
    now = datetime.now(timezone.utc)
    source = 'identity_l19_possession_photos'
    export_id = 'test-held-photo-export'
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)), actor=operator)

    async def live_actor(tx, request, *, lock=False):
        return {'id': request.actor}, None

    monkeypatch.setattr(__import__(command.__module__, fromlist=['command']), 'live_actor', live_actor)

    def payload(action, revision, **fields):
        return review_command(operation_id=uuid4(), expected_revision=revision,
                              action=action, reason='Test independent review', **fields)

    try:
        async with unit_of_work(pool) as tx:
            for name, account, permission in [
                ('seller', subject, None), ('operator', operator, 'assign'),
                ('reviewer', reviewer, 'review'), ('other', other, 'review'),
            ]:
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,$3,'test-password-hash')""", account, f'test-{name}@example.invalid', name)
                if permission:
                    await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                        VALUES($1,$2,'test-review',$3)""", uuid4(), account, ['identity.private-seller.' + permission])
            await tx.execute("""INSERT INTO identity_l19_possession(listing_id,subject_id,proof)
                VALUES($1,$2,$3::jsonb)""", listing, subject, json.dumps(dict(challenge_id=str(challenge), state='pending')))
            await tx.execute("""INSERT INTO identity_l19_possession_photos
                (id,listing_id,subject_id,challenge_id,content,created_at,submitted_at)
                VALUES($1,$2,$3,$4,$5,$6,$6)""",
                photo, listing, subject, challenge, b'test-possession-bytes', now - timedelta(days=32))
            assert (await decision(tx, subject, source, photo))['decision'] == 'retain'
            await tx.execute('UPDATE identity_l19_possession SET proof=$2::jsonb WHERE listing_id=$1',
                             listing, json.dumps(dict(challenge_id=str(uuid4()), state='issued', revision=3)))
        assert await generations(listing, request) == {
            'items': [{'photo_id': str(photo), 'revision': 0, 'finalized': False}], 'next_cursor': None,
        }
        async with unit_of_work(pool) as tx:
            await invoke(tx, 'create', [export_id, str(subject), str(subject), None, 'export', 0, now],
                         operator=str(operator))
            facts = await current(tx, export_id, subject)
            assert facts['objects'][0]['retention']['restore_allowed']
        assert await command(photo, payload('assign', 0, reviewer_id=reviewer), request) == {'revision': 1}
        async with unit_of_work(pool) as tx:
            assert (await decision(tx, subject, source, photo))['decision'] == 'retain'
        request.actor = other
        with pytest.raises(HTTPException) as denied:
            await command(photo, payload('finalize', 1, active_case=False, verdict='approved'), request)
        assert denied.value.status_code == 403
        request.actor = reviewer
        assert await command(photo, payload('finalize', 1, active_case=True, verdict='approved'), request) == {'revision': 2}
        async with unit_of_work(pool) as tx:
            await tx.execute("""UPDATE identity_data_possession_reviews SET final_review_at=$2 WHERE photo_id=$1""",
                             photo, now - timedelta(days=31))
            deletion = await invoke(tx, 'create', [
                'test-pending-delete', str(subject), str(subject), None, 'delete', 0, now - timedelta(days=31),
            ], operator=str(operator))
            await process_source(tx, deletion)
            held = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1',
                                                deletion['operation_id']))['domains']['identity']
            assert held['state'] == 'retained' and held['reasons'] == ['active_case']
            assert datetime.fromisoformat(held['next_review_at']) > now
        request.actor = operator
        replace = payload('assign', 2, reviewer_id=other)
        with pytest.raises(HTTPException) as conflict:
            await command(photo, replace, request)
        assert conflict.value.status_code == 409
        async with unit_of_work(pool) as tx:
            await tx.execute('UPDATE identity_access_grants SET revoked_at=now() WHERE subject_id=$1', reviewer)
        assert await command(photo, replace, request) == {'revision': 3}
        assert await command(photo, replace, request) == {'revision': 3}
        async with unit_of_work(pool) as tx:
            review = await tx.fetchrow('SELECT final_review_at,active_case FROM identity_data_possession_reviews WHERE photo_id=$1', photo)
            assert review['final_review_at'] == now - timedelta(days=31)
            assert review['active_case']
        request.actor = other
        release = payload('case', 3, active_case=False)
        assert await command(photo, release, request) == {'revision': 4}
        assert await command(photo, release, request) == {'revision': 4}
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT 1 FROM identity_l19_possession_photos WHERE id=$1', photo)
            facts = await current(tx, export_id, subject, include_bytes=True)
            item, = facts['objects']
            assert not item['retention']['restore_allowed']
            assert 'content_base64' not in item
            body = json.loads(await tx.fetchval(
                "SELECT body FROM identity_data_requests WHERE id='test-pending-delete'"))
            receipt = body['domains']['identity']
            assert receipt['reasons'] == []
            closed_at = datetime.fromisoformat(receipt['obligations_closed_at'])
            assert closed_at >= now
            assert datetime.fromisoformat(body['due_at']) == closed_at + timedelta(days=30)
            body['due_at'] = stamp(now - timedelta(days=1))
            await tx.execute("UPDATE identity_data_requests SET body=$1 WHERE id='test-pending-delete'",
                             json.dumps(body))
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT 1 FROM identity_l19_possession_photos WHERE id=$1', photo)
            facts = await current(tx, export_id, subject, include_bytes=True)
            item, = facts['objects']
            assert not item['retention']['restore_allowed']
            assert 'content_base64' not in item
            body['domains'] = {domain: {'state': 'deleted', 'reasons': []}
                               for domain in domains if domain != 'identity'}
            await tx.execute("UPDATE identity_data_requests SET body=$1 WHERE id='test-pending-delete'",
                             json.dumps(body))
        async with unit_of_work(pool) as tx:
            facts = await current(tx, export_id, subject, include_bytes=True)
            item, = facts['objects']
            assert not item['retention']['restore_allowed']
            assert 'content_base64' not in item
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT 1 FROM identity_l19_possession_photos WHERE id=$1', photo)
            operation = await tx.fetchval("SELECT body FROM identity_data_requests WHERE id='test-pending-delete'")
            await process_source(tx, json.loads(operation))
            assert not await tx.fetchval('SELECT 1 FROM identity_l19_possession_photos WHERE id=$1', photo)
            tombstone = await tx.fetchrow(
                'SELECT operation_id,source_revision FROM identity_data_tombstones WHERE object_id=$1', photo)
            assert tuple(tombstone.values()) == ('test-pending-delete', 4)
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize(('replace', 'verdict'), [
    (False, 'approved'), (True, 'approved'), (False, 'correction'), (False, 'suspended'),
])
async def test_listing_edit_retains_old_generation_until_source_deadline(database_url, replace, verdict):
    import base64

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    current = module.load('facts.py:current')
    invoke = module.load('postgres.py:invoke')
    sweep = module.load('scheduled_retention.py:sweep')
    pool = await create_pool(database_url)
    subject, listing, photo, replacement = (uuid4() for _ in range(4))
    now = datetime.now(timezone.utc)
    content = b'test-detached-private-photo'
    binding = {'actor_id': str(subject), 'expected_revision': 1}
    proof = dict(state=verdict, revision=3, evidence_ref=str(photo),
                 submitted_at=(now - timedelta(days=2)).isoformat())
    operation = 'test-detached-restore'
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-detach@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                VALUES($1,$2::jsonb,$3::jsonb,$4)""", listing, json.dumps(binding), json.dumps(proof), content)
            await tx.execute("""INSERT INTO l02_listing_review_audit(listing_id,action,revision,created_at)
                VALUES($1,'decide',3,$2)""", listing, now - timedelta(days=1))
            if replace:
                new_proof = dict(proof, state='pending', revision=4, evidence_ref=str(replacement))
                await tx.execute('UPDATE l02_listing_reviews SET proof=$2::jsonb,photo=$3 WHERE listing_id=$1',
                                 listing, json.dumps(new_proof), b'test-replacement-photo')
            elif verdict == 'correction':
                challenge = dict(state='issued', revision=4, challenge_id=str(uuid4()))
                await tx.execute('UPDATE l02_listing_reviews SET proof=$2::jsonb WHERE listing_id=$1',
                                 listing, json.dumps(challenge))
            else:
                binding['expected_revision'] += 1
                await tx.execute('UPDATE l02_listing_reviews SET binding=$2::jsonb WHERE listing_id=$1',
                                 listing, json.dumps(binding))
            await invoke(tx, 'create', [operation, str(subject), str(subject), None, 'export', 0, now],
                         operator='test-operator')
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            facts = await current(tx, operation, subject, include_bytes=True)
            old = next(item for item in facts['objects'] if item['id'] == str(photo))
            assert old['source'] == 'l02_listing_reviews'
            assert old['retention']['restore_allowed']
            assert base64.b64decode(old['content_base64']) == content
            assert facts['tombstones'] == []
            await tx.execute("""UPDATE identity_detached_listing_photos
                SET reviewed_at=now()-interval '31 days' WHERE photo_id=$1""", photo)
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            facts = await current(tx, operation, subject)
            assert [item['id'] for item in facts['objects']] == ([str(replacement)] if replace else [])
            tombstone, = facts['tombstones']
            assert tombstone['source'] == old['source']
            assert tombstone['object_id'] == old['id']
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('state', ['pending', 'issued', 'suspended', 'approved', 'rejected'])
async def test_detached_review_closure_starts_retention_without_changing_current_listing(
    database_url, monkeypatch, state,
):
    from types import SimpleNamespace

    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    pending = module.load('detached_reviews.py:pending')
    decision = module.load('live_retention.py:decision')
    close = module.load('detached_reviews.py:close')
    closure = module.load('detached_reviews.py:Closure')
    sweep = module.load('scheduled_retention.py:sweep')
    invoke = module.load('postgres.py:invoke')
    process_source = module.load('transport.py:process_source')
    domains = module.load('policy.py:DOMAINS')
    pool = await create_pool(database_url)
    seller, operator, listing, photo = (uuid4() for _ in range(4))
    binding = {'actor_id': str(seller), 'expected_revision': 1}
    active_proof = dict(state='issued', revision=3, challenge_id=str(uuid4()))
    legacy = state == 'issued'
    proof = active_proof if legacy else dict(state=state, revision=3, evidence_ref=str(photo),
                                            reviewer_id=str(operator))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)), actor=seller)

    async def live_actor(tx, request, *, lock=False):
        return {'id': request.actor}, None

    monkeypatch.setattr(__import__(close.__module__, fromlist=['close']), 'live_actor', live_actor)
    body = closure(operation_id=uuid4(), expected_revision=3, reason='Close review for the superseded binding')
    now = datetime.now(timezone.utc)
    deletion = 'test-reconciled-deletion' if state in {'approved', 'rejected'} else None
    try:
        async with unit_of_work(pool) as tx:
            for actor in (seller, operator):
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", actor, f'test-{actor}@example.invalid')
                await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                    VALUES(gen_random_uuid(),$1,'test-operator',ARRAY['identity.private-seller.assign'])""", actor)
            await tx.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                VALUES($1,$2::jsonb,$3::jsonb,$4)""", listing, json.dumps(binding), json.dumps(proof), b'test-photo')
            if legacy:
                # Recreate a row carried forward from before the reconciliation migration.
                photo = await tx.fetchval('SELECT photo_id FROM l02_listing_reviews WHERE listing_id=$1', listing)
                await tx.execute(next(path for path in module.migrations if path.name.startswith('L19_0016_')).read_text())
                assert not await decision(tx, seller, 'identity_detached_listing_photos', photo)
            else:
                binding['expected_revision'] = 2
                await tx.execute('UPDATE l02_listing_reviews SET binding=$2::jsonb,proof=NULL WHERE listing_id=$1',
                                 listing, json.dumps(binding))
            if deletion:
                assert await decision(tx, seller, 'identity_detached_listing_photos', photo) is None
                scope = [deletion, str(seller), str(seller), None]
                request_body = await invoke(tx, 'create', [*scope, 'delete', 0, now - timedelta(days=31)],
                                            operator=str(operator))
                request_body['domains'] = {domain: {'state': 'deleted', 'reasons': []}
                                           for domain in domains if domain != 'identity'}
                await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1',
                                 deletion, json.dumps(request_body))
                await process_source(tx, request_body)
                assert await tx.fetchval('SELECT photo FROM identity_detached_listing_photos WHERE photo_id=$1', photo)
        await sweep(pool, None)
        with pytest.raises(HTTPException) as denied:
            await close(photo, body, request)
        assert denied.value.status_code == 403
        request.actor = operator
        assert await pending(listing, request) == {
            'items': [{'photo_id': photo, 'revision': 3}], 'next_cursor': None,
        }
        result = await close(photo, body, request)
        assert result['revision'] == 4
        assert await close(photo, body, request) == result
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT photo FROM identity_detached_listing_photos WHERE photo_id=$1', photo)
            retained = await decision(tx, seller, 'identity_detached_listing_photos', photo)
            assert retained['decision'] == 'retain' and retained['revision'] == 4
            audit = await tx.fetchrow('SELECT * FROM identity_detached_listing_closures WHERE operation_id=$1',
                                      body.operation_id)
            assert (audit['actor_id'], audit['photo_id'], audit['reason']) == (operator, photo, body.reason)
            await tx.execute("""UPDATE identity_detached_listing_photos
                SET closed_at=now()-interval '31 days' WHERE photo_id=$1""", photo)
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            if deletion:
                fresh = await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', deletion)
                await process_source(tx, json.loads(fresh))
                assert (await invoke(tx, 'lookup', [*scope, now], operator=None))['state'] == 'complete'
            assert not await tx.fetchval('SELECT 1 FROM identity_detached_listing_photos WHERE photo_id=$1', photo)
            tombstone = await tx.fetchrow(
                'SELECT source_revision,operation_id FROM identity_data_tombstones WHERE object_id=$1', photo)
            assert tuple(tombstone) == (4, deletion)
            current = await tx.fetchval('SELECT proof FROM l02_listing_reviews WHERE listing_id=$1', listing)
            assert (json.loads(current) if current else None) == (active_proof if legacy else None)
        assert await close(photo, body, request) == result
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_private_seller_reconciliation_checks_current_review_and_request_holds(database_url):
    modules = {module.id: module for module in discover(MODULES)}
    reconcile = modules['L01.private-seller'].load('retention.py:reconcile_photo')
    invoke = modules['L19.data-requests'].load('postgres.py:invoke')
    process_source = modules['L19.data-requests'].load('transport.py:process_source')
    domains = modules['L19.data-requests'].load('policy.py:DOMAINS')
    pool = await create_pool(database_url)
    seller, reviewer, listing, challenge, photo = (uuid4() for _ in range(5))
    now = datetime.now(timezone.utc)
    final = now - timedelta(days=31)
    facts = dict(photo_id=str(photo), listing_id=str(listing), challenge_id=str(challenge),
                 subject_id=str(seller), reviewer_id=str(reviewer), assignment_revision=2,
                 active_case=False, final_review_at=final)
    operation = 'test-legacy-retention'
    try:
        async with unit_of_work(pool) as tx:
            for account in (seller, reviewer):
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", account, f'test-{account}@example.invalid')
            await tx.execute("""INSERT INTO identity_l19_possession(listing_id,subject_id,proof)
                VALUES($1,$2,'{}')""", listing, seller)
            await tx.execute("""INSERT INTO identity_l19_possession_photos
                (id,listing_id,subject_id,challenge_id,content,created_at,submitted_at)
                VALUES($1,$2,$3,$4,'test-photo',$5,$5)""", photo, listing, seller, challenge, final)
            assert not await reconcile(tx, photo, facts, now)
            await tx.execute("""INSERT INTO identity_data_possession_reviews
                (photo_id,reviewer_id,revision,final_review_at,active_case) VALUES($1,$2,1,$3,true)""",
                photo, reviewer, final)
            assert not await reconcile(tx, photo, facts, now)
            assert not await reconcile(tx, photo, {**facts, 'assignment_revision': 1, 'active_case': True}, now)
            assert await tx.fetchval('SELECT retained_for_case FROM identity_l19_possession_photos WHERE id=$1',
                                     photo)
            assert not await tx.fetchval('SELECT 1 FROM identity_possession_tombstones WHERE photo_id=$1', photo)
            await tx.execute("""UPDATE identity_data_possession_reviews SET revision=2,active_case=false
                WHERE photo_id=$1""", photo)
            body = await invoke(tx, 'create', [operation, str(seller), str(seller), None, 'delete', 0, now],
                                operator='test-operator')
            assert not await reconcile(tx, photo, facts, now)
            body['due_at'] = final.isoformat()
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            assert not await reconcile(tx, photo, facts, now)
            body['domains'] = {domain: {'state': 'deleted', 'reasons': []}
                               for domain in domains if domain != 'identity'}
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
            assert not await reconcile(tx, photo, facts, now)
            assert await tx.fetchval('SELECT 1 FROM identity_l19_possession_photos WHERE id=$1', photo)
            await process_source(tx, body)
            assert not await reconcile(tx, photo, facts, now)
        async with unit_of_work(pool) as tx:
            assert not await tx.fetchval('SELECT 1 FROM identity_l19_possession_photos WHERE id=$1', photo)
            assert not await tx.fetchval('SELECT 1 FROM identity_possession_tombstones WHERE photo_id=$1', photo)
            tombstone = await tx.fetchrow(
                'SELECT operation_id,source_revision FROM identity_data_tombstones WHERE object_id=$1', photo)
            assert tuple(tombstone.values()) == (operation, 2)
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('verdict', ['rejected', 'correction', 'suspended'])
async def test_application_resubmission_preserves_generation_deadlines(database_url, verdict):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    current = module.load('facts.py:current')
    invoke = module.load('postgres.py:invoke')
    sweep = module.load('scheduled_retention.py:sweep')
    pool = await create_pool(database_url)
    subject, application, reviewer, review, original, replacement = (uuid4() for _ in range(6))
    now = datetime.now(timezone.utc)
    operation = 'test-resubmitted-evidence'

    async def submit_evidence(tx, object_id):
        await tx.execute("""INSERT INTO identity_private_evidence
            (id,application_id,subject_id,kind,content,sha256)
            VALUES($1,$2,$3,'identity',$4,encode(sha256($4),'hex'))""",
            object_id, application, subject, b'test-private-evidence')

    async def decide(tx, application_revision, review_revision, reviewed_at):
        await tx.execute("""UPDATE identity_private_applications SET revision=$2,status=$3
            WHERE id=$1""", application, application_revision, verdict)
        await tx.execute("""UPDATE l02_private_reviews
            SET application_revision=$2,revision=$3,state=$4 WHERE id=$1""",
            review, application_revision, review_revision, verdict)
        await tx.execute("""INSERT INTO l02_private_review_history
            (review_id,actor_id,revision,state,reason,created_at)
            VALUES($1,$2,$3,$5,'Test review decision',$4)""", review, reviewer, review_revision, reviewed_at, verdict)

    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-resubmission@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO identity_private_applications
                (id,subject_id,revision,status,identity_name,contact,payout_reference)
                VALUES($1,$2,1,'pending','Test person','test-contact','DEMO-test-payout')""", application, subject)
            await submit_evidence(tx, original)
            await tx.execute("""INSERT INTO l02_private_reviews
                (id,application_id,applicant_id,reviewer_id,application_revision)
                VALUES($1,$2,$3,$4,1)""", review, application, subject, reviewer)
            await decide(tx, 2, 2, now - timedelta(days=45))
            await tx.execute("""UPDATE identity_private_applications SET revision=3,status='pending'
                WHERE id=$1""", application)
            await submit_evidence(tx, replacement)
            await invoke(tx, 'create', [operation, str(subject), str(subject), None, 'export', 0, now],
                         operator='test-operator')
            facts = await current(tx, operation, subject, include_bytes=True)
            items = {item['id']: item for item in facts['objects']}
            assert items[str(original)]['retention']['restore_allowed'] == (verdict == 'correction')
            assert ('content_base64' in items[str(original)]) == (verdict == 'correction')
            assert items[str(replacement)]['content_base64']
            await decide(tx, 4, 3, now)
            if verdict == 'correction':
                generation = await tx.fetchrow("""SELECT superseded_at,reviewed_at
                    FROM identity_private_evidence_generations WHERE application_id=$1 AND submission_revision=1""",
                    application)
                assert generation['superseded_at'] >= now
                assert generation['reviewed_at'] == now - timedelta(days=45)
                await tx.execute("""UPDATE identity_private_evidence_generations
                    SET superseded_at=$2 WHERE application_id=$1 AND submission_revision=1""",
                    application, now - timedelta(days=31))
                expired = await current(tx, operation, subject, include_bytes=True)
                old = next(item for item in expired['objects'] if item['id'] == str(original))
                assert not old['retention']['restore_allowed']
                assert 'content_base64' not in old
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            facts = await current(tx, operation, subject, include_bytes=True)
            item, = facts['objects']
            assert item['id'] == str(replacement)
            assert item['retention']['restore_allowed']
            tombstone, = facts['tombstones']
            assert tombstone['object_id'] == str(original)
            assert tombstone['source_revision'] == 2
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('hold_source', ['photo', 'retention'])
async def test_legacy_hold_requires_an_explicit_case_closure(database_url, monkeypatch, hold_source):
    from types import SimpleNamespace

    from fastapi import HTTPException

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    command = module.load('possession_facts.py:command')
    model = module.load('possession_facts.py:ReviewCommand')
    decision = module.load('live_retention.py:decision')
    subject_has_hold = module.load('live_retention.py:subject_has_hold')
    invoke = module.load('postgres.py:invoke')
    process_source = module.load('transport.py:process_source')
    pool = await create_pool(database_url)
    subject, operator, reviewer, listing, photo = (uuid4() for _ in range(5))
    now = datetime.now(timezone.utc)
    request = SimpleNamespace(actor=operator, app=SimpleNamespace(state=SimpleNamespace(pool=pool)))

    async def live_actor(tx, request, *, lock=False):
        return {'id': request.actor}, None

    monkeypatch.setattr(__import__(command.__module__, fromlist=['command']), 'live_actor', live_actor)

    def payload(action, revision, **fields):
        return model(operation_id=uuid4(), action=action, expected_revision=revision,
                     reason='Record independent case review', **fields)

    try:
        async with unit_of_work(pool) as tx:
            for actor, permission in [(subject, None), (operator, 'assign'), (reviewer, 'review')]:
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", actor, f'test-{actor}@example.invalid')
                if permission:
                    await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                        VALUES(gen_random_uuid(),$1,'test-review',$2)""",
                        actor, ['identity.private-seller.' + permission])
            await tx.execute("""INSERT INTO identity_l19_possession(listing_id,subject_id,proof)
                VALUES($1,$2,'{}')""", listing, subject)
            await tx.execute("""INSERT INTO identity_l19_possession_photos
                (id,listing_id,subject_id,challenge_id,content,created_at,retained_for_case)
                VALUES($1,$2,$3,gen_random_uuid(),'test-photo',$4,$5)""",
                photo, listing, subject, now - timedelta(days=40), hold_source == 'photo')
            if hold_source == 'retention':
                await tx.execute("""INSERT INTO identity_possession_retention
                    (photo_id,revision,sha256,expires_at,active_case)
                    VALUES($1,1,'test-digest',now()-interval '1 day',true)""", photo)
            migration = next(path for path in module.migrations if path.name.startswith('L19_0022_'))
            backfill = next(statement for statement in migration.read_text().split(';')
                            if statement.lstrip().startswith('INSERT INTO identity_data_legacy_possession_holds'))
            await tx.execute(backfill)
            assert await subject_has_hold(tx, subject, None)
            assert (await decision(tx, subject, 'identity_l19_possession_photos', photo))['decision'] == 'retain'
            deletion = await invoke(tx, 'create', [
                'test-legacy-case', str(subject), str(subject), None, 'delete', 0, now - timedelta(days=40),
            ], operator=str(operator))
            await process_source(tx, deletion)

        assert await command(photo, payload('assign', 0, reviewer_id=reviewer), request) == {'revision': 1}
        request.actor = reviewer
        with pytest.raises(HTTPException) as denied:
            await command(photo, payload('finalize', 1, active_case=False, verdict='approved'), request)
        assert denied.value.status_code == 409
        assert await command(photo, payload('finalize', 1, active_case=True, verdict='approved'), request) == {'revision': 2}
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT 1 FROM identity_data_legacy_possession_holds WHERE photo_id=$1', photo)
        close = payload('case', 2, active_case=False)
        assert await command(photo, close, request) == {'revision': 3}
        assert await command(photo, close, request) == {'revision': 3}
        async with unit_of_work(pool) as tx:
            assert not await tx.fetchval('SELECT 1 FROM identity_data_legacy_possession_holds WHERE photo_id=$1', photo)
            assert not await tx.fetchval('SELECT identity_data_active_possession_case($1)', subject)
            body = json.loads(await tx.fetchval("SELECT body FROM identity_data_requests WHERE id='test-legacy-case'"))
            closed = datetime.fromisoformat(body['domains']['identity']['obligations_closed_at'])
            assert datetime.fromisoformat(body['due_at']) == closed + timedelta(days=30)
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('history', ['closed', 'mismatched', 'incomplete'])
async def test_historical_possession_requires_verifiable_closure(database_url, monkeypatch, history):
    from types import SimpleNamespace

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    current = module.load('facts.py:current')
    invoke = module.load('postgres.py:invoke')
    sweep = module.load('scheduled_retention.py:sweep')
    command = module.load('possession_facts.py:command')
    review_command = module.load('possession_facts.py:ReviewCommand')
    pool = await create_pool(database_url)
    subject, photo, listing, operator, reviewer = (uuid4() for _ in range(5))
    now = datetime.now(timezone.utc)
    final = now - timedelta(days=31)
    operation = 'test-historical-photo'

    async def live_actor(tx, request, *, lock=False):
        return {'id': request.actor}, None

    monkeypatch.setattr(__import__(command.__module__, fromlist=['command']), 'live_actor', live_actor)
    try:
        async with unit_of_work(pool) as tx:
            for actor, permission in [(subject, None), (operator, 'assign'), (reviewer, 'review')]:
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", actor, f'test-{actor}@example.invalid')
                if permission:
                    await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                        VALUES(gen_random_uuid(),$1,'test-review',$2)""",
                        actor, ['identity.private-seller.' + permission])
            await tx.execute("""INSERT INTO identity_l19_possession(listing_id,subject_id,proof)
                VALUES($1,$2,'{}')""", listing, subject)
            await tx.execute("""INSERT INTO identity_l19_possession_photos
                (id,listing_id,subject_id,challenge_id,content,created_at,submitted_at,final_review_at)
                VALUES($1,$2,$3,gen_random_uuid(),'test-photo',$4,$4,$5)""",
                photo, listing, subject, final - timedelta(days=1), final)
            if history != 'incomplete':
                await tx.execute("""INSERT INTO identity_possession_retention
                    (photo_id,revision,sha256,expires_at,final_review_at,active_case)
                    SELECT id,3,CASE WHEN $2 THEN encode(sha256(content),'hex') ELSE 'test-digest' END,
                    now()-interval '1 day',final_review_at,false FROM identity_l19_possession_photos WHERE id=$1""",
                    photo, history == 'closed')
            await invoke(tx, 'create', [operation, str(subject), str(subject), None, 'export', 0, now],
                         operator=str(operator))
            item, = (await current(tx, operation, subject, include_bytes=True))['objects']
            assert not item['retention']['restore_allowed']
            assert 'content_base64' not in item
        await sweep(pool, None)
        async with unit_of_work(pool) as tx:
            facts = await current(tx, operation, subject, include_bytes=True)
            if history == 'closed':
                assert facts['objects'] == []
                tombstone, = facts['tombstones']
                assert tombstone['object_id'] == str(photo)
                assert tombstone['source_revision'] == 3
                return
            assert not facts['objects'][0]['retention']['restore_allowed']
            assert not facts['tombstones']
        request = SimpleNamespace(actor=operator, app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
        await command(photo, review_command(operation_id=uuid4(), action='assign', expected_revision=0,
                      reviewer_id=reviewer, reason='Reconcile historical review'), request)
        async with unit_of_work(pool) as tx:
            item, = (await current(tx, operation, subject, include_bytes=True))['objects']
            assert not item['retention']['restore_allowed']
        request.actor = reviewer
        await command(photo, review_command(operation_id=uuid4(), action='finalize', expected_revision=1,
                      active_case=False, verdict='approved', reason='Finalize historical review'), request)
        async with unit_of_work(pool) as tx:
            item, = (await current(tx, operation, subject, include_bytes=True))['objects']
            assert item['retention']['restore_allowed']
            assert 'content_base64' in item
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('scheduled', [True, False])
async def test_replacement_challenge_preserves_each_generation_expiry(database_url, scheduled):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    sweep = module.load('scheduled_retention.py:sweep')
    invoke = module.load('postgres.py:invoke')
    remove = module.load('source.py:remove')
    domains = module.load('policy.py:DOMAINS')
    pool = await create_pool(database_url)
    subject, listing, old, recent, submitted, current_challenge = (uuid4() for _ in range(6))
    now = datetime.now(timezone.utc)
    try:
        async with unit_of_work(pool) as tx:
            await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                VALUES($1,'test-replacement@example.invalid','Test person','test-password-hash')""", subject)
            await tx.execute("""INSERT INTO identity_l19_possession(listing_id,subject_id,proof)
                VALUES($1,$2,jsonb_build_object('challenge_id',$3::text,'state','issued','revision',3))""",
                listing, subject, str(current_challenge))
            for photo, age, marked in [(old, 8, False), (recent, 6, False), (submitted, 8, True)]:
                created = now - timedelta(days=age)
                await tx.execute("""INSERT INTO identity_l19_possession_photos
                    (id,listing_id,subject_id,challenge_id,content,created_at,submitted_at)
                    VALUES($1,$2,$3,gen_random_uuid(),'test-photo',$4,$5)""",
                    photo, listing, subject, created, created if marked else None)
        if scheduled:
            await sweep(pool, None)
            await sweep(pool, None)
        else:
            async with unit_of_work(pool) as tx:
                operation = 'test-delete-replaced-upload'
                body = await invoke(tx, 'create', [operation, str(subject), str(subject), None, 'delete',
                                                   0, now - timedelta(days=31)], operator='test-operator')
                body['domains'] = {domain: {'state': 'deleted', 'reasons': []}
                                   for domain in domains if domain != 'identity'}
                await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation, json.dumps(body))
                assert not await remove(tx, operation, subject)
        async with unit_of_work(pool) as tx:
            assert {row['id'] for row in await tx.fetch('SELECT id FROM identity_l19_possession_photos')} == {
                recent, submitted,
            }
            tombstone, = await tx.fetch('SELECT source,object_id,subject_id FROM identity_data_tombstones')
            assert tuple(tombstone) == ('identity_l19_possession_photos', old, subject)
            assert await tx.fetchval("""SELECT proof->>'challenge_id' FROM identity_l19_possession
                WHERE listing_id=$1""", listing) == str(current_challenge)
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_suspended_seller_requires_reviewer_correction_after_evidence_expires(database_url):
    import jwt
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from httpx import ASGITransport, AsyncClient

    from bt_runtime.app.settings import Settings
    from service_app.main import create_app

    pool = await create_pool(database_url)
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    sweep = module.load('scheduled_retention.py:sweep')
    seller, reviewer, review, application = (uuid4() for _ in range(4))
    now = datetime.now(timezone.utc)
    expires = now + timedelta(minutes=5)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    settings = Settings(database_url=database_url, service_name='identity',
                        modules_path=MODULES, auth_public_key=public.decode())
    app = create_app(settings)
    app.state.pool = pool

    def headers(actor, session, operation):
        token = jwt.encode(dict(sub=str(actor), sid=str(session), type='access', iat=now, exp=expires,
                                iss=settings.auth_issuer, aud=settings.auth_audience), key, algorithm='RS256')
        return {'Authorization': 'Bearer ' + token, 'Idempotency-Key': operation}

    try:
        async with unit_of_work(pool) as tx:
            seller_session, reviewer_session = uuid4(), uuid4()
            for account, session in [(seller, seller_session), (reviewer, reviewer_session)]:
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", account, f'test-{account}@example.invalid')
                await tx.execute('INSERT INTO identity_sessions(id,subject_id,expires_at) VALUES($1,$2,$3)',
                                 session, account, expires)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES(gen_random_uuid(),$1,'test-reviewer',ARRAY['identity.private-seller.review'])""", reviewer)
            await tx.execute("""INSERT INTO identity_private_applications
                (id,subject_id,revision,status,identity_name,contact,payout_reference)
                VALUES($1,$2,1,'pending','Test person','test-contact','DEMO-test-payout')""", application, seller)
            await tx.execute("""INSERT INTO identity_private_evidence
                (id,application_id,subject_id,kind,content,sha256)
                SELECT gen_random_uuid(),$1,$2,kind,'test-old-evidence',encode(sha256('test-old-evidence'::bytea),'hex')
                FROM unnest(ARRAY['identity','possession']) AS evidence(kind)""", application, seller)
            await tx.execute("UPDATE identity_private_applications SET revision=3 WHERE id=$1", application)
            await tx.execute("""INSERT INTO identity_private_evidence
                (id,application_id,subject_id,kind,content,sha256)
                SELECT gen_random_uuid(),$1,$2,kind,'test-expiring-evidence',encode(sha256('test-expiring-evidence'::bytea),'hex')
                FROM unnest(ARRAY['identity','possession']) AS evidence(kind)""", application, seller)
            await tx.execute("""UPDATE identity_private_applications SET status='suspended',revision=4
                WHERE id=$1""", application)
            await tx.execute("""INSERT INTO l02_private_reviews
                (id,application_id,applicant_id,reviewer_id,application_revision,state)
                VALUES($1,$2,$3,$4,4,'suspended')""", review, application, seller, reviewer)
            await tx.execute("""INSERT INTO l02_private_review_history
                (review_id,actor_id,revision,state,reason,created_at)
                VALUES($1,$2,1,'suspended','Test suspension',$3)""", review, reviewer, now - timedelta(days=31))

        submission = dict(identity_name='Test person', contact='test-contact', payout_reference='DEMO-test-payout',
                          identity_evidence='DEMO:test-fresh-identity', possession_evidence='DEMO:test-fresh-possession',
                          expected_revision=4)
        submit_headers = headers(seller, seller_session, 'test-replace-evidence')
        path = '/v1/private-seller/applications'
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            assert (await client.post(path, json=submission, headers=submit_headers)).status_code == 409
            await sweep(pool, None)
            async with unit_of_work(pool) as tx:
                assert await tx.fetchval('SELECT array_agg(submission_revision) FROM identity_private_evidence') == [1, 1]
                assert await tx.fetchval('SELECT count(*) FROM identity_data_tombstones') == 2

            verdict = dict(revision=1, application_revision=4, state='approved', reason='Test independent approval')
            review_path = f'/v1/private-reviews/{review}/verdict'
            review_headers = headers(reviewer, reviewer_session, 'test-review-fresh-evidence')
            blocked = await client.post(review_path, json=verdict, headers=review_headers)
            assert blocked.status_code == 409
            assert blocked.json()['error']['code'] == 'incomplete_application'
            suspended = await client.post(path, json=submission, headers=submit_headers)
            assert suspended.status_code == 409
            assert suspended.json()['error']['code'] == 'stale_application'
            current = await client.get(f'{path}/me', headers=submit_headers)
            assert current.status_code == 200
            assert current.json()['application']['status'] == 'suspended'
            assert current.json()['application']['revision'] == 4

            correction = await client.post(review_path, json={
                **verdict, 'state': 'correction', 'reason': 'Replace expired application evidence',
            }, headers=headers(reviewer, reviewer_session, 'test-request-correction'))
            assert correction.status_code == 200, correction.text
            stale = await client.post(path, json=submission, headers=submit_headers)
            assert stale.status_code == 409
            submission['expected_revision'] = 5

            submitted = await client.post(path, json=submission, headers=submit_headers)
            assert submitted.status_code == 200, submitted.text
            result = submitted.json()['application']
            assert (result['id'], result['revision'], result['status']) == (str(application), 6, 'pending')
            assert (await client.post(path, json=submission, headers=submit_headers)).json() == submitted.json()
            async with unit_of_work(pool) as tx:
                assert not await tx.fetchval("""SELECT 1 FROM identity_access_grants
                    WHERE subject_id=$1 AND role='private_seller' AND revoked_at IS NULL""", seller)
                evidence = await tx.fetch("""SELECT kind,content,submission_revision
                    FROM identity_private_evidence WHERE application_id=$1 AND submission_revision=6 ORDER BY kind""", application)
                assert [tuple(row) for row in evidence] == [
                    ('identity', b'DEMO:test-fresh-identity', 6), ('possession', b'DEMO:test-fresh-possession', 6),
                ]

            approved = await client.post(review_path, json={**verdict, 'application_revision': 6, 'revision': 2},
                                         headers=review_headers)
            assert approved.status_code == 200, approved.text
            assert approved.json()['state'] == 'approved'
            assert approved.json()['application_id'] == str(application)
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('verdict', ['approved', 'rejected'])
async def test_listing_verdict_written_after_submission_in_older_transaction(database_url, verdict):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    decision = module.load('live_retention.py:decision')
    pool = await create_pool(database_url)
    subject, listing, photo, replacement = (uuid4() for _ in range(4))
    try:
        async with unit_of_work(pool) as reviewer:
            started_at = await reviewer.fetchval('SELECT transaction_timestamp()')
            async with unit_of_work(pool) as seller:
                submitted_at = await seller.fetchval('SELECT clock_timestamp()')
                binding = json.dumps({'actor_id': str(subject), 'expected_revision': 1})
                proof = dict(state='pending', revision=3, evidence_ref=str(photo),
                             submitted_at=submitted_at.isoformat())
                await seller.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                    VALUES($1,$2::jsonb,$3::jsonb,'test-photo')""", listing, binding, json.dumps(proof))
            assert started_at < submitted_at
            proof.update(state=verdict, revision=4)
            await reviewer.execute('UPDATE l02_listing_reviews SET proof=$2::jsonb WHERE listing_id=$1',
                                   listing, json.dumps(proof))
            audit = await reviewer.fetchrow("""INSERT INTO l02_listing_review_audit(listing_id,action,revision)
                VALUES($1,'decide',4) RETURNING photo_id,created_at""", listing)
            assert audit['photo_id'] == photo
            assert audit['created_at'] >= submitted_at
            attached = await decision(reviewer, subject, 'l02_listing_reviews', photo)
            assert attached['decision'] == 'retain' and attached['revision'] == 4

            await reviewer.execute("""UPDATE l02_listing_reviews
                SET binding=jsonb_set(binding,'{expected_revision}','2'),proof=NULL WHERE listing_id=$1""", listing)
            assert await reviewer.fetchval("""SELECT reviewed_at FROM identity_detached_listing_photos
                WHERE photo_id=$1""", photo) == audit['created_at']
            next_proof = dict(proof, evidence_ref=str(replacement))
            await reviewer.execute("""UPDATE l02_listing_reviews SET proof=$2::jsonb,photo='test-replacement'
                WHERE listing_id=$1""", listing, json.dumps(next_proof))
            assert await decision(reviewer, subject, 'l02_listing_reviews', replacement) is None
            detached = await decision(reviewer, subject, 'identity_detached_listing_photos', photo)
            assert detached['decision'] == 'retain' and detached['revision'] == 4
    finally:
        await pool.close()
