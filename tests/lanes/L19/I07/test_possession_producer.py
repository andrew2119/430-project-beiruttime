"""A mounted possession submission produces the authorized restore bytes."""
import asyncio
import base64
import io
import random
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from uuid import UUID, uuid4

import asyncpg
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient, MockTransport, Response
from PIL import Image

from bt_bulkheads import DependencyClient
from bt_runtime.app.db import unit_of_work
from bt_runtime.app.settings import Settings
from service_app import main


@pytest.mark.asyncio
@pytest.mark.parametrize(('verdict', 'active_case', 'state'), [
    ('correction', False, 'correction'),
    ('rejected', False, 'rejected'),
    ('approved', False, 'stale'),
    ('approved', True, 'pending'),
    ('suspended', False, 'pending'),
])
async def test_revoked_reviewer_replacement_authority(verdict, active_case, state):
    from unittest.mock import AsyncMock

    from bt_contracts_core.errors import PublicError

    app = main.create_app(Settings(database_url='postgresql://unused/unused', service_name='identity'))
    module = next(item for item in app.state.modules if item.id == 'L01.private-seller')
    authority = module.load('possession_routes.py:proof_authority')
    issue = module.load('possession.py:issue')
    current = module.load('possession.py:current')
    subject, listing, watch, challenge, reviewer = map(str, (uuid4() for _ in range(5)))
    now = datetime.now(timezone.utc)
    facts = dict(subject_id=subject, organization_id=None, seller_status='approved',
                 watch_id=watch, watch_revision=1, listing_revision=1)
    proof = {**facts, 'challenge_id': challenge, 'revision': 2, 'state': 'pending'}
    review = dict(challenge_id=challenge, proof_revision=2, watch_revision=1, listing_revision=1,
                  verdict=verdict, reviewer_id=reviewer, assignment_revision=1, review_revision=2,
                  reason='Test finalized possession decision')
    tx = AsyncMock()
    tx.fetchval.side_effect = [None, active_case]
    scoped = await authority(tx, {'seller_review': review}, facts, UUID(listing))
    visible = current(proof, scoped, now)
    assert 'review' not in visible
    assert visible['state'] == state
    if state != 'pending':
        replacement = issue(subject, listing, scoped, proof, 2, 'test-replacement', now)
        assert replacement['state'] == 'issued'
        assert replacement['challenge_id'] != challenge
        assert replacement['revision'] == 3
    else:
        with pytest.raises(PublicError) as denied:
            issue(subject, listing, scoped, proof, 2, 'test-replacement', now)
        assert denied.value.code == 'proof_pending'


