"""The device notification module on the service's own PostgreSQL, as the host mounts it."""
import asyncio
import base64
import json
from uuid import UUID, uuid4

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from bt_contracts.comms.browser_push.models import Command
from bt_runtime.app.settings import Settings
from bt_runtime.principal import CurrentPrincipal
from service_app import database
from service_app.discovery import runtime_discover

KEY = b'k' * 32
ADVISORY = ("SELECT count(*) FROM pg_locks WHERE locktype='advisory' "
            "AND database=(SELECT oid FROM pg_database WHERE datname=current_database())")


def module():
    found = [item for item in runtime_discover(Settings().modules_path) if item.id == 'L20.browser-push']
    assert len(found) == 1
    return found[0]


def command(**changes):
    values = {'schema_version': 'browser-push.v1', 'operation_id': str(uuid4()),
              'device_id': '10000000-0000-4000-8000-000000000001', 'expected_revision': 0,
              'action': 'opt_in', 'permission': 'granted',
              'subscription': {'endpoint': 'https://fcm.googleapis.com/fcm/send/device',
                               'p256dh': 'a' * 87, 'auth': 'b' * 22}}
    values.update(changes)
    return Command.model_validate(values)


@pytest.fixture
async def push(database_url, monkeypatch):
    monkeypatch.setenv('BT_PUSH_SEALING_KEY', base64.urlsafe_b64encode(KEY).decode().rstrip('='))
    loaded = module()
    pool = await database.create_pool(database_url)
    service = loaded.load('service.py:BrowserPush')
    identity = loaded.load('service.py:Identity')
    current = {'value': identity('buyer-one', 'session-one', 1)}

    async def who(_):
        return current['value']

    async def no_notice(_identity, _notice):
        return None

    async def no_delivery(*_):
        return 'pending'

    push = service(loaded.load('postgres.py:PostgresStore')(), who, no_notice, no_delivery,
                   loaded.load('mount.py:allowed_endpoint'), loaded.load('mount.py:protect'),
                   loaded.load('mount.py:reveal'))
    try:
        yield push, current, identity, pool, loaded
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_device_lifecycle_on_postgres(push):
    push, current, identity, pool, loaded = push
    loaded.load('postgres.py:CURRENT_POOL').set(pool)
    capability = 'c' * 64
    first = command()
    result = await push.command('credential', capability, first)
    assert result['state'] == 'active' and result['revision'] == 1
    # An exact retry answers from the durable receipt.
    assert await push.command('credential', capability, first) == result
    assert await push.lookup('credential', first.operation_id) == result
    assert await push.device('credential', capability, first.device_id) == {'state': 'active', 'revision': 1}
    async with pool.acquire() as connection:
        sealed = await connection.fetchval('SELECT subscription FROM l20_push_devices')
        # The column holds an authenticated envelope under the host key, not a reversible encoding.
        assert sealed.startswith('v1.')
        raw = base64.urlsafe_b64decode(sealed[3:])
        opened = json.loads(AESGCM(KEY).decrypt(raw[:12], raw[12:], b'l20-push-subscription'))
        assert opened == {'endpoint': 'https://fcm.googleapis.com/fcm/send/device', 'p256dh': 'a' * 87, 'auth': 'b' * 22}
        # A tampered envelope is refused at the module's own boundary, never returned or leaked.
        tampered = 'v1.' + base64.urlsafe_b64encode(raw[:-1] + bytes([raw[-1] ^ 1])).decode()
        with pytest.raises(Exception) as refused:
            loaded.load('mount.py:reveal')(tampered)
        assert refused.value.code == 'unavailable'
        # No advisory lock outlives its session.
        assert await connection.fetchval(ADVISORY) == 0
    await push.revoke_session('buyer-one', 'session-one')
    assert await push.device('credential', capability, first.device_id) == {'state': 'revoked', 'revision': 2}
    Conflict, Denied = loaded.load('service.py:Conflict'), loaded.load('service.py:Denied')
    with pytest.raises(Denied):
        await push.command('credential', capability, command(expected_revision=2, action='rebind'))
    current['value'] = identity('buyer-one', 'session-two', 1)
    with pytest.raises(Denied):
        await push.command('credential', 'd' * 64, command(expected_revision=2, action='rebind'))
    rebound = await push.command('credential', capability, command(expected_revision=2, action='rebind'))
    assert rebound['revision'] == 3
    with pytest.raises(Conflict):
        await push.command('credential', capability, command(expected_revision=2, action='revoke', subscription=None))


@pytest.mark.asyncio
async def test_racing_first_commands_bind_one_device_once(push):
    push, _current, _identity, pool, loaded = push
    loaded.load('postgres.py:CURRENT_POOL').set(pool)
    Conflict = loaded.load('service.py:Conflict')
    outcomes = await asyncio.gather(*(push.command('credential', 'c' * 64, command()) for _ in range(4)),
                                    return_exceptions=True)
    assert sum(isinstance(item, dict) for item in outcomes) == 1
    assert all(isinstance(item, dict) or isinstance(item, Conflict) for item in outcomes)
    async with pool.acquire() as connection:
        assert await connection.fetchval('SELECT count(*) FROM l20_push_receipts') == 1
        assert await connection.fetchval(ADVISORY) == 0


@pytest.mark.asyncio
async def test_host_refuses_foreign_endpoints_and_keeps_grants_stable(push):
    _push, _current, _identity, _pool, loaded = push
    allowed = loaded.load('mount.py:allowed_endpoint')
    assert allowed('https://fcm.googleapis.com/fcm/send/x')
    assert allowed('https://wns2-par02p.notify.windows.com/w/?token=x')
    for endpoint in ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://evil.example/x',
                     'https://fcm.googleapis.com.evil.example/x', 'https://user@fcm.googleapis.com/x']:
        assert not allowed(endpoint)
    revision = loaded.load('mount.py:access_revision')
    actor = {'subject_id': str(UUID(int=1)), 'session_id': 'session-one'}
    one = CurrentPrincipal.model_validate({'actor': actor, 'roles': ['buyer', 'private_seller'], 'permissions': []})
    same = CurrentPrincipal.model_validate({'actor': actor, 'roles': ['private_seller', 'buyer'], 'permissions': []})
    other = CurrentPrincipal.model_validate({'actor': actor, 'roles': ['buyer'], 'permissions': []})
    assert revision(one) == revision(same) != revision(other)
    assert 0 <= revision(one) < 2 ** 31
