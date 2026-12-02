"""An operator review issues the quote-bound grant that Catalog's brand Approve and Reject consume.

Regression for F46/F47: Catalog's brand decision reads GET /internal/v1/grants/requests/{id}?purpose=brand_approval
and spends the grant through POST /internal/v1/grants/prepare and /consume, but Eligibility served none of them,
so Approve and Reject always answered "approval unavailable".

The expected shapes come from Catalog's caller (services/catalog/modules/brand-decisions/authority.py), not from
this module: the fields bind() checks, the receipt fields consume() compares, and the rule that the reviewer is
neither the buyer, the assessor nor the approver.
"""
import time
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from service_app.main import create_app

MIGRATION = Path(__file__).resolve().parents[1] / 'migrations' / 'L01_0001_grants.sql'
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                        serialization.NoEncryption()).decode()
PUBLIC = KEY.public_key().public_bytes(serialization.Encoding.PEM,
                                       serialization.PublicFormat.SubjectPublicKeyInfo).decode()
ISSUER = 'beirut-time-identity'


class World:
    """Identity, Catalog and Pricing as Eligibility sees them for one accepted brand quote."""

    def __init__(self):
        self.operator, self.buyer, self.assessor, self.approver = uuid4(), uuid4(), uuid4(), uuid4()
        self.request, self.draft, self.brand, self.watch = uuid4(), uuid4(), uuid4(), uuid4()
        self.quote, self.assessment = uuid4(), uuid4()
        self.request_revision = 1
        self.total = 125_000
        self.next_cursor = None
        self.people = {}

    def user(self, subject, roles, permissions):
        sid = 'session-' + str(subject)
        self.people[str(subject)] = {'actor': {'subject_id': str(subject), 'session_id': sid},
                                     'roles': roles, 'permissions': permissions}
        now = int(time.time())
        token = jwt.encode({'sub': str(subject), 'sid': sid, 'type': 'access', 'iss': ISSUER, 'aud': 'beirut-time',
                            'iat': now, 'exp': now + 300}, PEM, algorithm='RS256')
        return {'Authorization': 'Bearer ' + token}

    def respond(self, request):
        path = request.url.path
        token = request.headers.get('Authorization', '').removeprefix('Bearer ')
        if path == '/internal/v1/principal':
            return httpx.Response(200, json=self.people[jwt.decode(token, options={'verify_signature': False})['sub']])
        claims = jwt.decode(token, KEY.public_key(), algorithms=['RS256'], issuer=ISSUER,
                            audience=request.url.host)
        assert claims['type'] == 'service' and claims['sub'] == 'eligibility'
        if path == '/internal/v1/brand-quotes/accepted':
            return httpx.Response(200, json={'items': [{
                'quote_id': str(self.quote), 'quote_revision': 1, 'request_id': str(self.request),
                'request_revision': self.request_revision, 'buyer_id': str(self.buyer),
                'organization_id': str(self.brand), 'total_minor': self.total, 'currency': 'USD',
                'accepted_at': '2026-11-30T10:00:00+00:00'}], 'next_cursor': self.next_cursor})
        if path == f'/internal/v3/quotes/{self.quote}/validation':
            assert request.url.params['buyer_id'] == str(self.buyer)
            return httpx.Response(200, json={
                'quote_id': str(self.quote), 'quote_revision': 1, 'kind': 'brand', 'status': 'valid',
                'source_id': str(self.request), 'source_revision': self.request_revision,
                'organization_id': str(self.brand), 'buyer_id': str(self.buyer), 'assessment_id': str(self.assessment),
                'assessment_revision': 1, 'total_minor': self.total, 'currency': 'USD', 'economics': 'committed',
                'expires_at': None, 'accepted_at': '2026-11-30T10:00:00+00:00', 'execution_authority': 'not_granted'})
        if path == f'/internal/v2/customization-requests/{self.request}':
            return httpx.Response(200, json={
                'id': str(self.request), 'draft_id': str(self.draft), 'revision': self.request_revision,
                'buyer_id': str(self.buyer), 'brand_id': str(self.brand), 'status': 'submitted'})
        if path == f'/internal/v2/customization-requests/{self.request}/bindings':
            return httpx.Response(200, json={
                'request_id': str(self.request), 'request_revision': self.request_revision, 'binding_revision': 2,
                'watch_id': str(self.watch), 'assessor_id': str(self.assessor), 'approver_id': str(self.approver),
                'quality_reviewer_id': None, 'recovery_operator_id': None})
        return httpx.Response(404)


