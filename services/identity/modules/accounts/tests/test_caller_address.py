"""Identity counts attempts against the browser caller that the website names.

Runs the composed identity application against its own database.
"""
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient

from bt_runtime.app.settings import Settings
from service_app.caller_address import CallerAddress
from service_app.main import create_app

pytest_plugins = ['bt_runtime.testing']

ORIGIN = 'http://localhost:3000'
EDGE = 'sample-environment'
# The website's address on the private network.
WEBSITE = '10.128.4.9'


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
async def application(database_url, public_key, monkeypatch):
    monkeypatch.setenv('RAILWAY_ENVIRONMENT_ID', EDGE)
    app = create_app(Settings(database_url=database_url, service_name='identity', auth_public_key=public_key))
    async with app.router.lifespan_context(app):
        yield app


def client_for(app, peer=WEBSITE):
    return AsyncClient(transport=ASGITransport(app=app, client=(peer, 40000)), base_url=ORIGIN,
                       headers={'Origin': ORIGIN})


async def guess(client, email, caller):
    response = await client.post('/v1/accounts/login', headers={'X-BT-Caller-Address': caller},
                                 json={'email': email, 'password': 'incorrect'})
    return response.status_code


async def sixty_guesses(client, caller):
    # Six emails with ten guesses each stay inside every email's own limit.
    return [await guess(client, f'unknown-{turn // 10}@example.test', caller(turn)) for turn in range(60)]


@pytest.mark.asyncio
async def test_two_callers_named_by_the_website_have_separate_budgets(application):
    async with client_for(application) as client:
        assert await sixty_guesses(client, lambda _: '203.0.113.7') == [401] * 60
        assert await guess(client, 'unknown-next@example.test', '203.0.113.7') == 429
        assert await guess(client, 'unknown-next@example.test', '203.0.113.8') == 401


@pytest.mark.asyncio
@pytest.mark.parametrize('peer,edge', [
    ('198.51.100.20', EDGE),  # a connection from outside the private network
    ('127.0.0.1', EDGE),  # a direct connection from the same machine
    (WEBSITE, ''),  # anywhere without Railway's edge
])
async def test_a_name_identity_cannot_trust_opens_no_new_budget(application, monkeypatch, peer, edge):
    monkeypatch.setenv('RAILWAY_ENVIRONMENT_ID', edge)
    async with client_for(application, peer) as client:
        # A new name on every guess does not open a new budget.
        assert await sixty_guesses(client, lambda turn: f'203.0.113.{turn}') == [401] * 60
        assert await guess(client, 'unknown-next@example.test', '203.0.113.200') == 429


@pytest.mark.asyncio
@pytest.mark.parametrize('peer,named,counted', [
    (WEBSITE, ['203.0.113.7'], '203.0.113.7'),
    ('fd12:ed84:1a2b::35', ['2001:db8:1:2:3:4:5:6'], '2001:db8:1:2::'),
    ('::ffff:10.0.0.5', ['::ffff:203.0.113.7'], '203.0.113.7'),
    (WEBSITE, ['not-an-address'], WEBSITE),
    (WEBSITE, ['203.0.113.7', '203.0.113.8'], WEBSITE),
    (WEBSITE, [], WEBSITE),
    ('100.64.0.3', ['203.0.113.7'], '100.64.0.3'),
    ('127.0.0.1', ['203.0.113.7'], '127.0.0.1'),
    ('::1', ['203.0.113.7'], '::1'),
])
async def test_the_address_an_attempt_is_counted_against(monkeypatch, peer, named, counted):
    monkeypatch.setenv('RAILWAY_ENVIRONMENT_ID', EDGE)
    seen = {}

    async def app(scope, receive, send):
        seen['client'] = scope['client'][0]

    headers = [(b'x-bt-caller-address', value.encode()) for value in named]
    await CallerAddress(app)({'type': 'http', 'client': (peer, 40000), 'headers': headers}, None, None)
    assert seen['client'] == counted
