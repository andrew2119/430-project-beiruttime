"""A signed-in member asks for deletion, takes it back and downloads their own identity records.

Runs the composed identity application against its own database.
"""
import json

import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient

from bt_runtime.app.settings import Settings
from service_app.main import create_app

pytest_plugins = ['bt_runtime.testing']

ORIGIN = 'http://localhost:3000'
PASSWORD = 'A-long-sample-passphrase!'


@pytest.fixture
def public_key(monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv('BT_AUTH_PRIVATE_KEY', key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    monkeypatch.setenv('BT_LOCAL_HTTP', '1')
    monkeypatch.setenv('BT_WEB_ORIGIN', ORIGIN)
    monkeypatch.delenv('BT_ALLOWED_WEB_ORIGINS', raising=False)
    monkeypatch.delenv('BT_EVENT_PRIVATE_KEY', raising=False)
    return key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


@pytest_asyncio.fixture
async def application(database_url, public_key):
    def build():
        return create_app(Settings(database_url=database_url, service_name='identity', auth_public_key=public_key))
    return build


def client_for(app):
    return AsyncClient(transport=ASGITransport(app=app), base_url=ORIGIN, headers={'Origin': ORIGIN})


async def register(client, name):
    registered = await client.post('/v1/accounts/register', headers={'Idempotency-Key': 'data-' + name}, json={
        'email': name + '@example.test', 'password': PASSWORD, 'display_name': 'Sample ' + name})
    assert registered.status_code == 201, registered.text
    return registered.json()['account']['id'], {'Authorization': 'Bearer ' + registered.json()['access_token']}


@pytest.mark.asyncio
async def test_member_asks_for_deletion_and_takes_it_back(application):
    app = application()
    async with app.router.lifespan_context(app), client_for(app) as client:
        member, auth = await register(client, 'leaving')
        _, other = await register(client, 'staying')

        async def deletion(action, password=PASSWORD, headers=None):
            return await client.post('/v1/data-requests/deletion', headers={**auth, **(headers or {})},
                                     json={'action': action, 'password': password})

        none = {'schema_version': 1, 'state': 'none', 'requested_at': None}
        guest = await client.get('/v1/data-requests')
        assert guest.status_code == 401
        start = await client.get('/v1/data-requests', headers=auth)
        assert start.json() == none and start.headers['cache-control'] == 'no-store'

        wrong = await deletion('request', 'not-the-password')
        assert (wrong.status_code, wrong.json()['error']['code']) == (422, 'invalid_password')
        assert 'not-the-password' not in wrong.text
        elsewhere = await deletion('request', headers={'Origin': 'https://elsewhere.test'})
        assert elsewhere.status_code == 403
        assert (await client.get('/v1/data-requests', headers=auth)).json() == none

        asked = await deletion('request')
        assert asked.status_code == 200, asked.text
        assert asked.json()['state'] == 'requested' and asked.json()['requested_at']
        # Asking again keeps the first date and writes nothing more.
        assert (await deletion('request')).json() == asked.json()
        assert (await client.get('/v1/data-requests', headers=other)).json() == none

        withdrawn = await deletion('withdraw')
        assert withdrawn.json() == none
        assert (await deletion('withdraw')).json() == none
        again = await deletion('request')
        assert again.json()['state'] == 'requested' and again.json()['requested_at'] > asked.json()['requested_at']

        async with app.state.pool.acquire() as tx:
            actions = [row['action'] for row in await tx.fetch(
                "SELECT action FROM identity_security_audit WHERE action LIKE 'data-deletion.%' "
                "ORDER BY occurred_at")]
            kept = await tx.fetchrow('SELECT status,email FROM identity_accounts WHERE id=$1::uuid', member)
        assert actions == ['data-deletion.requested', 'data-deletion.withdrawn', 'data-deletion.requested']
        # Nothing is erased by the request: the account still works.
        assert dict(kept) == {'status': 'active', 'email': 'leaving@example.test'}

    restarted = application()
    async with restarted.router.lifespan_context(restarted), client_for(restarted) as client:
        assert (await client.get('/v1/data-requests', headers=auth)).json() == again.json()
        async with restarted.state.pool.acquire() as tx:
            await tx.execute('UPDATE identity_sessions SET revoked_at=now()')
        ended = await client.get('/v1/data-requests', headers=auth)
        assert ended.status_code == 401


@pytest.mark.asyncio
async def test_export_holds_only_the_members_own_records(application):
    app = application()
    async with app.router.lifespan_context(app), client_for(app) as client:
        member, auth = await register(client, 'keeper')
        other, _ = await register(client, 'neighbour')

        async def export(password=PASSWORD, headers=None):
            return await client.post('/v1/data-requests/export', headers={**auth, **(headers or {})},
                                     json={'password': password})

        # Someone else acting on this account stays out of the member's copy.
        async with app.state.pool.acquire() as tx:
            await tx.execute('''INSERT INTO identity_security_audit
                VALUES(gen_random_uuid(),$1::uuid,$2::uuid,'sample.by-another','accepted','sample',now())''',
                             other, member)

        wrong = await export('not-the-password')
        assert (wrong.status_code, wrong.json()['error']['code']) == (422, 'invalid_password')
        assert (await export(headers={'Origin': 'https://elsewhere.test'})).status_code == 403

        answered = await export()
        assert answered.status_code == 200, answered.text
        assert answered.headers['cache-control'] == 'no-store'
        document = answered.json()
        assert document['account']['id'] == member
        assert document['account']['email'] == 'keeper@example.test'
        assert document['contacts'] is None and document['seller_application'] is None
        assert len(document['sessions']['items']) == 1 and document['sessions']['truncated'] is False
        assert document['deletion']['state'] == 'none'
        text = json.dumps(document)
        for absent in (other, 'neighbour@example.test', PASSWORD, 'password_hash', 'scrypt', 'request_id',
                       'sample.by-another'):
            assert absent not in text

        async with app.state.pool.acquire() as tx:
            await tx.execute('''INSERT INTO identity_security_audit
                SELECT gen_random_uuid(),$1::uuid,$1::uuid,'sample.entry','accepted','sample',now()
                FROM generate_series(1,205)''', member)
        full = (await export()).json()['security_history']
        assert len(full['items']) == 200 and full['truncated'] is True


@pytest.mark.asyncio
async def test_password_checks_share_one_limit(application):
    app = application()
    async with app.router.lifespan_context(app), client_for(app) as client:
        _, auth = await register(client, 'guessing')
        answers = []
        for _ in range(11):
            answer = await client.post('/v1/data-requests/export', headers=auth, json={'password': 'not-the-password'})
            answers.append(answer.status_code)
        assert answers == [422] * 10 + [429]
        right = await client.post('/v1/data-requests/deletion', headers=auth,
                                  json={'action': 'request', 'password': PASSWORD})
        assert right.status_code == 429


@pytest.mark.asyncio
async def test_password_checks_add_nothing_to_the_address_limit(application):
    app = application()
    async with app.router.lifespan_context(app), client_for(app) as client:
        _, auth = await register(client, 'sharing')

        async def counts():
            async with app.state.pool.acquire() as tx:
                rows = await tx.fetch('SELECT scope,attempts FROM identity_auth_limits')
            return {row['scope']: row['attempts'] for row in rows}

        before = await counts()
        export = await client.post('/v1/data-requests/export', headers=auth, json={'password': PASSWORD})
        assert export.status_code == 200, export.text
        for action in ('request', 'withdraw'):
            changed = await client.post('/v1/data-requests/deletion', headers=auth,
                                        json={'action': action, 'password': PASSWORD})
            assert changed.status_code == 200, changed.text
        after = await counts()
        # Only the account's own count moves: an address count would be a second row.
        assert [attempts for scope, attempts in after.items() if before.get(scope) != attempts] == [3]