@pytest_asyncio.fixture
async def eligibility(database_access, monkeypatch):
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', PEM)
    monkeypatch.setenv('BT_ELIGIBILITY_GRANTS', '1')
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='eligibility',
                              auth_public_key=PUBLIC, service_auth_public_key=PUBLIC, auth_issuer=ISSUER))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    world = World()
    for name in ('identity', 'catalog', 'pricing'):
        setattr(app.state, name, DependencyClient(name, f'http://{name}', transport=httpx.MockTransport(lambda request: world.respond(request))))
    owner = await asyncpg.connect(database_access.owner_url)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://eligibility')
    try:
        yield client, world, owner
    finally:
        await client.aclose()
        for name in ('identity', 'catalog', 'pricing'):
            await getattr(app.state, name).aclose()
        await owner.close()
        await pool.close()


def peer(sender, audience='eligibility'):
    now = int(time.time())
    token = jwt.encode({'sub': sender, 'type': 'service', 'iss': ISSUER, 'aud': audience, 'iat': now, 'exp': now + 60},
                       PEM, algorithm='RS256')
    return {'Authorization': 'Bearer ' + token}


async def consent(owner, world, status='active'):
    # The buyer's brand-request consent is recorded on the draft, before the request is submitted.
    await owner.execute(
        "INSERT INTO eligibility_consents(id,buyer_id,brand_id,request_id,request_revision,revision,purpose,"
        "policy_version,status) VALUES($1,$2,$3,$4,1,1,'brand-request-identity','demo-identity-v1',$5)",
        uuid4(), world.buyer, world.brand, world.draft, status)


def operator(world, subject=None):
    return world.user(subject or world.operator, ['operator'], ['identity.membership.manage'])


async def issue(client, world, subject=None):
    return await client.post('/v1/brand-grants', headers=operator(world, subject),
                             json={'quote_id': str(world.quote)})


async def current(client, world, sender='catalog'):
    return await client.get(f'/internal/v1/grants/requests/{world.request}', headers=peer(sender),
                            params={'purpose': 'brand_approval'})


def bindings(world, grant, **changes):
    """The exact command Catalog's bind() builds from the request, assessment, quote and grant."""
    return {'request_id': str(world.request), 'request_revision': world.request_revision,
            'brand_id': str(world.brand), 'subject_id': str(world.buyer), 'watch_id': str(world.watch),
            'approver_id': str(world.approver), 'assessment_id': str(world.assessment), 'assessment_revision': 1,
            'quote_id': str(world.quote), 'quote_revision': 1, 'grant_id': grant['id'],
            'grant_revision': grant['revision'], 'amount_minor': world.total, 'currency': 'USD',
            'purpose': 'brand_approval', 'consent_revision': grant['consent_revision'], 'assignment_revision': 1,
            **changes}


async def spend(client, phase, operation, command):
    return await client.post(f'/internal/v1/grants/{phase}', headers={**peer('catalog'), 'Idempotency-Key': operation},
                             json={'operation_id': operation, **command})


