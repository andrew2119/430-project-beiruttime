"""A business payout proof: issued and spent only for an owner of that same business."""
import base64
import hashlib
import hmac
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
IDENTITY = Path(__file__).resolve().parents[3]
ORIGIN = 'http://127.0.0.1:3111'
PASSWORD = 'harbour lantern quiet morning'
if str(IDENTITY / 'runtime') not in sys.path:
    sys.path.append(str(IDENTITY / 'runtime'))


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
