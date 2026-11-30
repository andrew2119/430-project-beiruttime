"""The payout recipient as the orders service serves it: current identity, the two-factor proof, then the database."""
import hashlib
import json
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_contracts_core.models import Actor
from bt_runtime.app import main as foundation
from bt_runtime.app.settings import Settings
from bt_runtime.principal import CurrentPrincipal, OrganizationGrant
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from service_app.bootstrap import create_app

pytest_plugins = ['bt_runtime.testing']
MODULE = Path(__file__).resolve().parents[1]
MIGRATION = MODULE / 'migrations/L13_0001_payout_recipients.sql'
SELLER, BUYER, DEALER, OWNER, PARTNER, STAFF = (str(uuid4()) for _ in range(6))
ROLES = {SELLER: ['buyer', 'private_seller'], BUYER: ['buyer'], DEALER: ['buyer', 'dealer'],
         OWNER: ['buyer'], PARTNER: ['buyer'], STAFF: ['buyer']}
# One business: two owners who may manage its staff, and a member of staff who may not.
BUSINESS = str(uuid4())
MEMBERS = {OWNER: ['business.staff.manage', 'business.records.read'],
           PARTNER: ['business.staff.manage'], STAFF: ['business.stock.write', 'business.records.read']}
# Case names are fixed words, never the generated ids, so every collection of this file lists the same cases.
CASES = ['buyer', 'business-account']
SIGNING = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PRIVATE_KEY = SIGNING.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                    serialization.NoEncryption()).decode()
CONSUME = '/internal/v1/two-factor/consume'


class Quiet:
    """The service's background loops are not part of these requests."""

    def __init__(self, app, workers):
        pass

    def start(self):
        pass

    async def close(self):
        pass


class Identity:
    """Identity's current principal and its two-factor consume, as orders reaches them over HTTP."""

    def __init__(self):
        self.status, self.consume_status, self.calls = 200, 200, []
        self.proofs, self.receipts = {}, {}

    def issue(self, proof_id, record, revision):
        """A proof identity issued after the password and a fresh code, for this record and revision."""
        self.proofs[proof_id] = (record, revision)

    def consumes(self):
        return [json.loads(call.content) for call in self.calls if call.url.path == CONSUME]

    def __call__(self, request):
        self.calls.append(request)
        if request.url.path == CONSUME:
            return self.consume(request)
        if self.status == 'down':
            raise httpx.ConnectError('identity cannot be reached', request=request)
        if self.status != 200:
            return httpx.Response(self.status, json={'error': {'code': 'unauthorized'}})
        subject = request.headers['authorization'].removeprefix('Bearer ')
        selected = request.url.params.get('organization_id')
        if selected == BUSINESS and subject in MEMBERS:
            # A member who selected their business gets it with their grants there.
            return httpx.Response(200, json=CurrentPrincipal(
                actor=Actor(subject_id=subject, organization_id=BUSINESS, session_id='sample-session'),
                roles=ROLES[subject], organizations=[BUSINESS],
                organization_grants=[OrganizationGrant(organization_id=BUSINESS, permissions=MEMBERS[subject])],
            ).model_dump(mode='json'))
        return httpx.Response(200, json=CurrentPrincipal(actor=Actor(subject_id=subject, organization_id=None,
            session_id='sample-session'), roles=ROLES[subject]).model_dump(mode='json'))

    def consume(self, request):
        if self.consume_status == 'down':
            raise httpx.ConnectError('identity cannot be reached', request=request)
        if self.consume_status != 200:
            return httpx.Response(self.consume_status, json={'error': {'code': 'try_later'}})
        try:
            claims = jwt.decode(request.headers['x-service-authorization'].removeprefix('Bearer '),
                                SIGNING.public_key(), algorithms=['RS256'], audience='identity')
        except (KeyError, jwt.InvalidTokenError):
            return httpx.Response(403, json={'error': {'code': 'denied'}})
        if (claims['sub'], claims['type']) != ('orders', 'service'):
            return httpx.Response(403, json={'error': {'code': 'denied'}})
        body = json.loads(request.content)
        if body['operation_id'] in self.receipts:
            return httpx.Response(200, json=self.receipts[body['operation_id']])
        # A proof works once, and only for the record and revision it was issued for.
        if self.proofs.pop(body['proof_id'], None) != (body['record_id'], body['record_revision']):
            return httpx.Response(422, json={'error': {'code': 'invalid_proof'}})
        self.receipts[body['operation_id']] = {'schema_version': 1, 'state': 'consumed', 'revision': 4}
        return httpx.Response(200, json=self.receipts[body['operation_id']])


