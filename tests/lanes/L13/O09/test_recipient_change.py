"""A private seller changes their payout recipient through identity's two-factor module and orders.

Both services run here as they do on the site: the person signs in at identity, proves the change with
their current password and a fresh authenticator code, and orders consumes that proof once at identity,
signed with its own service key, before it saves the new recipient.
"""
import base64
import hashlib
import hmac
import importlib.util
import json
import os
import struct
import sys
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app import main as foundation
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

pytest_plugins = ['bt_runtime.testing']
ROOT = Path(__file__).resolve().parents[4]
IDENTITY, ORDERS = ROOT / 'services/identity', ROOT / 'services/orders'
RECIPIENTS = ORDERS / 'modules/payout-recipients'
ORIGIN = 'http://127.0.0.1:3111'
PASSWORD = 'harbour lantern quiet morning'
for runtime in (ORDERS / 'runtime', IDENTITY / 'runtime'):
    if str(runtime) not in sys.path:
        sys.path.append(str(runtime))
import service_app  # noqa: E402

# Each service names its runtime package service_app; this process serves both, so the package spans the
# two runtime folders. Their module names do not overlap except the unused migrate entry point.
for runtime in (ORDERS / 'runtime/service_app', IDENTITY / 'runtime/service_app'):
    if str(runtime) not in service_app.__path__:
        service_app.__path__.append(str(runtime))
from service_app.bootstrap import create_app as orders_app  # noqa: E402


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def keys():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
                                           serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return private, public


class Quiet:
    """The services' background loops are not part of these requests."""

    def __init__(self, app, workers):
        pass

    def start(self):
        pass

    async def close(self):
        pass


def totp(secret, step):
    value = hmac.new(base64.b32decode(secret), struct.pack('>Q', step), hashlib.sha1).digest()
    offset = value[-1] & 15
    return f'{(int.from_bytes(value[offset:offset + 4], "big") & 0x7fffffff) % 1000000:06d}'


def record(operation_id, subject_id, method, reference):
    """The exact change a proof is bound to, computed here independently of both services."""
    text = '\n'.join(('payout-recipient.v1', operation_id, subject_id, '-', method, reference))
    return hashlib.sha256(text.encode()).hexdigest()