@pytest.mark.asyncio
@pytest.mark.parametrize('decision', ['correction', 'rejected', 'approved'])
@pytest.mark.parametrize('signed_delivery', [False, True])
async def test_submitted_photo_survives_as_current_producer_bytes(
    database_url, monkeypatch, decision, signed_delivery,
):
    seller, operator, reviewer, reader, listing, watch = (uuid4() for _ in range(6))
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
    settings = Settings(database_url=database_url, service_name='identity', database_pool_size=2,
                        auth_public_key=public.decode())
    now = datetime.now(timezone.utc)
    expiry = now + timedelta(minutes=5)
    sessions = {actor: uuid4() for actor in (seller, operator, reviewer, reader)}

    def headers(actor, operation='test-possession'):
        token = jwt.encode(dict(sub=str(actor), sid=str(sessions[actor]), type='access',
                                iat=now, exp=expiry, iss=settings.auth_issuer, aud=settings.auth_audience),
                           key, algorithm='RS256')
        return {'Authorization': 'Bearer ' + token, 'Idempotency-Key': operation}

    listing_revision = 3
    listing_status = 'draft'
    watch_status = 404

    suspend_on_confirmation = False
    confirming_listing = False
    listing_read_status = 200
    review = None

    async def decide(state, operation):
        response = await client.post(f"/v1/private-reviews/{review['id']}/verdict",
                                     headers=headers(reviewer, operation), json=dict(
            revision=review['revision'], application_revision=review['application_revision'],
            state=state, reason=f'Test seller decision for {state}',
        ))
        assert response.status_code == 200, response.text
        return response.json()

    async def upstream(request):
        nonlocal suspend_on_confirmation, confirming_listing, review
        if request.url.path.startswith('/internal/v1/possession-reservations/'):
            pytest.fail('Native possession must use the available source reads')
        assert request.method == 'GET'
        if request.url.path == f'/v1/seller/listings/{listing}':
            if listing_read_status != 200:
                return Response(listing_read_status)
            authorization = request.headers['Authorization']
            assert authorization == headers(seller)['Authorization']
            principal = await client.get('/internal/v1/principal', headers={'Authorization': authorization})
            assert principal.status_code == 200, principal.text
            assert principal.json()['actor']['subject_id'] == str(seller)
            if confirming_listing and suspend_on_confirmation:
                suspend_on_confirmation = False
                review = await decide('suspended', 'test-suspend-seller')
            confirming_listing = False
            return Response(200, json=dict(id=str(listing), physical_watch_id=str(watch),
                                           status=listing_status, revision=listing_revision, seller_type='private'))
        assert request.url.path == f'/v1/watches/{watch}/availability'
        assert 'Authorization' not in request.headers
        confirming_listing = watch_status in {200, 404}
        return Response(watch_status, json=dict(watch_id=str(watch), listing_id=str(listing), revision=7))

    def dependency(domain, origin, **kwargs):
        return DependencyClient(domain, origin, transport=MockTransport(upstream), **kwargs)

    monkeypatch.setattr(main, 'DependencyClient', dependency)
    monkeypatch.delenv('BT_SERVICE_AUTH_PRIVATE_KEY', raising=False)
    if signed_delivery:
        monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
        ).decode())
    for domain in main.DATA_REQUEST_REMOTE_DOMAINS:
        monkeypatch.setenv('BT_' + domain.upper().replace('-', '_') + '_API_URL', '')
    app = main.create_app(settings)
    image = Image.frombytes('RGB', (560, 560), random.Random(7).randbytes(560 * 560 * 3))
    payload = io.BytesIO()
    image.save(payload, format='PNG')
    photo = payload.getvalue()
    encoded = base64.b64encode(photo).decode()
    assert len(photo) < 1024 * 1024 < len(encoded)

    async with app.router.lifespan_context(app):
        async with unit_of_work(app.state.pool) as tx:
            for actor, session in sessions.items():
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", actor, f'test-{actor}@example.invalid')
                await tx.execute('INSERT INTO identity_sessions(id,subject_id,expires_at) VALUES($1,$2,$3)',
                                 session, actor, expiry)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES(gen_random_uuid(),$1,'test-oversight',
                       ARRAY['identity.data-requests.oversight','identity.private-seller.assign']),
                      (gen_random_uuid(),$2,'test-restore',ARRAY['identity.data-requests.restore']),
                      (gen_random_uuid(),$3,'test-reviewer',ARRAY['identity.private-seller.review'])""",
                operator, reader, reviewer)
        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            application = await client.post('/v1/private-seller/applications',
                                            headers=headers(seller, 'test-submit-application'), json=dict(
                identity_name='Test seller', contact='test-contact', payout_reference='DEMO-test-payout',
                identity_evidence='DEMO:test-identity', possession_evidence='DEMO:test-possession',
            ))
            assert application.status_code == 200, application.text
            assignment = await client.post('/v1/private-reviews', headers=headers(operator, 'test-assign-review'),
                                           json=dict(application_id=application.json()['application']['id'],
                                                     reviewer_id=str(reviewer), reason='Assign independent review'))
            assert assignment.status_code == 200, assignment.text
            review = assignment.json()
            review = await decide('approved', 'test-initial-approval')

            path = f'/v1/private-seller/listings/{listing}/possession'
            assert (await client.get(path, headers=headers(seller))).json() == {'proof': None}
            listing_read_status = 404
            denied = await client.post(path + '/challenges', headers=headers(seller), json={'expected_revision': 0})
            assert denied.status_code == 403, denied.text
            listing_read_status = 200
            assert (await client.get(path, headers=headers(seller))).json() == {'proof': None}
            issued = await client.post(path + '/challenges', headers=headers(seller), json={'expected_revision': 0})
            assert issued.status_code == 200, issued.text
            proof = issued.json()['proof']
            assert (proof['watch_id'], proof['watch_revision'], proof['listing_revision']) == (str(watch), 1, 3)

            submission_headers = headers(seller, 'test-submit-photo')
            submission = dict(expected_revision=proof['revision'], challenge_id=proof['challenge_id'], code=proof['code'],
                              photo_base64=encoded, synthetic_photo=True, safe_photo=True)
            watch_status = 503
            unavailable = await client.post(path + '/submissions', headers=submission_headers, json=submission)
            assert unavailable.status_code == 503, unavailable.text
            watch_status = 404
            async with unit_of_work(app.state.pool) as tx:
                assert not await tx.fetchval('SELECT 1 FROM identity_l19_possession_photos')
                operations = await tx.fetch('SELECT operation_id FROM identity_l19_possession_receipts')
                assert [row['operation_id'] for row in operations] == ['test-possession']
            listing_revision += 1
            stale = await client.post(path + '/submissions', headers=submission_headers, json=submission)
            assert stale.status_code == 409
            listing_revision -= 1
            # Suspend after the final ownership check and before Identity writes the photo.
            suspend_on_confirmation = True
            denied = await client.post(path + '/submissions', headers=submission_headers, json=submission)
            assert denied.status_code == 401
            assert review['state'] == 'suspended'
            # A new session isolates the seller approval check from session revocation.
            sessions[seller] = uuid4()
            async with unit_of_work(app.state.pool) as tx:
                assert not await tx.fetchval('SELECT 1 FROM identity_l19_possession_photos WHERE subject_id=$1', seller)
                await tx.execute('INSERT INTO identity_sessions(id,subject_id,expires_at) VALUES($1,$2,$3)',
                                 sessions[seller], seller, expiry)
            submission_headers = headers(seller, 'test-submit-photo')
            denied = await client.post(path + '/submissions', headers=submission_headers, json=submission)
            assert denied.status_code == 403
            review = await decide('approved', 'test-restore-approval')
            accepted = await client.post(path + '/submissions', headers=submission_headers, json=submission)
            assert accepted.status_code == 200, accepted.text
            assert accepted.json()['proof']['state'] == 'pending'
            retry = await client.post(path + '/submissions', headers=submission_headers, json=submission)
            assert retry.json() == accepted.json()
            listing_revision += 1
            assert (await client.post(path + '/submissions', headers=submission_headers,
                                      json=submission)).status_code == 409
            listing_revision -= 1
            reviews = '/v1/data-requests/possession-reviews'
            generation = await client.get(f'{reviews}/listings/{listing}', headers=headers(operator))
            assert generation.status_code == 200, generation.text
            review_path = f"{reviews}/{generation.json()['photo_id']}"
            assignment = await client.post(review_path, headers=headers(operator), json=dict(
                operation_id=str(uuid4()), expected_revision=0, action='assign',
                reviewer_id=str(reviewer), reason='Assign possession review',
            ))
            assert assignment.status_code == 200, assignment.text
            verdict = dict(operation_id=str(uuid4()), expected_revision=1, action='finalize',
                           verdict=decision, reason='Retake the possession photo', active_case=decision == 'correction')
            finalized = await client.post(review_path, headers=headers(reviewer), json=verdict)
            assert finalized.status_code == 200, finalized.text
            corrected = (await client.get(path, headers=headers(seller))).json()['proof']
            assert corrected['state'] == decision
            assert corrected['review']['challenge_id'] == proof['challenge_id']
            assert corrected['review']['reason'] == verdict['reason']
            if decision == 'approved':
                blocked = await client.post(path + '/challenges', headers=headers(seller, 'test-replacement'),
                                            json={'expected_revision': corrected['revision']})
                assert blocked.status_code == 409
            assert (await client.post(path + '/submissions', headers=submission_headers, json=submission)).json() == accepted.json()
            assert (await client.post(review_path, headers=headers(reviewer), json=verdict)).json() == finalized.json()
            async with unit_of_work(app.state.pool) as tx:
                await tx.execute('UPDATE identity_access_grants SET revoked_at=now() WHERE subject_id=$1', reviewer)
            after_revocation = (await client.get(path, headers=headers(seller))).json()['proof']
            assert after_revocation['state'] == ('stale' if decision == 'approved' else decision)
            if decision == 'approved':
                assert after_revocation['next_actor'] == 'seller'
                assert after_revocation['pending_reason'] == 'fresh_proof_required'
            assert after_revocation['revision'] == corrected['revision']
            assert 'review' not in after_revocation
            replacement = await client.post(path + '/challenges', headers=headers(seller, 'test-replacement'),
                                            json={'expected_revision': after_revocation['revision']})
            assert replacement.status_code == 200, replacement.text
            assert replacement.json()['proof']['challenge_id'] != proof['challenge_id']
            assert (replacement.json()['proof']['watch_revision'],
                    replacement.json()['proof']['listing_revision']) == (1, 3)
            assert (await client.post(path + '/challenges', headers=headers(seller, 'test-replacement'),
                                      json={'expected_revision': after_revocation['revision']})).json() == replacement.json()
            issued_again = (await client.get(path, headers=headers(seller))).json()['proof']
            assert issued_again['state'] == 'issued' and 'review' not in issued_again
            listing_status = 'published'
            assert (await client.get(path, headers=headers(seller))).status_code == 503
            watch_status = 200
            assert (await client.get(path, headers=headers(seller))).json()['proof']['state'] == 'stale'

            operation = 'operations'
            created = await client.post('/v1/data-requests', headers=headers(seller), json=dict(
                schema_version='data-requests.v1', operation_id=operation, expected_revision=0, kind='export'))
            assert created.status_code == 200, created.text
            prefix = f'/v1/data-requests/{operation}'
            for lookup_id in ('export', 'producer-facts'):
                submitted = await client.post('/v1/data-requests', headers=headers(seller), json=dict(
                    schema_version='data-requests.v1', operation_id=lookup_id, expected_revision=0, kind='export'))
                assert submitted.status_code == 200, submitted.text
                lookup = await client.get(f'{prefix}/{lookup_id}', headers=headers(seller))
                assert lookup.status_code == 200, lookup.text
                assert lookup.json()['operation_id'] == lookup_id
            assigned = await client.post(prefix + '/restore-assignments', headers=headers(operator), json=dict(
                command_id=str(uuid4()), reader_id=str(reader), expected_revision=0, reason='Authorize private recovery'))
            assert assigned.status_code == 200, assigned.text
            facts = await client.get(f'{prefix}/{operation}/producer-facts',
                                     params={'include_bytes': 'true'}, headers=headers(reader))
            assert facts.status_code == 200, facts.text
            assert facts.json()['operation_id'] == operation
            item, = (item for item in facts.json()['objects'] if item['source'] == 'identity_l19_possession_photos')
            assert (item['listing_id'], item['challenge_id']) == (str(listing), proof['challenge_id'])
            assert item['size'] == len(photo)
            assert item['sha256'] == sha256(photo).hexdigest()
            assert base64.b64decode(item['content_base64'], validate=True) == photo

            if verdict['active_case']:
                evidence_path = review_path + '/evidence'
                async with unit_of_work(app.state.pool) as tx:
                    await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                        VALUES(gen_random_uuid(),$1,'test-reviewer',ARRAY['identity.private-seller.review'])""", reader)
                assert (await client.get(evidence_path, headers=headers(reader))).status_code == 403
                reassigned = await client.post(review_path, headers=headers(operator), json=dict(
                    operation_id=str(uuid4()), expected_revision=2, action='assign',
                    reviewer_id=str(reader), reason='Assign replacement reviewer',
                ))
                assert reassigned.status_code == 200, reassigned.text
                assert (await client.get(evidence_path, headers=headers(reviewer))).status_code == 403
                evidence = await client.get(evidence_path, headers=headers(reader))
                assert evidence.status_code == 200
                assert evidence.content == photo
                assert evidence.headers['Cache-Control'] == 'no-store'
                finalized_again = await client.post(review_path, headers=headers(reader), json=dict(
                    verdict, operation_id=str(uuid4()), expected_revision=reassigned.json()['revision'],
                ))
                assert finalized_again.status_code == 200, finalized_again.text
                assert (await client.get(evidence_path, headers=headers(reader))).status_code == 403

            await check_restore_session_expiry(app, client, f'{prefix}/{operation}', headers(reader), sessions[reader],
                                               reader, database_url, monkeypatch)