@pytest_asyncio.fixture
async def service(database_url, database_owner_url, monkeypatch):
    owner = await asyncpg.connect(database_owner_url)
    try:
        if await owner.fetchval("SELECT to_regclass('l13_payout_recipient_versions')") is None:
            await owner.execute(MIGRATION.read_text())
    finally:
        await owner.close()
    monkeypatch.setattr(foundation, 'LoopSupervisor', Quiet)
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', PRIVATE_KEY)
    app = create_app(Settings(database_url=database_url, service_name='orders', modules_path=MODULE, service_auth_public_key=''))
    identity = Identity()
    async with app.router.lifespan_context(app):
        app.state.allocation_clients = {'identity': DependencyClient('identity', 'http://identity.test', transport=httpx.MockTransport(identity))}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield client, identity, app.state.pool
        await app.state.allocation_clients['identity'].aclose()


def session(subject):
    return {'Authorization': f'Bearer {subject}'}


async def audit(pool):
    return [tuple(row) for row in await pool.fetch('SELECT actor, scope, decision FROM l13_payout_recipient_audit ORDER BY id')]


def change(expected=0, reference='synthetic_new', proof='proof_0123456789abcdef', operation=None):
    return {'schema_version': 1, 'operation_id': operation or str(uuid4()), 'subject_id': SELLER,
            'organization_id': None, 'expected_revision': expected, 'method': 'omt', 'reference': reference,
            'proof_id': proof}


def record(body):
    """The exact change a proof is bound to, computed here independently of the module."""
    text = '\n'.join(('payout-recipient.v1', body['operation_id'], body['subject_id'], body['organization_id'] or '-',
                      body['method'], body['reference']))
    return hashlib.sha256(text.encode()).hexdigest()


async def versions(pool):
    return [(row['revision'], json.loads(row['body'])['reference'])
            for row in await pool.fetch('SELECT revision, body FROM l13_payout_recipient_versions ORDER BY revision')]


@pytest.mark.asyncio
async def test_private_seller_reads_their_own_empty_payout_recipient(service):
    client, identity, pool = service
    response = await client.get('/v1/payout-recipients', headers=session(SELLER))
    assert response.status_code == 200
    assert response.json() == {'schema_version': 1, 'subject_id': SELLER, 'organization_id': None, 'operation_id': None,
        'watch_id': None, 'actor_id': SELLER, 'expected_revision': None, 'pending_reason': None, 'next_actor': None,
        'next_review_at': None, 'state': 'succeeded', 'revision': 0}
    assert [call.url.path for call in identity.calls] == ['/internal/v1/principal']
    assert await audit(pool) == [(SELLER, f'{SELLER}:-', 'read')]


@pytest.mark.asyncio
async def test_saved_recipient_shows_only_its_method_and_reference(service):
    client, _, pool = service
    for revision, reference in ((1, 'synthetic_first'), (2, 'synthetic_second')):
        await pool.execute('INSERT INTO l13_payout_recipient_versions (scope, revision, body) VALUES ($1, $2, $3)',
            f'{SELLER}:-', revision, json.dumps({'method': 'bank', 'reference': reference, 'synthetic': True}))
    body = (await client.get('/v1/payout-recipients', headers=session(SELLER))).json()
    assert (body['state'], body['revision'], body['method'], body['reference']) == ('succeeded', 2, 'bank', 'synthetic_second')
    assert 'synthetic' not in body


@pytest.mark.asyncio
@pytest.mark.parametrize('subject', [BUYER, DEALER], ids=CASES)
async def test_buyers_and_business_accounts_are_denied_and_the_denial_is_audited(service, subject):
    client, _, pool = service
    await pool.execute('INSERT INTO l13_payout_recipient_versions (scope, revision, body) VALUES ($1, 1, $2)',
        f'{subject}:-', json.dumps({'method': 'bank', 'reference': 'synthetic_hidden'}))
    response = await client.get('/v1/payout-recipients', headers=session(subject))
    assert response.status_code == 200
    assert response.json()['state'] == 'denied' and response.json()['code'] == 'access_denied'
    assert 'reference' not in response.json() and response.json()['revision'] == 0
    assert await audit(pool) == [(subject, f'{subject}:-', 'access_denied')]