class Site:
    def __init__(self, identity, orders, now, pool, service_key):
        self.identity, self.orders, self.now, self.pool, self.service_key = identity, orders, now, pool, service_key

    async def account(self, email, role=None, organization=None):
        response = await self.identity.post('/v1/accounts/register', json={
            'email': email, 'password': PASSWORD, 'display_name': 'Sample seller'},
            headers={'Origin': ORIGIN, 'Idempotency-Key': uuid4().hex})
        assert response.status_code == 201, response.text
        subject = response.json()['account']['id']
        if role:
            # Grants are read live on every request, so the session needs no new sign-in.
            await self.pool.execute('INSERT INTO identity_access_grants (id, subject_id, organization_id, role) '
                                    'VALUES ($1, $2, $3, $4)', uuid4(), subject, organization, role)
        return subject, {'Authorization': 'Bearer ' + response.json()['access_token']}

    async def factor(self, headers, kind, revision, **body):
        return await self.identity.post('/v1/two-factor', headers=headers, json={
            'schema_version': 1, 'operation_id': 'operation-' + uuid4().hex, 'expected_revision': revision,
            'kind': kind, **body})

    async def enabled(self, headers):
        """Set up the second factor; returns its secret and the factor revision now current."""
        enroll = await self.factor(headers, 'enroll', 0, current_password=PASSWORD)
        assert enroll.status_code == 200, enroll.text
        secret = enroll.json()['secret']
        confirm = await self.factor(headers, 'confirm', 1, proof=totp(secret, self.now[0] // 30))
        assert confirm.status_code == 200 and confirm.json()['state'] == 'enabled', confirm.text
        self.now[0] += 30
        return secret, confirm.json()['revision']

    async def prove(self, headers, factor, record_id, revision, code, password=PASSWORD, organization=None):
        return await self.factor(headers, 'prove', factor, proof=code, current_password=password,
                                 action='seller_payout', record_id=record_id, record_revision=revision,
                                 organization_id=organization)

    async def recipient(self, headers, **params):
        return (await self.orders.get('/v1/payout-recipients', headers=headers, params=params)).json()

    async def change(self, headers, subject, proof_id, *, expected=0, reference='synthetic_new',
                     operation=None, **params):
        body = {'schema_version': 1, 'operation_id': operation or str(uuid4()), 'subject_id': subject,
                'organization_id': None, 'expected_revision': expected, 'method': 'omt',
                'reference': reference, 'proof_id': proof_id}
        return (await self.orders.post('/v1/payout-recipients', json=body, headers=headers, params=params)).json()

    async def versions(self):
        return await self.pool.fetchval('SELECT count(*) FROM l13_payout_recipient_versions')


@pytest_asyncio.fixture
async def site(database_access, monkeypatch):
    session_key, session_public = keys()
    service_key, service_public = keys()
    for name, value in {'BT_AUTH_PRIVATE_KEY': session_key, 'BT_SERVICE_AUTH_PRIVATE_KEY': service_key,
                        'BT_TWO_FACTOR_KEY': base64.b64encode(os.urandom(32)).decode(),
                        'BT_ALLOWED_WEB_ORIGINS': ORIGIN, 'BT_LOCAL_HTTP': '1'}.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(foundation, 'LoopSupervisor', Quiet)
    modules = IDENTITY / 'modules'
    await db.migrate(database_access.owner_url, modules)
    owner = await asyncpg.connect(database_access.owner_url)
    try:
        # Orders keeps its own ledger in its own database; here its one table set joins identity's.
        for migration in json.loads((RECIPIENTS / 'module.json').read_text())['migrations']:
            await owner.execute((RECIPIENTS / migration).read_text())
    finally:
        await owner.close()
    identity = foundation.create_app(Settings(
        database_url=database_access.runtime_url, service_name='identity', modules_path=modules,
        auth_public_key=session_public, service_auth_public_key=service_public))
    orders = orders_app(Settings(database_url=database_access.runtime_url, service_name='orders',
                                 modules_path=RECIPIENTS, service_auth_public_key=''))
    async with identity.router.lifespan_context(identity), orders.router.lifespan_context(orders):
        factors = next(module for module in identity.state.modules if module.id == 'L19.two-factor')
        current = sys.modules[factors.load('current.py:Provider').__module__]
        now = [1_800_000_000]
        monkeypatch.setattr(current, 'clock', lambda: now[0])
        to_identity = httpx.ASGITransport(app=identity, client=('127.0.0.1', 3111))
        orders.state.allocation_clients = {'identity': DependencyClient('identity', 'http://identity.test',
                                                                        transport=to_identity)}
        async with httpx.AsyncClient(transport=to_identity, base_url='http://identity.test') as browser_identity, \
                httpx.AsyncClient(transport=httpx.ASGITransport(app=orders), base_url='http://orders.test') as browser_orders:
            yield Site(browser_identity, browser_orders, now, identity.state.pool, service_key)
        await orders.state.allocation_clients['identity'].aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_a_good_change_shows_the_new_recipient(site):
    subject, seller = await site.account('seller@example.test', 'private_seller')
    secret, factor = await site.enabled(seller)
    assert (await site.recipient(seller))['revision'] == 0
    operation = str(uuid4())
    bound = record(operation, subject, 'omt', 'synthetic_new')
    proof = await site.prove(seller, factor, bound, 0, totp(secret, site.now[0] // 30))
    assert proof.status_code == 200 and proof.json()['state'] == 'proved', proof.text
    saved = await site.change(seller, subject, proof.json()['proof_id'], operation=operation)
    assert (saved['state'], saved['operation_id'], saved['revision'], saved['method'], saved['reference']) == (
        'succeeded', operation, 1, 'omt', 'synthetic_new')
    current = await site.recipient(seller)
    assert (current['state'], current['revision'], current['method'], current['reference']) == (
        'succeeded', 1, 'omt', 'synthetic_new')
    # Sending the same change again returns the saved receipt and spends nothing.
    again = await site.change(seller, subject, proof.json()['proof_id'], operation=operation)
    assert (again['state'], again['revision']) == ('succeeded', 1) and await site.versions() == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_a_change_without_the_code_is_refused(site):
    subject, seller = await site.account('seller@example.test', 'private_seller')
    secret, factor = await site.enabled(seller)
    operation = str(uuid4())
    bound = record(operation, subject, 'omt', 'synthetic_new')
    # Identity issues no proof without the code, with a wrong code, or without the current password.
    fresh = totp(secret, site.now[0] // 30)
    wrong = f'{(int(fresh) + 1) % 1_000_000:06d}'
    for code, password in ((None, PASSWORD), (wrong, PASSWORD), (fresh, 'not the password')):
        refused = await site.prove(seller, factor, bound, 0, code, password=password)
        assert refused.status_code == 422 and refused.json() == {'error': {'code': 'invalid_proof'}}
    # Orders refuses a change whose proof identity never issued, and saves nothing.
    answer = await site.change(seller, subject, 'proof_never_issued_000', operation=operation)
    assert (answer['state'], answer['code']) == ('denied', 'verification_required')
    # A seller who never set up a second factor cannot get a proof at all.
    other, plain = await site.account('plain@example.test', 'private_seller')
    refused = await site.prove(plain, 0, record(str(uuid4()), other, 'omt', 'synthetic_new'), 0, '123456')
    assert refused.status_code == 403 and refused.json() == {'error': {'code': 'denied'}}
    assert await site.versions() == 0 and (await site.recipient(seller))['revision'] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_a_used_or_expired_code_is_refused(site):
    subject, seller = await site.account('seller@example.test', 'private_seller')
    secret, factor = await site.enabled(seller)
    step = site.now[0] // 30
    # The code that confirmed the factor is used, and a code from two minutes ago has expired.
    for code in (totp(secret, step - 1), totp(secret, step - 4)):
        refused = await site.prove(seller, factor, record(str(uuid4()), subject, 'omt', 'synthetic_new'), 0, code)
        assert refused.status_code == 422 and refused.json() == {'error': {'code': 'invalid_proof'}}
    # A fresh code works once: the same code cannot issue a second proof.
    first = str(uuid4())
    code = totp(secret, step)
    proof = await site.prove(seller, factor, record(first, subject, 'omt', 'synthetic_new'), 0, code)
    assert proof.status_code == 200, proof.text
    reused = await site.prove(seller, proof.json()['revision'], record(str(uuid4()), subject, 'omt', 'synthetic_new'), 0, code)
    assert reused.status_code == 422
    # A proof is spent by one change and refused for any other.
    saved = await site.change(seller, subject, proof.json()['proof_id'], operation=first)
    assert (saved['state'], saved['revision']) == ('succeeded', 1)
    answer = await site.change(seller, subject, proof.json()['proof_id'], expected=1, reference='synthetic_again')
    assert (answer['state'], answer['code']) == ('denied', 'verification_required')
    # A proof left unused for more than five minutes has expired.
    site.now[0] += 30
    late = str(uuid4())
    proof = await site.prove(seller, saved_factor(await site.identity.get('/v1/two-factor', headers=seller)),
                             record(late, subject, 'omt', 'synthetic_late'), 1, totp(secret, site.now[0] // 30))
    assert proof.status_code == 200, proof.text
    site.now[0] += 301
    answer = await site.change(seller, subject, proof.json()['proof_id'], expected=1, reference='synthetic_late',
                               operation=late)
    assert (answer['state'], answer['code']) == ('denied', 'verification_required')
    current = await site.recipient(seller)
    assert (current['revision'], current['reference']) == (1, 'synthetic_new') and await site.versions() == 1


def saved_factor(response):
    assert response.status_code == 200, response.text
    return response.json()['revision']


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_a_business_session_is_refused(site):
    business = str(uuid4())
    subject, dealer = await site.account('dealer@example.test', 'dealer', business)
    secret, factor = await site.enabled(dealer)
    bound = record(str(uuid4()), subject, 'omt', 'synthetic_new')
    # Identity issues no payout proof to a business member, for the business or for themselves.
    for organization in (business, None):
        refused = await site.prove(dealer, factor, bound, 0, totp(secret, site.now[0] // 30), organization=organization)
        assert refused.status_code == 403 and refused.json() == {'error': {'code': 'denied'}}
    # Orders refuses the business session for reading and changing, with or without the business scope.
    for params in ({'organization_id': business}, {}):
        assert (await site.recipient(dealer, **params))['code'] == 'access_denied'
        answer = await site.change(dealer, subject, 'proof_never_issued_000', **params)
        assert (answer['state'], answer['code']) == ('denied', 'access_denied')
    # A private seller who also belongs to a business cannot reach a business recipient either.
    seller_subject, seller = await site.account('seller@example.test', 'private_seller')
    await site.pool.execute('INSERT INTO identity_access_grants (id, subject_id, organization_id, role) '
                            'VALUES ($1, $2, $3, $4)', uuid4(), seller_subject, business, 'dealer')
    assert (await site.recipient(seller, organization_id=business))['code'] == 'access_denied'
    answer = await site.change(seller, seller_subject, 'proof_never_issued_000', organization_id=business)
    assert (answer['state'], answer['code']) == ('denied', 'access_denied')
    assert await site.versions() == 0


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_only_the_orders_service_can_spend_a_proof(site):
    subject, seller = await site.account('seller@example.test', 'private_seller')
    secret, factor = await site.enabled(seller)
    operation = str(uuid4())
    bound = record(operation, subject, 'omt', 'synthetic_new')
    proof = (await site.prove(seller, factor, bound, 0, totp(secret, site.now[0] // 30))).json()['proof_id']
    body = {'operation_id': 'recipient-' + operation, 'record_id': bound, 'record_revision': 0, 'proof_id': proof}
    other, _ = keys()
    for token in (None, jwt.encode({'sub': 'orders', 'type': 'service', 'iss': 'beirut-time-identity',
                                    'aud': 'identity', 'iat': 1_800_000_000, 'exp': 4_000_000_000}, other, algorithm='RS256')):
        headers = {**seller, **({'X-Service-Authorization': 'Bearer ' + token} if token else {})}
        refused = await site.identity.post('/internal/v1/two-factor/consume', json=body, headers=headers)
        assert refused.status_code == 403
    # The proof is still unspent: orders, signed with its own key, saves the change with it.
    saved = await site.change(seller, subject, proof, operation=operation)
    assert (saved['state'], saved['revision']) == ('succeeded', 1)


def test_the_route_change_matches_the_published_contract():
    published = load('recipient_contract_v1', ROOT / 'packages/contracts-orders/payout-recipients/v1.py').Change
    from bt_runtime.modules import discover
    module = next(item for item in discover(ORDERS / 'modules') if item.root == RECIPIENTS)
    served = module.load('routes.py:Change')

    def schema(model):
        # The served copy explains where it comes from; every field and rule must match.
        return {key: value for key, value in model.model_json_schema().items() if key != 'description'}
    assert schema(served) == schema(published)
    assert served.model_config == published.model_config