async def check_restore_session_expiry(app, client, prefix, headers, session, reader, database_url, monkeypatch):
    module = next(item for item in app.state.modules if item.id == 'L19.data-requests')
    restore = module.load('routes.py:restore_facts')
    current = module.load('facts.py:current')
    routes = __import__(restore.__module__, fromlist=['lock_accounts'])
    facts = __import__(current.__module__, fromlist=['current'])
    lock_accounts = routes.lock_accounts
    waiting_for_lock = asyncio.Event()
    pages_read = 0
    deadline = None

    async def observe_lock(tx, *subjects):
        waiting_for_lock.set()
        await lock_accounts(tx, *subjects)

    async def read():
        return await client.get(prefix + '/producer-facts', params={'include_bytes': 'true'}, headers=headers)

    async def observe_read(tx, *args, **kwargs):
        nonlocal pages_read
        pages_read += 1
        page = await current(tx, *args, **kwargs)
        assert any('content_base64' in item for item in page['objects'])
        if deadline is not None:
            await tx.execute('SELECT pg_sleep_until($1)', deadline)
        return page

    monkeypatch.setattr(facts, 'current', observe_read)

    connection = await asyncpg.connect(database_url)
    try:
        audit_sql = """SELECT count(*) FROM identity_security_audit
            WHERE actor_id=$1 AND action='data-request.restore.read'"""
        accepted_reads = await connection.fetchval(audit_sql, reader)
        with monkeypatch.context() as patch:
            patch.setattr(routes, 'lock_accounts', observe_lock)
            async with asyncio.TaskGroup() as tasks:
                async with connection.transaction():
                    await connection.fetchval('SELECT id FROM identity_accounts WHERE id=$1 FOR UPDATE', reader)
                    pending = tasks.create_task(read())
                    await asyncio.wait_for(waiting_for_lock.wait(), timeout=5)
                    deadline = await connection.fetchval("""UPDATE identity_sessions
                        SET expires_at=clock_timestamp()+interval '100 milliseconds'
                        WHERE id=$1 RETURNING expires_at""", session)
                    await connection.execute('SELECT pg_sleep_until($1)', deadline)
            denied = pending.result()
            assert denied.status_code == 401
            assert 'content_base64' not in denied.json()
            assert pages_read == 0

        deadline = await connection.fetchval("""UPDATE identity_sessions
            SET expires_at=clock_timestamp()+interval '2 seconds' WHERE id=$1 RETURNING expires_at""", session)
        denied = await read()
        assert pages_read == 1
        assert denied.status_code == 401
        assert 'content_base64' not in denied.json()
        assert await connection.fetchval(audit_sql, reader) == accepted_reads
    finally:
        await connection.close()