@pytest.mark.asyncio
async def test_operator_review_issues_the_grant_catalog_reads_as_current(eligibility):
    client, world, owner = eligibility
    await consent(owner, world)
    listed = await client.get('/v1/brand-grants', headers=operator(world))
    assert listed.status_code == 200, listed.text
    # The page gets only what the operator reviews: no buyer, organization, revisions or grant identifiers.
    assert listed.json() == {'items': [{'request_id': str(world.request), 'quote_id': str(world.quote),
                                        'total_minor': world.total, 'currency': 'USD',
                                        'accepted_at': '2026-11-30T10:00:00+00:00', 'grant': None}],
                             'next_cursor': None}
    answer = await issue(client, world)
    assert answer.status_code == 201, answer.text
    answer = await current(client, world)
    assert answer.status_code == 200, answer.text
    grant = answer.json()
    assert {key: grant[key] for key in (
        'request_id', 'request_revision', 'brand_id', 'subject_id', 'purpose', 'watch_id', 'quote_id',
        'quote_revision', 'amount_minor', 'currency', 'status', 'current', 'reviewer_id', 'consent_status',
        'consent_revision', 'revoked_at')} == {
        'request_id': str(world.request), 'request_revision': 1, 'brand_id': str(world.brand),
        'subject_id': str(world.buyer), 'purpose': 'brand_approval', 'watch_id': str(world.watch),
        'quote_id': str(world.quote), 'quote_revision': 1, 'amount_minor': world.total, 'currency': 'USD',
        'status': 'valid', 'current': True, 'reviewer_id': str(world.operator), 'consent_status': 'active',
        'consent_revision': 1, 'revoked_at': None}
    assert grant['revision'] >= 1
    assert datetime.fromisoformat(grant['expires_at']) > datetime.now(timezone.utc)
    again = await client.get('/v1/brand-grants', headers=operator(world))
    assert again.json()['items'][0]['grant'] == {'status': 'valid', 'expires_at': grant['expires_at']}
    # Issuing twice keeps the one open grant for the quote.
    assert (await issue(client, world)).json()['id'] == grant['id']
    # A changed approver is a different scope: the old grant is replaced, never reused.
    world.approver = uuid4()
    replaced = await issue(client, world)
    assert replaced.status_code == 201, replaced.text
    assert replaced.json()['id'] != grant['id']


@pytest.mark.asyncio
async def test_catalog_prepares_then_consumes_the_grant_once(eligibility):
    client, world, owner = eligibility
    await consent(owner, world)
    await issue(client, world)
    grant = (await current(client, world)).json()
    command = bindings(world, grant)
    prepared = await spend(client, 'prepare', 'operation-0001', command)
    assert prepared.status_code == 200, prepared.text
    assert prepared.json() == {**command, 'operation_id': 'operation-0001', 'status': 'prepared',
                               'current': True}
    consumed = await spend(client, 'consume', 'operation-0001', command)
    assert consumed.status_code == 200, consumed.text
    assert consumed.json() == {**command, 'operation_id': 'operation-0001', 'status': 'succeeded', 'current': True}
    # A resumed decision replays its own receipt; the spent grant authorizes nothing else.
    assert (await spend(client, 'consume', 'operation-0001', command)).json()['status'] == 'succeeded'
    assert (await spend(client, 'prepare', 'operation-0001', command)).json()['status'] == 'succeeded'
    assert (await spend(client, 'prepare', 'operation-0002', command)).json()['status'] == 'denied'
    assert (await current(client, world)).json()['current'] is False
    # The spent decision is closed: the review shows the grant used and repeating it issues nothing new.
    listed = (await client.get('/v1/brand-grants', headers=operator(world))).json()
    assert listed['items'][0]['grant']['status'] == 'consumed'
    repeat = await issue(client, world)
    assert repeat.status_code == 200, repeat.text
    assert repeat.json()['id'] == grant['id'] and repeat.json()['status'] == 'consumed'


@pytest.mark.asyncio
async def test_a_command_that_differs_from_the_grant_is_denied(eligibility):
    client, world, owner = eligibility
    await consent(owner, world)
    await issue(client, world)
    grant = (await current(client, world)).json()
    for change in ({'amount_minor': world.total + 1}, {'quote_revision': 2}, {'request_revision': 2},
                   {'subject_id': str(uuid4())}, {'watch_id': str(uuid4())}, {'consent_revision': 2},
                   {'approver_id': str(world.operator)}, {'approver_id': str(uuid4())}):
        answer = await spend(client, 'prepare', 'operation-' + uuid4().hex, bindings(world, grant, **change))
        assert answer.status_code == 200, answer.text
        assert answer.json()['status'] == 'denied', change
    # Consume without its own prepared receipt never spends the grant.
    assert (await spend(client, 'consume', 'operation-0003', bindings(world, grant))).json()['status'] == 'denied'
    assert (await current(client, world)).json()['current'] is True