@pytest.mark.asyncio
async def test_an_organization_scope_is_denied(service):
    client, _, pool = service
    response = await client.get('/v1/payout-recipients', params={'organization_id': str(uuid4())}, headers=session(SELLER))
    assert response.status_code == 200 and response.json()['state'] == 'denied'
    assert await audit(pool) == [(SELLER, f'{SELLER}:-', 'access_denied')]


@pytest.mark.asyncio
async def test_a_visitor_or_expired_session_is_asked_to_sign_in(service):
    client, identity, pool = service
    assert (await client.get('/v1/payout-recipients')).status_code == 401
    identity.status = 401
    response = await client.get('/v1/payout-recipients', headers=session(SELLER))
    assert response.status_code == 401 and response.json()['error']['code'] == 'unauthorized'
    assert await audit(pool) == []


@pytest.mark.asyncio
async def test_identity_unreachable_fails_closed_without_reading(service):
    client, identity, pool = service
    identity.status = 'down'
    response = await client.get('/v1/payout-recipients', headers=session(SELLER))
    assert response.status_code == 503 and response.json()['error']['code'] == 'identity_unavailable'
    assert await audit(pool) == []


@pytest.mark.asyncio
async def test_a_held_store_answers_pending_and_records_nothing(service):
    client, _, pool = service
    owner = await pool.acquire()
    try:
        await owner.execute('BEGIN; LOCK TABLE l13_payout_recipient_audit IN ACCESS EXCLUSIVE MODE')
        response = await client.get('/v1/payout-recipients', headers=session(SELLER))
        await owner.execute('ROLLBACK')
    finally:
        await pool.release(owner)
    body = response.json()
    assert response.status_code == 200
    assert (body['state'], body['pending_reason'], body['next_actor']) == ('pending', 'store_unavailable', SELLER)
    assert body['next_review_at'] is not None
    assert await audit(pool) == []


@pytest.mark.asyncio
async def test_a_change_is_saved_once_identity_consumes_its_proof(service):
    client, identity, pool = service
    body = change()
    identity.issue(body['proof_id'], record(body), 0)
    response = await client.post('/v1/payout-recipients', json=body, headers=session(SELLER))
    assert response.status_code == 200
    answer = response.json()
    assert (answer['state'], answer['operation_id'], answer['expected_revision'], answer['revision'],
            answer['recipient_version'], answer['method'], answer['reference']) == (
        'succeeded', body['operation_id'], 0, 1, 1, 'omt', 'synthetic_new')
    assert identity.consumes() == [{'operation_id': 'recipient-' + body['operation_id'], 'record_id': record(body),
                                    'record_revision': 0, 'proof_id': body['proof_id']}]
    consume = next(call for call in identity.calls if call.url.path == CONSUME)
    assert consume.headers['authorization'] == f'Bearer {SELLER}'
    assert await versions(pool) == [(1, 'synthetic_new')]
    assert (await audit(pool))[-1] == (SELLER, f'{SELLER}:-', 'changed')
    current = (await client.get('/v1/payout-recipients', headers=session(SELLER))).json()
    assert (current['revision'], current['method'], current['reference']) == (1, 'omt', 'synthetic_new')


@pytest.mark.asyncio
async def test_a_change_without_an_accepted_proof_is_refused_and_saves_nothing(service):
    client, identity, pool = service
    missing = {key: value for key, value in change().items() if key != 'proof_id'}
    answer = (await client.post('/v1/payout-recipients', json=missing, headers=session(SELLER))).json()
    assert (answer['state'], answer['code'], answer['operation_id']) == ('denied', 'invalid_request', None)
    assert identity.consumes() == []
    # A proof for another change, or none issued at all, is refused by identity.
    other = change()
    identity.issue(other['proof_id'], record(change()), 0)
    answer = (await client.post('/v1/payout-recipients', json=other, headers=session(SELLER))).json()
    assert (answer['state'], answer['code'], answer['operation_id']) == ('denied', 'verification_required', other['operation_id'])
    assert await versions(pool) == []
    assert [decision for *_, decision in await audit(pool)] == ['invalid_request', 'verification_required']
    text = json.dumps(await audit(pool))
    assert 'synthetic_new' not in text and other['proof_id'] not in text