@pytest.mark.asyncio
@pytest.mark.parametrize(('changed', 'response_status', 'expected'), [
    (False, 403, 403),
    (False, 503, 503),
    (True, 200, 503),
    (False, 200, None),
])
async def test_possession_authority_requires_stable_source_binding(
    changed, response_status, expected,
):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from bt_contracts_core.errors import PublicError
    from service_app.possession_authority import ListingPossessionAuthority

    seller, listing, watch = (uuid4() for _ in range(3))
    record = dict(id=str(listing), physical_watch_id=str(watch), seller_type='private',
                  revision=2, status='published')
    catalog = AsyncMock()
    catalog.request.side_effect = [Response(response_status, json=record),
                                   Response(200, json={**record, 'revision': 2 + int(changed)})]
    orders = AsyncMock()
    orders.request.return_value = Response(200, json=dict(
        watch_id=str(watch), listing_id=str(listing), revision=5))
    request = SimpleNamespace(query_params={}, headers={'Authorization': 'Bearer test-access-token'},
                              state=SimpleNamespace(request_id='test-possession-authority'))
    provider = ListingPossessionAuthority(catalog, orders)

    if expected:
        with pytest.raises(PublicError) as denied:
            await provider.current_for_request(request, seller, listing)
        assert denied.value.status == expected
    else:
        facts = await provider.current_for_request(request, seller, listing)
        assert (facts['subject_id'], facts['watch_id']) == (str(seller), str(watch))
        assert (facts['listing_revision'], facts['watch_revision']) == (2, 5)