@pytest.mark.asyncio
async def test_withdrawn_consent_ends_the_grant(eligibility):
    client, world, owner = eligibility
    await consent(owner, world)
    await issue(client, world)
    grant = (await current(client, world)).json()
    await owner.execute("UPDATE eligibility_consents SET status='withdrawal_pending',revision=2 WHERE request_id=$1",
                        world.draft)
    after = (await current(client, world)).json()
    assert after['current'] is False and after['consent_status'] == 'withdrawal_pending'
    assert (await spend(client, 'prepare', 'operation-0004', bindings(world, grant))).json()['status'] == 'denied'
    # The review page shows the same answer Catalog gets, not a usable grant.
    listed = (await client.get('/v1/brand-grants', headers=operator(world))).json()
    assert listed['items'][0]['grant']['status'] == 'revoked'


@pytest.mark.asyncio
async def test_a_prepared_grant_is_checked_again_after_consent_is_withdrawn(eligibility):
    client, world, owner = eligibility
    await consent(owner, world)
    await issue(client, world)
    grant = (await current(client, world)).json()
    command = bindings(world, grant)
    assert (await spend(client, 'prepare', 'operation-0006', command)).json()['status'] == 'prepared'
    await owner.execute("UPDATE eligibility_consents SET status='withdrawal_pending',revision=2 WHERE request_id=$1",
                        world.draft)
    # A replayed prepare that has not been spent answers from consent as it is now, and so does consume.
    replay = (await spend(client, 'prepare', 'operation-0006', command)).json()
    assert (replay['status'], replay['current']) == ('denied', False)
    assert (await spend(client, 'consume', 'operation-0006', command)).json()['status'] == 'denied'


@pytest.mark.asyncio
async def test_the_review_list_reaches_older_accepted_quotes(eligibility):
    client, world, owner = eligibility
    world.next_cursor = '2026-11-01T10:00:00+00:00|' + str(uuid4())
    first = (await client.get('/v1/brand-grants', headers=operator(world))).json()
    assert first['next_cursor'] == world.next_cursor
    seen = []
    original = world.respond

    def recording(request):
        if request.url.path == '/internal/v1/brand-quotes/accepted':
            seen.append(request.url.params.get('cursor'))
        return original(request)
    world.respond = recording
    # The cursor is handed back to Pricing so the operator can page to older acceptances.
    assert (await client.get('/v1/brand-grants', headers=operator(world),
                             params={'cursor': world.next_cursor})).status_code == 200
    assert seen == [world.next_cursor]


@pytest.mark.asyncio
async def test_the_reviewer_is_independent_and_consent_is_required(eligibility):
    client, world, owner = eligibility
    assert (await issue(client, world)).status_code == 409
    assert (await current(client, world)).status_code == 409
    await consent(owner, world)
    for person in (world.buyer, world.assessor, world.approver):
        refused = await issue(client, world, person)
        assert refused.status_code == 403
        # Only this refusal says the operator is on the request; a missing permission says something else.
        assert refused.json()['error']['code'] == 'reviewer_not_independent'
    plain = world.user(uuid4(), ['buyer'], [])
    assert (await client.get('/v1/brand-grants', headers=plain)).status_code == 403
    lapsed = world.user(uuid4(), ['operator'], [])
    denied = await client.post('/v1/brand-grants', headers=lapsed, json={'quote_id': str(world.quote)})
    assert denied.status_code == 403 and denied.json()['error']['code'] != 'reviewer_not_independent'
    assert (await client.post('/v1/brand-grants', headers=plain, json={'quote_id': str(world.quote)})).status_code == 403
    assert (await client.get('/v1/brand-grants')).status_code == 401


@pytest.mark.asyncio
async def test_the_grant_routes_are_for_catalog_only(eligibility):
    client, world, owner = eligibility
    path = f'/internal/v1/grants/requests/{world.request}'
    assert (await client.get(path, params={'purpose': 'brand_approval'})).status_code == 401
    assert (await client.get(path, params={'purpose': 'brand_approval'},
                             headers=peer('catalog', audience='catalog'))).status_code == 401
    assert (await current(client, world, sender='orders')).status_code == 403
    assert (await client.get(path, params={'purpose': 'other'}, headers=peer('catalog'))).status_code == 422