@pytest.mark.asyncio
async def test_a_retry_returns_the_saved_change_without_spending_another_proof(service):
    client, identity, pool = service
    body = change()
    identity.issue(body['proof_id'], record(body), 0)
    first = (await client.post('/v1/payout-recipients', json=body, headers=session(SELLER))).json()
    again = (await client.post('/v1/payout-recipients', json={**body, 'proof_id': 'proof_spent_0000000000'},
                               headers=session(SELLER))).json()
    assert (again['state'], again['revision'], again['operation_id']) == ('succeeded', first['revision'], body['operation_id'])
    lookup = (await client.get(f'/v1/payout-recipients/operations/{body["operation_id"]}', headers=session(SELLER))).json()
    assert (lookup['state'], lookup['revision'], lookup['expected_revision'], lookup['reference']) == ('succeeded', 1, 0, 'synthetic_new')
    changed = (await client.post('/v1/payout-recipients', json={**body, 'reference': 'synthetic_other'},
                                 headers=session(SELLER))).json()
    assert (changed['state'], changed['code']) == ('denied', 'operation_conflict')
    assert len(identity.consumes()) == 1
    assert await versions(pool) == [(1, 'synthetic_new')]


@pytest.mark.asyncio
async def test_a_stale_revision_is_refused_before_the_proof_is_spent(service):
    client, identity, pool = service
    body = change(expected=1)
    identity.issue(body['proof_id'], record(body), 1)
    answer = (await client.post('/v1/payout-recipients', json=body, headers=session(SELLER))).json()
    assert (answer['state'], answer['code'], answer['revision'], answer['expected_revision']) == ('denied', 'stale_revision', 0, 1)
    assert identity.consumes() == [] and body['proof_id'] in identity.proofs
    assert await versions(pool) == []


@pytest.mark.asyncio
async def test_identity_unreachable_for_the_proof_leaves_the_same_change_pending(service):
    client, identity, pool = service
    body = change()
    identity.issue(body['proof_id'], record(body), 0)
    identity.consume_status = 'down'
    answer = (await client.post('/v1/payout-recipients', json=body, headers=session(SELLER))).json()
    assert (answer['state'], answer['pending_reason'], answer['operation_id'], answer['next_actor']) == (
        'pending', 'authority_unavailable', body['operation_id'], SELLER)
    assert await versions(pool) == []
    lookup = (await client.get(f'/v1/payout-recipients/operations/{body["operation_id"]}', headers=session(SELLER))).json()
    assert (lookup['state'], lookup['pending_reason']) == ('pending', 'operation_unknown')
    identity.consume_status = 200
    answer = (await client.post('/v1/payout-recipients', json=body, headers=session(SELLER))).json()
    assert (answer['state'], answer['revision']) == ('succeeded', 1)


@pytest.mark.asyncio
async def test_too_many_attempts_at_identity_is_try_later(service):
    client, identity, pool = service
    identity.consume_status = 429
    answer = (await client.post('/v1/payout-recipients', json=change(), headers=session(SELLER))).json()
    assert (answer['state'], answer['code']) == ('denied', 'try_later')
    assert await versions(pool) == []


@pytest.mark.asyncio
async def test_without_a_service_key_the_change_waits_and_nothing_is_saved(service, monkeypatch):
    client, identity, pool = service
    monkeypatch.delenv('BT_SERVICE_AUTH_PRIVATE_KEY')
    answer = (await client.post('/v1/payout-recipients', json=change(), headers=session(SELLER))).json()
    assert (answer['state'], answer['pending_reason']) == ('pending', 'authority_unavailable')
    assert identity.consumes() == [] and await versions(pool) == []


@pytest.mark.asyncio
@pytest.mark.parametrize('subject', [BUYER, DEALER], ids=CASES)
async def test_buyers_and_business_accounts_cannot_change_or_look_up_a_recipient(service, subject):
    client, identity, pool = service
    body = {**change(), 'subject_id': subject}
    answer = (await client.post('/v1/payout-recipients', json=body, headers=session(subject))).json()
    assert (answer['state'], answer['code']) == ('denied', 'access_denied')
    lookup = (await client.get(f'/v1/payout-recipients/operations/{body["operation_id"]}', headers=session(subject))).json()
    assert (lookup['state'], lookup['code']) == ('denied', 'access_denied')
    assert identity.consumes() == [] and await versions(pool) == []
    assert [decision for *_, decision in await audit(pool)] == ['access_denied', 'access_denied']