@pytest.mark.asyncio
@pytest.mark.parametrize('revoked', [None, 'session', 'approval'])
@pytest.mark.parametrize('mode', ['read', 'write', 'scoped_write'])
async def test_possession_scope_releases_connection_and_rechecks_authority(monkeypatch, revoked, mode):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from fastapi import HTTPException

    from bt_contracts_core.errors import PublicError

    write = mode != 'read'
    scoped = mode == 'scoped_write'
    app = main.create_app(Settings(database_url='postgresql://unused/unused', service_name='identity'))
    module = next(item for item in app.state.modules if item.id == 'L01.private-seller')
    scope = module.load('possession_routes.py:possession_scope')
    routes = __import__(scope.__module__, fromlist=['possession_scope'])
    subject, listing = uuid4(), uuid4()
    connection_held = False
    source_lock = asyncio.Lock()
    revision = 1
    upstream_finished = False
    locks = []
    tx = AsyncMock()

    @asynccontextmanager
    async def transaction(pool):
        nonlocal connection_held
        assert not connection_held
        connection_held = True
        try:
            yield tx
        finally:
            if scoped and upstream_finished:
                assert source_lock.locked()
            connection_held = False

    async def live_actor(tx, request, *, lock=False):
        locks.append(lock)
        assert connection_held
        if upstream_finished and revoked == 'session':
            raise HTTPException(401)
        return {'id': subject}, None

    async def check_approval(sql, actor):
        assert connection_held and actor == subject
        return not (upstream_finished and revoked == 'approval')

    async def upstream(request, actor, listing_id):
        nonlocal upstream_finished
        # The principal callback needs the same connection as the outer request.
        async with transaction(app.state.pool):
            assert (actor, listing_id) == (subject, listing)
        upstream_finished = True
        return dict(subject_id=str(subject), organization_id=None, seller_status='approved',
                    watch_id=str(uuid4()), watch_revision=1, listing_revision=1)

    @asynccontextmanager
    async def durable_command(request, actor, listing_id):
        async with source_lock:
            facts = await upstream(request, actor, listing_id)
            try:
                async with transaction(app.state.pool) as active_tx:
                    yield active_tx, facts
            finally:
                assert not connection_held

    async def mutate(started):
        nonlocal revision
        started.set()
        async with source_lock:
            revision += 1

    tx.fetchval.side_effect = check_approval
    app.state.pool = object()
    app.state.listing_possession_authority = SimpleNamespace(current_for_request=upstream)
    if scoped:
        app.state.possession_command_reservation = durable_command

    request = SimpleNamespace(app=app, query_params={})
    monkeypatch.setattr(routes, 'unit_of_work', transaction)
    monkeypatch.setattr(routes, 'live_actor', live_actor)

    if revoked:
        error = HTTPException if revoked == 'session' else PublicError
        with pytest.raises(error):
            async with scope(request, listing, write=write):
                pytest.fail('Revoked authority reached private proof storage')
    else:
        async with asyncio.TaskGroup() as tasks:
            async with scope(request, listing, write=write) as (active_tx, actor, _):
                assert connection_held and active_tx is tx and actor['id'] == subject
                if scoped:
                    started = asyncio.Event()
                    tasks.create_task(mutate(started))
                    await started.wait()
                    assert revision == 1
        assert revision == (2 if scoped else 1)
    assert upstream_finished and not connection_held and not source_lock.locked()
    assert locks == [False, True]


