"""Identity's connected two-factor routes: the person behind the session, their password, and one consumer."""
import base64
import hashlib
import hmac
import importlib.util
import os
import struct
import sys
import time
from pathlib import Path
from uuid import uuid4

import httpx
import jwt
import pytest
import pytest_asyncio
from bt_runtime.app import db
from bt_runtime.app import main as foundation
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

pytest_plugins = ['bt_runtime.testing']
ROOT = Path(__file__).resolve().parents[4]
IDENTITY = ROOT / 'services/identity'
ORIGIN = 'http://127.0.0.1:3111'
PASSWORD = 'harbour lantern quiet morning'
if str(IDENTITY / 'runtime') not in sys.path:
    sys.path.append(str(IDENTITY / 'runtime'))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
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


def totp(secret, step):
    value = hmac.new(base64.b32decode(secret), struct.pack('>Q', step), hashlib.sha1).digest()
    offset = value[-1] & 15
    return f'{(int.from_bytes(value[offset:offset + 4], "big") & 0x7fffffff) % 1000000:06d}'


class Quiet:
    """The service's background loops are not part of these requests."""

    def __init__(self, app, workers):
        pass

    def start(self):
        pass

    async def close(self):
        pass


class Identity:
    def __init__(self, client, app, now, service_key):
        self.client, self.app, self.now, self.service_key = client, app, now, service_key

    async def account(self, email, role='private_seller'):
        response = await self.client.post('/v1/accounts/register', json={
            'email': email, 'password': PASSWORD, 'display_name': 'Sample seller'},
            headers={'Origin': ORIGIN, 'Idempotency-Key': uuid4().hex})
        assert response.status_code == 201, response.text
        subject = response.json()['account']['id']
        if role:
            await self.app.state.pool.execute('INSERT INTO identity_access_grants (id, subject_id, role) '
                                              'VALUES ($1, $2, $3)', uuid4(), subject, role)
        return subject, {'Authorization': 'Bearer ' + response.json()['access_token']}

    async def command(self, headers, kind, revision, **body):
        return await self.client.post('/v1/two-factor', headers=headers, json={
            'schema_version': 1, 'operation_id': 'operation-' + uuid4().hex, 'expected_revision': revision,
            'kind': kind, **body})

    async def enabled(self, headers):
        enroll = await self.command(headers, 'enroll', 0, current_password=PASSWORD)
        assert enroll.status_code == 200, enroll.text
        secret = enroll.json()['secret']
        confirm = await self.command(headers, 'confirm', 1, proof=totp(secret, self.now[0] // 30))
        assert confirm.json()['state'] == 'enabled', confirm.text
        self.now[0] += 30
        return secret, confirm.json()['revision']

    def signed(self, key=None, subject='orders'):
        # Service tokens are checked against the real clock, so they are signed with it.
        now = int(time.time())
        token = jwt.encode({'sub': subject, 'type': 'service', 'iss': 'beirut-time-identity', 'aud': 'identity',
                            'iat': now, 'exp': now + 60}, key or self.service_key, algorithm='RS256')
        return {'X-Service-Authorization': 'Bearer ' + token}


@pytest_asyncio.fixture
async def identity(database_access, monkeypatch):
    session_key, session_public = keys()
    service_key, service_public = keys()
    for name, value in {'BT_AUTH_PRIVATE_KEY': session_key,
                        'BT_TWO_FACTOR_KEY': base64.b64encode(os.urandom(32)).decode(),
                        'BT_ALLOWED_WEB_ORIGINS': ORIGIN, 'BT_LOCAL_HTTP': '1'}.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(foundation, 'LoopSupervisor', Quiet)
    await db.migrate(database_access.owner_url, IDENTITY / 'modules')
    app = foundation.create_app(Settings(
        database_url=database_access.runtime_url, service_name='identity', modules_path=IDENTITY / 'modules',
        auth_public_key=session_public, service_auth_public_key=service_public))
    async with app.router.lifespan_context(app):
        factors = next(module for module in app.state.modules if module.id == 'L19.two-factor')
        current = sys.modules[factors.load('current.py:Provider').__module__]
        now = [1_800_000_000]
        monkeypatch.setattr(current, 'clock', lambda: now[0])
        transport = httpx.ASGITransport(app=app, client=('127.0.0.1', 3111))
        async with httpx.AsyncClient(transport=transport, base_url='http://identity.test') as client:
            yield Identity(client, app, now, service_key)


def test_the_served_command_matches_the_published_contract():
    published = load('factor_contract_current', 'packages/contracts-identity/two-factor/current.py').Command
    from bt_runtime.modules import discover
    module = next(item for item in discover(IDENTITY / 'modules') if item.id == 'L19.two-factor')
    served = module.load('current.py:Command')

    def schema(model):
        # The served copy explains where it comes from; every field and rule must match.
        return {key: value for key, value in model.model_json_schema().items() if key != 'description'}
    assert schema(served) == schema(published)
    assert served.model_config == published.model_config


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_status_belongs_to_the_signed_in_person(identity):
    visitor = await identity.client.get('/v1/two-factor')
    assert visitor.status_code == 403 and visitor.json() == {'error': {'code': 'denied'}}
    _, seller = await identity.account('seller@example.test')
    status = await identity.client.get('/v1/two-factor', headers=seller)
    assert status.status_code == 200 and status.json() == {'schema_version': 1, 'revision': 0, 'state': 'empty'}
    assert status.headers['cache-control'] == 'no-store'
    await identity.enabled(seller)
    assert (await identity.client.get('/v1/two-factor', headers=seller)).json()['state'] == 'enabled'
    _, other = await identity.account('other@example.test')
    assert (await identity.client.get('/v1/two-factor', headers=other)).json()['state'] == 'empty'


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_setting_up_a_factor_needs_the_current_password(identity):
    _, seller = await identity.account('seller@example.test')
    for password in (None, 'not the password'):
        refused = await identity.command(seller, 'enroll', 0, current_password=password)
        assert refused.status_code == 422 and refused.json() == {'error': {'code': 'invalid_proof'}}
    assert (await identity.client.get('/v1/two-factor', headers=seller)).json()['revision'] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_a_proof_is_only_for_a_private_seller_s_own_payout_recipient(identity):
    _, seller = await identity.account('seller@example.test')
    secret, factor = await identity.enabled(seller)
    code = totp(secret, identity.now[0] // 30)
    for scope in ({'action': 'business_payout', 'organization_id': str(uuid4())},
                  {'action': 'privileged_review'}, {'action': 'factor_change'},
                  {'action': 'seller_payout', 'organization_id': str(uuid4())}):
        refused = await identity.command(seller, 'prove', factor, proof=code, current_password=PASSWORD,
                                         record_id='recipient', record_revision=0, **scope)
        assert refused.status_code == 403 and refused.json() == {'error': {'code': 'denied'}}
    # A buyer who set up a factor still gets no payout proof.
    _, buyer = await identity.account('buyer@example.test', role=None)
    secret, factor = await identity.enabled(buyer)
    refused = await identity.command(buyer, 'prove', factor, proof=totp(secret, identity.now[0] // 30),
                                     current_password=PASSWORD, action='seller_payout', record_id='recipient',
                                     record_revision=0)
    assert refused.status_code == 403


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
@pytest.mark.parametrize('kind', ['consume', 'recover', 'revoke_ack'])
async def test_the_browser_cannot_consume_recover_or_acknowledge(identity, kind):
    _, seller = await identity.account('seller@example.test')
    refused = await identity.command(seller, kind, 0, proof_id='proof-0123456789abcdef')
    assert refused.status_code == 422 and refused.json() == {'error': {'code': 'invalid_proof'}}


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_only_orders_spends_a_proof_once_under_the_same_session(identity):
    subject, seller = await identity.account('seller@example.test')
    secret, factor = await identity.enabled(seller)
    proof = await identity.command(seller, 'prove', factor, proof=totp(secret, identity.now[0] // 30),
                                   current_password=PASSWORD, action='seller_payout', record_id='recipient-one',
                                   record_revision=2)
    assert proof.status_code == 200 and proof.json()['state'] == 'proved', proof.text
    body = {'operation_id': 'recipient-' + uuid4().hex, 'record_id': 'recipient-one', 'record_revision': 2,
            'proof_id': proof.json()['proof_id']}
    other_key, _ = keys()
    _, other_session = await identity.account('other@example.test')
    for headers in ({}, identity.signed(other_key), identity.signed(subject='catalog')):
        refused = await identity.client.post('/internal/v1/two-factor/consume', json=body, headers={**seller, **headers})
        assert refused.status_code == 403
    # Another person's session cannot spend it, nor can a change it was not issued for.
    assert (await identity.client.post('/internal/v1/two-factor/consume', json=body,
                                       headers={**other_session, **identity.signed()})).status_code == 403
    for wrong in ({'record_id': 'recipient-two'}, {'record_revision': 3}):
        refused = await identity.client.post('/internal/v1/two-factor/consume', headers={**seller, **identity.signed()},
                                             json={**body, 'operation_id': 'recipient-' + uuid4().hex, **wrong})
        assert refused.status_code == 403
    spent = await identity.client.post('/internal/v1/two-factor/consume', json=body, headers={**seller, **identity.signed()})
    assert spent.status_code == 200 and spent.json()['state'] == 'consumed', spent.text
    # The same consume again returns its receipt; a new one for the spent proof is refused.
    again = await identity.client.post('/internal/v1/two-factor/consume', json=body, headers={**seller, **identity.signed()})
    assert again.status_code == 200 and again.json()['state'] == 'consumed'
    refused = await identity.client.post('/internal/v1/two-factor/consume', headers={**seller, **identity.signed()},
                                         json={**body, 'operation_id': 'recipient-' + uuid4().hex})
    assert refused.status_code == 403
    # Until the proof's own five minutes end the receipt still answers; after that even the same consume is refused.
    assert 'proof_expires' not in spent.json() and 'expires' not in spent.json()
    for seconds, accepted in ((299, True), (1, False)):
        identity.now[0] += seconds
        late = await identity.client.post('/internal/v1/two-factor/consume', json=body, headers={**seller, **identity.signed()})
        assert (late.status_code == 200) is accepted, late.text
    assert late.json()['error']['code'] == 'expired'


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_without_its_key_the_module_is_unavailable(identity, monkeypatch):
    _, seller = await identity.account('seller@example.test')
    monkeypatch.delenv('BT_TWO_FACTOR_KEY')
    for response in (await identity.client.get('/v1/two-factor', headers=seller),
                     await identity.command(seller, 'enroll', 0, current_password=PASSWORD)):
        assert response.status_code == 503 and response.json() == {'error': {'code': 'unavailable'}}


async def business_person(identity, email, organization, permissions):
    """A signed-in person who works for one business with the given permissions there."""
    subject, headers = await identity.account(email, role=None)
    await identity.app.state.pool.execute(
        'INSERT INTO identity_access_grants (id, subject_id, organization_id, role, permissions) '
        "VALUES ($1, $2, $3, 'business_staff', $4)", uuid4(), subject, organization, permissions)
    return subject, headers


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_only_the_business_owner_gets_and_spends_a_business_payout_proof(identity):
    business, other = uuid4(), uuid4()
    _, owner = await business_person(identity, 'owner@example.test', business, ['business.staff.manage'])
    secret, factor = await identity.enabled(owner)
    code = totp(secret, identity.now[0] // 30)
    # The owner's proof is for their own business only, and only for its payout account.
    for scope in ({'action': 'business_payout', 'organization_id': str(other)},
                  {'action': 'seller_payout', 'organization_id': str(business)},
                  {'action': 'seller_payout'}, {'action': 'business_payout'}):
        refused = await identity.command(owner, 'prove', factor, proof=code, current_password=PASSWORD,
                                         record_id='business-recipient', record_revision=0, **scope)
        assert refused.status_code == 403 and refused.json() == {'error': {'code': 'denied'}}, scope
    proof = await identity.command(owner, 'prove', factor, proof=code, current_password=PASSWORD,
                                   action='business_payout', organization_id=str(business),
                                   record_id='business-recipient', record_revision=0)
    assert proof.status_code == 200 and proof.json()['state'] == 'proved', proof.text
    body = {'operation_id': 'recipient-' + uuid4().hex, 'record_id': 'business-recipient', 'record_revision': 0,
            'proof_id': proof.json()['proof_id']}
    signed = {**owner, **identity.signed()}
    # Spent only for the business it was issued for: not as a private payout, not for another business.
    for wrong in ({}, {'organization_id': str(other)}):
        refused = await identity.client.post('/internal/v1/two-factor/consume', headers=signed,
                                             json={**body, 'operation_id': 'recipient-' + uuid4().hex, **wrong})
        assert refused.status_code == 403, wrong
    spent = await identity.client.post('/internal/v1/two-factor/consume', headers=signed,
                                       json={**body, 'organization_id': str(business)})
    assert spent.status_code == 200 and spent.json()['state'] == 'consumed', spent.text


@pytest.mark.asyncio
@pytest.mark.parametrize('database_access', ['core-only'], indirect=True)
async def test_business_staff_without_the_owner_permission_get_no_payout_proof(identity):
    business = uuid4()
    _, staff = await business_person(identity, 'staff@example.test', business,
                                     ['business.stock.write', 'business.records.read'])
    secret, factor = await identity.enabled(staff)
    refused = await identity.command(staff, 'prove', factor, proof=totp(secret, identity.now[0] // 30),
                                     current_password=PASSWORD, action='business_payout',
                                     organization_id=str(business), record_id='business-recipient',
                                     record_revision=0)
    assert refused.status_code == 403 and refused.json() == {'error': {'code': 'denied'}}
    # A revoked owner grant is no longer the owner.
    _, former = await business_person(identity, 'former@example.test', business, ['business.staff.manage'])
    await identity.app.state.pool.execute(
        "UPDATE identity_access_grants SET revoked_at=now() WHERE organization_id=$1 AND 'business.staff.manage'=ANY(permissions)",
        business)
    secret, factor = await identity.enabled(former)
    refused = await identity.command(former, 'prove', factor, proof=totp(secret, identity.now[0] // 30),
                                     current_password=PASSWORD, action='business_payout',
                                     organization_id=str(business), record_id='business-recipient',
                                     record_revision=0)
    assert refused.status_code == 403
