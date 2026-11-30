"""The sample passport, read and checked through Trust's own routes on a real database."""
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from bt_contracts.trust.passports.v1 import SAMPLE_ISSUER_ID
from bt_runtime.app.settings import Settings
from bt_runtime.modules import discover
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from service_app import main as trust

pytest_plugins = ['bt_runtime.testing']
MODULE = Path(__file__).resolve().parents[1]
SETTING = 'BT_PASSPORT_PRIVATE_KEY'


class Quiet:
    """The service's background loops are not part of these requests."""

    def __init__(self, app, workers):
        pass

    def start(self):
        pass

    async def close(self):
        pass


def pem():
    return Ed25519PrivateKey.generate().private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()


@pytest.fixture
def passports_only(monkeypatch):
    # The shared database fixture migrates BT_MODULES_PATH: give it the one module the app loads.
    monkeypatch.setenv('BT_MODULES_PATH', str(MODULE))


@pytest_asyncio.fixture
async def service(passports_only, database_url, monkeypatch):
    monkeypatch.setitem(trust._create_app.__globals__, 'LoopSupervisor', Quiet)
    monkeypatch.delenv(SETTING, raising=False)
    settings = Settings(database_url=database_url, service_name='trust', modules_path=MODULE,
                        service_auth_public_key='')
    app = trust.create_app(settings)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield client, settings


def sample():
    return discover(MODULE)[0].load('fixtures.py:seed')


async def watches(client, *ids):
    return await client.get('/v1/passports/watches', params={'ids': ','.join(map(str, ids))})


@pytest.mark.asyncio
async def test_without_the_signing_key_only_the_passport_routes_are_unavailable(service, monkeypatch):
    client, settings = service
    for value in (None, 'not a key'):
        if value:
            monkeypatch.setenv(SETTING, value)
        assert (await watches(client, uuid4())).status_code == 503
        assert (await client.get(f'/public/v1/passports/{uuid4()}')).status_code == 503
        assert (await client.post('/public/v1/passports/verify', json={})).status_code == 503
    assert (await client.get('/health/ready')).status_code == 200
    monkeypatch.setenv('BT_SAMPLE_LISTING_ID', str(uuid4()))
    monkeypatch.delenv(SETTING, raising=False)
    monkeypatch.setenv('BT_ENVIRONMENT', 'demo')
    with pytest.raises(RuntimeError, match=SETTING):
        await sample()(settings)
    monkeypatch.setenv(SETTING, pem())
    for other in (None, 'local', 'production'):
        if other:
            monkeypatch.setenv('BT_ENVIRONMENT', other)
        else:
            monkeypatch.delenv('BT_ENVIRONMENT')
        with pytest.raises(RuntimeError, match='demo only'):
            await sample()(settings)
    assert (await watches(client, uuid4())).json() == {'items': []}


@pytest.mark.asyncio
async def test_one_sample_passport_is_marked_checks_and_survives_a_key_change(service, monkeypatch):
    client, settings = service
    watch, other = uuid4(), uuid4()
    # A one-line value with literal \n is accepted too.
    monkeypatch.setenv(SETTING, pem().replace('\n', '\\n'))
    empty = await watches(client, watch, other)
    assert empty.status_code == 200 and empty.json() == {'items': []}

    monkeypatch.setenv('BT_SAMPLE_LISTING_ID', str(watch))
    monkeypatch.setenv('BT_ENVIRONMENT', 'demo')
    await sample()(settings)
    await sample()(settings)
    items = (await watches(client, watch, other)).json()['items']
    assert [(item['watch_id'], item['sample']) for item in items] == [(str(watch), True)]
    passport = items[0]['passport_id']

    read = await client.get(f'/public/v1/passports/{passport}')
    assert read.status_code == 200, read.text
    document = read.json()
    assert document['summary']['issuer_id'] == str(SAMPLE_ISSUER_ID)
    assert set(document) == {'summary', 'key_id', 'signature'}
    checked = await client.post('/public/v1/passports/verify', json=document)
    assert checked.status_code == 200 and checked.json() == document
    changed = {**document, 'summary': {**document['summary'], 'inspected_revision': 2}}
    assert (await client.post('/public/v1/passports/verify', json=changed)).status_code == 422
    assert (await client.get(f'/public/v1/passports/{passport}?owner=1')).status_code == 403
    assert (await client.get(f'/public/v1/passports/{uuid4()}')).status_code == 404

    monkeypatch.setenv(SETTING, pem())
    assert (await client.get(f'/public/v1/passports/{passport}')).json() == document
    assert (await client.post('/public/v1/passports/verify', json=document)).status_code == 200

    monkeypatch.setenv('BT_SAMPLE_LISTING_ID', str(other))
    with pytest.raises(RuntimeError, match='another watch'):
        await sample()(settings)
    assert [item['watch_id'] for item in (await watches(client, watch, other)).json()['items']] == [str(watch)]


@pytest.mark.asyncio
async def test_the_watch_list_is_bounded_and_takes_only_identifiers(service, monkeypatch):
    client, _ = service
    monkeypatch.setenv(SETTING, pem())
    assert (await watches(client)).status_code == 422
    assert (await watches(client, 'nothing')).status_code == 422
    assert (await watches(client, *(uuid4() for _ in range(51)))).status_code == 422
    assert (await watches(client, *(uuid4() for _ in range(50)))).status_code == 200
