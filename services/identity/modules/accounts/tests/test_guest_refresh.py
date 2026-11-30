"""A visitor with no session asks to restore one on every page; that is not an error.

A refresh without the session cookie answers 204 with no body and sets no cookie, so a
guest's browser logs nothing. A refresh with a cookie keeps its answers: 200 and a new cookie
for a live session, 401 for a dead or unknown one.

Runs the composed identity application against its own database.
"""
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient

from bt_runtime.app.settings import Settings
from service_app.main import create_app

pytest_plugins = ['bt_runtime.testing']

ORIGIN = 'http://localhost:3000'


@pytest.fixture
def public_key(monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv('BT_AUTH_PRIVATE_KEY', key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    monkeypatch.setenv('BT_LOCAL_HTTP', '1')
    monkeypatch.setenv('BT_WEB_ORIGIN', ORIGIN)
    monkeypatch.delenv('BT_ALLOWED_WEB_ORIGINS', raising=False)
    monkeypatch.delenv('BT_EVENT_PRIVATE_KEY', raising=False)
    monkeypatch.delenv('RAILWAY_ENVIRONMENT_ID', raising=False)
    return key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


@pytest_asyncio.fixture
async def client(database_url, public_key):
    app = create_app(Settings(database_url=database_url, service_name='identity', auth_public_key=public_key))
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url=ORIGIN, headers={'Origin': ORIGIN}) as http:
            yield http


@pytest.mark.asyncio
async def test_guest_without_a_session_cookie_gets_no_content(client):
    response = await client.post('/v1/accounts/refresh')
    assert response.status_code == 204
    assert response.content == b''
    assert 'set-cookie' not in response.headers


@pytest.mark.asyncio
async def test_unknown_session_cookie_is_still_refused(client):
    response = await client.post('/v1/accounts/refresh', headers={'Cookie': 'bt_refresh=' + 'x' * 64})
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_signed_in_refresh_is_unchanged(client):
    registered = await client.post('/v1/accounts/register', headers={'Idempotency-Key': 'guest-refresh-sample'},
                                   json={'email': 'guest-refresh@example.test', 'password': 'A-long-sample-passphrase!',
                                         'display_name': 'Sample'})
    assert registered.status_code in (200, 201)
    held = client.cookies.get('bt_refresh')
    refreshed = await client.post('/v1/accounts/refresh')
    assert refreshed.status_code == 200
    assert refreshed.json()['access_token']
    assert client.cookies.get('bt_refresh') and client.cookies.get('bt_refresh') != held