@pytest.mark.asyncio
async def test_a_change_for_another_person_or_a_business_is_refused(service):
    client, identity, pool = service
    for body in ({**change(), 'subject_id': BUYER}, {**change(), 'organization_id': str(uuid4())}):
        answer = (await client.post('/v1/payout-recipients', json=body, headers=session(SELLER))).json()
        assert (answer['state'], answer['code']) == ('denied', 'scope_mismatch')
    answer = (await client.post('/v1/payout-recipients', params={'organization_id': str(uuid4())}, json=change(),
                                headers=session(SELLER))).json()
    assert (answer['state'], answer['code']) == ('denied', 'access_denied')
    assert identity.consumes() == [] and await versions(pool) == []


@pytest.mark.asyncio
async def test_an_oversized_change_is_refused_unread(service):
    client, identity, pool = service
    answer = (await client.post('/v1/payout-recipients', content=b'{' + b' ' * 4096 + b'}', headers={
        **session(SELLER), 'Content-Type': 'application/json'})).json()
    assert (answer['state'], answer['code'], answer['operation_id']) == ('denied', 'request_too_large', None)
    assert identity.consumes() == []


@pytest.mark.asyncio
async def test_the_private_path_is_not_served(service):
    client, _, pool = service
    assert (await client.get('/internal/v1/payout-recipients', headers=session(SELLER))).status_code == 404
    assert (await client.post('/internal/v1/payout-recipients', json=change(), headers=session(SELLER))).status_code == 404
    assert await pool.fetchval('SELECT count(*) FROM l13_payout_recipient_versions') == 0


@pytest.mark.asyncio
async def test_running_the_migration_again_changes_nothing(service, database_owner_url):
    _, _, pool = service
    await pool.execute('INSERT INTO l13_payout_recipient_versions (scope, revision, body) VALUES ($1, 1, $2)',
        f'{SELLER}:-', json.dumps({'method': 'bank', 'reference': 'synthetic_kept'}))
    owner = await asyncpg.connect(database_owner_url)
    try:
        await owner.execute(MIGRATION.read_text())
    finally:
        await owner.close()
    assert await versions(pool) == [(1, 'synthetic_kept')]


def test_no_case_is_named_after_a_generated_id():
    generated = {SELLER, BUYER, DEALER, OWNER, PARTNER, STAFF, BUSINESS}
    cases = [(test.__name__, mark) for test in list(globals().values()) if callable(test)
             for mark in getattr(test, 'pytestmark', []) if mark.name == 'parametrize']
    assert [name for name, _ in cases] == ['test_buyers_and_business_accounts_are_denied_and_the_denial_is_audited',
                                           'test_buyers_and_business_accounts_cannot_change_or_look_up_a_recipient']
    for name, mark in cases:
        assert generated.isdisjoint(mark.kwargs.get('ids') or mark.args[1]), name


def business_change(subject=OWNER, **more):
    return {**change(), 'subject_id': subject, 'organization_id': BUSINESS, 'method': 'whish', **more}


SELECTED = {'organization_id': BUSINESS}