@pytest.mark.asyncio
@pytest.mark.parametrize('outcome', ['commit', 'rollback', 'invalid_watch', 'release_outage'])
async def test_native_reservations_survive_the_command_and_release_in_reverse_order(database_url, outcome):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from bt_contracts_core.errors import PublicError
    from service_app.possession_authority import ListingPossessionAuthority

    seller, listing, watch = (uuid4() for _ in range(3))
    calls = []
    outage = outcome == 'release_outage'

    async def source(domain, method, path, *, headers, json=None):
        reservation = path.rsplit('/', 1)[-1]
        calls.append((domain, method, reservation))
        assert headers['Authorization'] == 'Bearer test-' + domain
        if method == 'DELETE':
            return Response(503 if outage and domain == 'catalog' else 204)
        assert json == {'subject_id': str(seller), 'listing_id': str(listing),
                        **({'watch_id': str(watch)} if domain == 'orders' else {})}
        binding = dict(reservation_id=reservation, subject_id=str(seller))
        if domain == 'catalog':
            return Response(200, json=dict(binding, id=str(listing), physical_watch_id=str(watch),
                                           revision=2, status='draft', seller_type='private', organization_id=None))
        return Response(200, json=dict(
            binding, watch_id=str(uuid4() if outcome == 'invalid_watch' else watch),
            listing_id=str(listing), registered=False,
        ))

    def client(domain):
        async def send(*args, **kwargs):
            return await source(domain, *args, **kwargs)

        return SimpleNamespace(request=AsyncMock(side_effect=send))

    from bt_runtime.app.db import create_pool

    pool = await create_pool(database_url, size=2)
    request = SimpleNamespace(state=SimpleNamespace(request_id='test-reservation'))

    def provider():
        return ListingPossessionAuthority(client('catalog'), client('orders'), command_pool=pool,
                                         service_headers=lambda domain: {'Authorization': 'Bearer test-' + domain})

    async def command():
        async with provider().durable_command(request, seller, listing) as (_, facts):
            assert (facts['listing_revision'], facts['watch_revision']) == (2, 1)
            reservation = UUID(calls[0][2])
            async with unit_of_work(pool) as tx:
                assert await tx.fetchval('SELECT id FROM identity_possession_reservation_releases') == reservation
            await provider().recover(reservation)
            assert [method for _, method, _ in calls] == ['PUT', 'PUT']
            if outcome == 'rollback':
                raise RuntimeError('test-rollback')

    try:
        if outcome == 'invalid_watch':
            with pytest.raises(PublicError) as denied:
                await command()
            assert denied.value.status == 503
        elif outcome == 'rollback':
            with pytest.raises(RuntimeError, match='test-rollback'):
                await command()
        else:
            await command()
        assert [(domain, method) for domain, method, _ in calls] == [
            ('catalog', 'PUT'), ('orders', 'PUT'), ('orders', 'DELETE'), ('catalog', 'DELETE'),
        ]
        if outage:
            async with unit_of_work(pool) as tx:
                assert await tx.fetchval("""UPDATE identity_possession_reservation_releases
                    SET retry_at=clock_timestamp() RETURNING id""") == UUID(calls[0][2])
            outage = False
            await provider().recover()
            assert [(domain, method) for domain, method, _ in calls[4:]] == [('catalog', 'DELETE')]
        assert len({reservation for _, _, reservation in calls}) == 1
        async with unit_of_work(pool) as tx:
            assert await tx.fetchval('SELECT count(*) FROM identity_possession_reservation_releases') == 0
    finally:
        await pool.close()
