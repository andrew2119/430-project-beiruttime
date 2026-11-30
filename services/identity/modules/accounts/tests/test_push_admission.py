"""Communications asks for one session's current access before a device alert leaves; nobody else may ask."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import jwt
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

pytest_plugins = ['bt_runtime.testing']
MODULES = Path(__file__).resolve().parents[2]


@pytest_asyncio.fixture
async def scenario(database_url):
    app = create_app(Settings(database_url=database_url, service_name='identity',
                              modules_path=MODULES, service_auth_public_key=''))
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    app.state.settings.service_auth_public_key = private.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    app.state.pool = await db.create_pool(database_url)
    person, session = uuid4(), uuid4()
    async with app.state.pool.acquire() as tx:
        await tx.execute("INSERT INTO identity_accounts(id,email,display_name,password_hash) VALUES($1,'buyer@example.test','Test Buyer','test-password-hash')", person)
        await tx.execute("INSERT INTO identity_sessions(id,subject_id,expires_at) VALUES($1,$2,now()+interval '1 day')", session, person)
        await tx.execute("INSERT INTO identity_access_grants(id,subject_id,role,permissions) VALUES($1,$2,'private_seller',ARRAY['identity.listings.publish'])", uuid4(), person)

    def headers(subject='communications', kind='service', audience='identity'):
        now = datetime.now(timezone.utc)
        token = jwt.encode(dict(sub=subject, type=kind, iss='beirut-time-identity', aud=audience,
                                iat=now, exp=now + timedelta(minutes=1)), private, algorithm='RS256')
        return {'Authorization': 'Bearer ' + token}
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        yield app, client, person, session, headers
    await app.state.pool.close()


@pytest.mark.asyncio
async def test_push_admission_answers_only_while_the_session_is_live(scenario):
    app, client, person, session, headers = scenario
    path = f'/internal/v1/push-admission/{person}/{session}'
    answer = await client.get(path, headers=headers())
    assert answer.status_code == 200
    body = answer.json()
    assert body['actor']['subject_id'] == str(person) and body['actor']['session_id'] == str(session)
    assert body['actor']['organization_id'] is None and 'private_seller' in body['roles']
    assert 'identity.listings.publish' in body['permissions']
    # Another session of the same person, or a stranger's, is not admitted.
    assert (await client.get(f'/internal/v1/push-admission/{person}/{uuid4()}', headers=headers())).status_code == 404
    assert (await client.get(f'/internal/v1/push-admission/{uuid4()}/{session}', headers=headers())).status_code == 404
    # Signing out ends admission, as does a suspended account.
    async with app.state.pool.acquire() as tx:
        await tx.execute('UPDATE identity_sessions SET revoked_at=now() WHERE id=$1', session)
    assert (await client.get(path, headers=headers())).status_code == 404
    async with app.state.pool.acquire() as tx:
        await tx.execute('UPDATE identity_sessions SET revoked_at=NULL WHERE id=$1', session)
        await tx.execute("UPDATE identity_accounts SET status='suspended' WHERE id=$1", person)
    assert (await client.get(path, headers=headers())).status_code == 404


@pytest.mark.asyncio
async def test_push_admission_refuses_every_other_caller(scenario):
    _app, client, person, session, headers = scenario
    path = f'/internal/v1/push-admission/{person}/{session}'
    assert (await client.get(path)).status_code == 401
    assert (await client.get(path, headers=headers(subject='orders'))).status_code == 403
    assert (await client.get(path, headers=headers(kind='access'))).status_code == 403
    assert (await client.get(path, headers=headers(audience='communications'))).status_code == 401