@pytest.mark.asyncio
async def test_orders_reads_whether_the_spent_grant_still_stands_for_execution(eligibility):
    client, world, owner = eligibility
    path = f'/internal/v1/grants/requests/{world.request}/execution'

    async def execution(sender='orders'):
        return await client.get(path, headers=peer(sender), params={'purpose': 'brand_approval'})

    await consent(owner, world)
    assert (await execution()).status_code == 404
    await issue(client, world)
    grant = (await current(client, world)).json()
    # Unspent: approval has not happened, so nothing is executable yet.
    unspent = (await execution()).json()
    assert unspent['executable'] is False and unspent['consumed_by'] is None
    command = bindings(world, grant)
    assert (await spend(client, 'prepare', 'operation-0010', command)).json()['status'] == 'prepared'
    assert (await spend(client, 'consume', 'operation-0010', command)).json()['status'] == 'succeeded'
    spent = (await execution()).json()
    assert spent['executable'] is True and spent['consumed_by'] == 'operation-0010'
    assert spent['reviewer_id'] == str(world.operator) and spent['consent_status'] == 'active'
    assert spent['id'] == grant['id'] and spent['revision'] == grant['revision']
    # Only Orders reads it here, and Catalog's own read stays Catalog's.
    assert (await execution('catalog')).status_code == 403
    assert (await execution('identity')).status_code == 403
    assert (await current(client, world, sender='orders')).status_code == 403
    assert (await client.get(path, headers=peer('orders'), params={'purpose': 'other'})).status_code == 422
    assert (await client.get(path, params={'purpose': 'brand_approval'})).status_code == 401
    # The buyer's consent ending, or the grant being revoked or expiring, ends execution at once.
    await owner.execute("UPDATE eligibility_consents SET status='withdrawal_pending',revision=2 WHERE request_id=$1",
                        world.draft)
    after = (await execution()).json()
    assert after['executable'] is False and after['consent_status'] == 'withdrawal_pending'
    await owner.execute("UPDATE eligibility_consents SET status='active',revision=1 WHERE request_id=$1", world.draft)
    assert (await execution()).json()['executable'] is True
    await owner.execute('UPDATE eligibility_grants SET expires_at=now()-interval \'1 minute\' WHERE id=$1',
                        UUID(grant['id']))
    assert (await execution()).json()['executable'] is False


@pytest.mark.asyncio
async def test_switched_off_the_grant_routes_are_absent(eligibility, monkeypatch):
    client, world, owner = eligibility
    monkeypatch.setenv('BT_ELIGIBILITY_GRANTS', '0')
    assert (await client.get('/v1/brand-grants', headers=operator(world))).status_code == 404
    assert (await issue(client, world)).status_code == 404
    assert (await current(client, world)).status_code == 404
    assert (await spend(client, 'prepare', 'operation-0005', {})).status_code == 404
    assert (await spend(client, 'consume', 'operation-0005', {})).status_code == 404


@pytest.mark.asyncio
async def test_the_grant_migration_runs_twice_and_only_adds_tables(database_owner_url):
    owner = await asyncpg.connect(database_owner_url)
    try:
        before = await owner.fetch("SELECT table_name, column_name FROM information_schema.columns "
                                   "WHERE table_schema='public' AND table_name NOT LIKE 'eligibility_grant%' "
                                   "ORDER BY 1,2")
        sql = MIGRATION.read_text()
        await owner.execute(sql)
        await owner.execute(sql)
        after = await owner.fetch("SELECT table_name, column_name FROM information_schema.columns "
                                  "WHERE table_schema='public' AND table_name NOT LIKE 'eligibility_grant%' "
                                  "ORDER BY 1,2")
        assert after == before
        assert {row['table_name'] for row in await owner.fetch(
            "SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'eligibility_grant%'")} == {
            'eligibility_grants', 'eligibility_grant_receipts'}
    finally:
        await owner.close()