@pytest.mark.asyncio
async def test_a_business_owner_reads_and_saves_the_business_payout_account(service):
    client, identity, pool = service
    empty = await client.get('/v1/payout-recipients', params=SELECTED, headers=session(OWNER))
    assert (empty.status_code, empty.json()['state'], empty.json()['revision']) == (200, 'succeeded', 0), empty.text
    body = business_change()
    identity.issue(body['proof_id'], record(body), 0)
    answer = (await client.post('/v1/payout-recipients', params=SELECTED, json=body, headers=session(OWNER))).json()
    assert (answer['state'], answer['revision'], answer['method'], answer['reference']) == (
        'succeeded', 1, 'whish', 'synthetic_new'), answer
    # The proof is spent for this business, so identity checks the owner permission there.
    assert identity.consumes() == [{'operation_id': 'recipient-' + body['operation_id'], 'record_id': record(body),
                                    'record_revision': 0, 'proof_id': body['proof_id'], 'organization_id': BUSINESS}]
    assert await pool.fetchval('SELECT scope FROM l13_payout_recipient_versions') == f'-:{BUSINESS}'
    # The account belongs to the business: another owner sees and replaces the same one.
    seen = (await client.get('/v1/payout-recipients', params=SELECTED, headers=session(PARTNER))).json()
    assert (seen['revision'], seen['method'], seen['reference']) == (1, 'whish', 'synthetic_new')
    second = business_change(PARTNER, expected_revision=1, method='omt', reference='synthetic_second')
    identity.issue(second['proof_id'], record(second), 1)
    answer = (await client.post('/v1/payout-recipients', params=SELECTED, json=second, headers=session(PARTNER))).json()
    assert (answer['state'], answer['revision']) == ('succeeded', 2), answer
    lookup = (await client.get(f'/v1/payout-recipients/operations/{body["operation_id"]}', params=SELECTED,
                               headers=session(OWNER))).json()
    assert (lookup['state'], lookup['revision'], lookup['reference']) == ('succeeded', 1, 'synthetic_new')
    # Neither owner's personal account holds it.
    personal = (await client.get('/v1/payout-recipients', headers=session(OWNER))).json()
    assert (personal['state'], personal['code']) == ('denied', 'access_denied')
    assert await versions(pool) == [(1, 'synthetic_new'), (2, 'synthetic_second')]
    assert [row for row in await audit(pool) if row[2] == 'changed'] == [
        (OWNER, f'-:{BUSINESS}', 'changed'), (PARTNER, f'-:{BUSINESS}', 'changed')]


@pytest.mark.asyncio
async def test_business_staff_without_the_owner_permission_cannot_read_or_change_it(service):
    client, identity, pool = service
    await pool.execute('INSERT INTO l13_payout_recipient_versions (scope, revision, body) VALUES ($1, 1, $2)',
        f'-:{BUSINESS}', json.dumps({'method': 'omt', 'reference': 'synthetic_hidden'}))
    read = (await client.get('/v1/payout-recipients', params=SELECTED, headers=session(STAFF))).json()
    assert (read['state'], read['code'], read['revision']) == ('denied', 'access_denied', 0)
    assert 'reference' not in read
    body = business_change(STAFF, expected_revision=1)
    identity.issue(body['proof_id'], record(body), 1)
    answer = (await client.post('/v1/payout-recipients', params=SELECTED, json=body, headers=session(STAFF))).json()
    assert (answer['state'], answer['code']) == ('denied', 'access_denied')
    lookup = (await client.get(f'/v1/payout-recipients/operations/{body["operation_id"]}', params=SELECTED,
                               headers=session(STAFF))).json()
    assert (lookup['state'], lookup['code']) == ('denied', 'access_denied')
    assert identity.consumes() == [] and await versions(pool) == [(1, 'synthetic_hidden')]
    assert await audit(pool) == [(STAFF, f'-:{BUSINESS}', 'access_denied')] * 3


@pytest.mark.asyncio
async def test_an_owner_change_must_name_the_selected_business_and_pay_no_bank(service):
    client, identity, pool = service
    for body, code in ((business_change(organization_id=str(uuid4())), 'scope_mismatch'),
                       (business_change(organization_id=None), 'scope_mismatch'),
                       (business_change(subject_id=PARTNER), 'scope_mismatch'),
                       (business_change(method='bank'), 'invalid_request')):
        identity.issue(body['proof_id'], record(body), 0)
        answer = (await client.post('/v1/payout-recipients', params=SELECTED, json=body,
                                    headers=session(OWNER))).json()
        assert (answer['state'], answer['code']) == ('denied', code), body
    # Without the business selected the owner is only a buyer, who has no payout account.
    body = business_change()
    answer = (await client.post('/v1/payout-recipients', json=body, headers=session(OWNER))).json()
    assert (answer['state'], answer['code']) == ('denied', 'access_denied')
    assert identity.consumes() == [] and await versions(pool) == []
    assert [decision for *_, decision in await audit(pool)] == [
        'scope_mismatch', 'scope_mismatch', 'scope_mismatch', 'invalid_request', 'access_denied']
