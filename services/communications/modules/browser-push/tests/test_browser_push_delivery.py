"""Device alerts leaving for real: the Web Push sender, Identity admission, the Inbox read and the schedule."""
import asyncio
import base64
import json
import logging
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from bt_bulkheads import DependencyClient
from bt_contracts.comms.browser_push.models import Command
from bt_runtime.app.settings import Settings
from service_app import database
from service_app.discovery import runtime_discover

ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-secret-path'
DEVICE = '10000000-0000-4000-8000-000000000001'
NOW = datetime(2026, 11, 30, 10, tzinfo=timezone.utc)


def module():
    [found] = [item for item in runtime_discover(Settings().modules_path) if item.id == 'L20.browser-push']
    return found


def b64(value):
    return base64.urlsafe_b64encode(value).rstrip(b'=').decode()


def point(key):
    return key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def key_pair():
    key = ec.generate_private_key(ec.SECP256R1())
    return key, {'BT_PUSH_VAPID_PRIVATE_KEY': b64(key.private_numbers().private_value.to_bytes(32, 'big')),
                 'BT_PUSH_APPLICATION_SERVER_KEY': b64(point(key))}


def open_record(receiver, auth, body):
    """The browser's side of aes128gcm: what a subscribed device would read."""
    salt, size, length = body[:16], int.from_bytes(body[16:20], 'big'), body[20]
    sender = body[21:21 + length]
    assert size == 4096 and length == 65
    shared = receiver.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), sender))
    material = HKDF(hashes.SHA256(), 32, auth, b'WebPush: info\x00' + point(receiver) + sender).derive(shared)
    key = HKDF(hashes.SHA256(), 16, salt, b'Content-Encoding: aes128gcm\x00').derive(material)
    nonce = HKDF(hashes.SHA256(), 12, salt, b'Content-Encoding: nonce\x00').derive(material)
    plain = AESGCM(key).decrypt(nonce, body[21 + length:], None)
    assert plain.endswith(b'\x02')
    return json.loads(plain[:-1])


class Provider:
    """A push service: answers each request in turn and keeps what it received."""

    def __init__(self, *answers):
        self.answers, self.requests = list(answers), []

    def __call__(self, request):
        self.requests.append(request)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return httpx.Response(answer)


class Scene:
    def __init__(self, tmp_path, provider):
        loaded = module()
        self.loaded, self.provider = loaded, provider
        self.vapid, environ = key_pair()
        self.receiver, self.auth = ec.generate_private_key(ec.SECP256R1()), b'\x07' * 16
        self.sender = loaded.load('webpush.py:WebPush').from_environment(
            loaded.load('mount.py:allowed_endpoint'), loaded.load('mount.py:push_host'),
            environ=environ, transport=httpx.MockTransport(provider))
        assert self.sender is not None
        self.identity = loaded.load('service.py:Identity')('buyer-one', 'session-one', 1)
        self.access = True
        self.notice = {'schema_version': 'browser-push.inbox.v1', 'recipient_id': 'buyer-one', 'available': True,
                       'kind': 'outbid', 'expires_at': (NOW + timedelta(minutes=30)).isoformat()}
        self.store = loaded.load('service.py:Store')(str(tmp_path / 'push.db'))

        async def who(_):
            return self.identity if self.access else None

        async def inbox(_identity, _notice):
            return self.notice

        self.push = loaded.load('service.py:BrowserPush')(
            self.store, who, inbox, self.sender, loaded.load('mount.py:allowed_endpoint'),
            lambda value: 'sealed:' + value, lambda value: value.removeprefix('sealed:'))
        self.notice_id = str(uuid4())

    async def bind(self):
        body = Command.model_validate({
            'schema_version': 'browser-push.v1', 'operation_id': str(uuid4()), 'device_id': DEVICE,
            'expected_revision': 0, 'action': 'opt_in', 'permission': 'granted',
            'subscription': {'endpoint': ENDPOINT, 'p256dh': b64(point(self.receiver)), 'auth': b64(self.auth)}})
        return await self.push.command('credential', 'c' * 64, body)

    async def dispatch(self):
        return await self.push.dispatch('credential', self.notice_id, DEVICE, NOW)

    async def device(self):
        return await self.push.device('credential', 'c' * 64, DEVICE)


@pytest.fixture
def scene(tmp_path):
    made = []

    def build(*answers):
        made.append(Scene(tmp_path, Provider(*answers)))
        return made[-1]
    yield build
    for item in made:
        item.store.close()


@pytest.mark.asyncio
async def test_sent(scene, caplog):
    caplog.set_level(logging.DEBUG)
    s = scene(201)
    receipt = await s.bind()
    assert await s.dispatch() == 'sent'
    [request] = s.provider.requests
    assert str(request.url) == ENDPOINT and request.method == 'POST'
    assert request.headers['content-encoding'] == 'aes128gcm' and request.headers['ttl'] == '1800'
    # The device reads the generic notice and nothing more.
    assert open_record(s.receiver, s.auth, request.content) == {'schema_version': 'browser-push.v1', 'kind': 'notice'}
    scheme, _, fields = request.headers['authorization'].partition(' ')
    values = dict(item.split('=', 1) for item in fields.split(', '))
    assert scheme == 'vapid' and values['k'] == b64(point(s.vapid))
    claims = jwt.decode(values['t'], s.vapid.public_key(), algorithms=['ES256'], audience='https://fcm.googleapis.com')
    assert claims['sub'].startswith('https://')
    # Sent once is sent: the same notice never reaches this binding twice.
    assert await s.dispatch() == 'sent' and len(s.provider.requests) == 1
    # Neither the address nor the device keys reach a receipt or a log line.
    secrets = [ENDPOINT, 'device-secret-path', b64(point(s.receiver)), b64(s.auth)]
    for secret in secrets:
        assert secret not in json.dumps(receipt) and secret not in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize('answer', [404, 410])
async def test_gone(scene, answer):
    s = scene(answer)
    await s.bind()
    assert await s.dispatch() == 'failed'
    # A subscription the push service no longer knows ends this binding; the person enables again.
    assert await s.device() == {'state': 'revoked', 'revision': 2}
    with pytest.raises(s.loaded.load('service.py:Denied')):
        await s.dispatch()
    assert len(s.provider.requests) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('answer', [401, 403])
async def test_denied(scene, answer):
    s = scene(answer)
    await s.bind()
    assert await s.dispatch() == 'failed'
    assert await s.device() == {'state': 'revoked', 'revision': 2}
    with pytest.raises(s.loaded.load('service.py:Denied')):
        await s.dispatch()
    assert len(s.provider.requests) == 1


@pytest.mark.asyncio
async def test_retry_after_an_uncertain_answer(scene):
    s = scene(httpx.ConnectTimeout('no answer'), 503, 201)
    await s.bind()
    assert await s.dispatch() == 'pending'
    assert await s.dispatch() == 'pending'
    assert await s.dispatch() == 'sent'
    # Every attempt carries the same delivery topic, so the push service keeps one copy at most.
    topics = {request.headers['topic'] for request in s.provider.requests}
    assert len(s.provider.requests) == 3 and len(topics) == 1 and len(topics.pop()) <= 32
    assert await s.device() == {'state': 'active', 'revision': 1}


@pytest.mark.asyncio
async def test_retry_stops_after_three_attempts(scene):
    s = scene(503, 503, 503, 201)
    await s.bind()
    assert [await s.dispatch() for _ in range(4)] == ['pending'] * 4
    assert len(s.provider.requests) == 3


@pytest.mark.asyncio
async def test_revoked_access(scene, monkeypatch):
    service_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', service_key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    s = scene(201)
    asked = []
    actor, session = str(uuid4()), str(uuid4())
    principal = {'actor': {'subject_id': actor, 'session_id': session}, 'roles': ['buyer']}
    live = {'value': True}

    def identity(request):
        asked.append(request)
        return httpx.Response(200, json=principal) if live['value'] else httpx.Response(404)

    client = DependencyClient('identity', 'http://identity.test', transport=httpx.MockTransport(identity))
    loaded = s.loaded
    admission = loaded.load('mount.py:Admission')(client, actor, session)
    current = loaded.load('mount.py:current_identity')
    admitted = await current(admission)
    assert (admitted.actor, admitted.session, admitted.organization) == (actor, session, None)
    request = asked[-1]
    assert request.url.path == f'/internal/v1/push-admission/{actor}/{session}'
    claims = jwt.decode(request.headers['authorization'].removeprefix('Bearer '), service_key.public_key(),
                        algorithms=['RS256'], audience='identity')
    assert (claims['sub'], claims['type']) == ('communications', 'service')
    # The account signed out or lost its standing: Identity no longer admits the session.
    live['value'] = False
    assert await current(admission) is None
    await client.aclose()
    # With access gone the service refuses before any push request leaves.
    await s.bind()
    s.access = False
    with pytest.raises(loaded.load('service.py:Denied')):
        await s.dispatch()
    assert s.provider.requests == []


def test_missing_configuration_stays_off():
    loaded = module()
    WebPush = loaded.load('webpush.py:WebPush')
    allowed, hosts = loaded.load('mount.py:allowed_endpoint'), loaded.load('mount.py:push_host')
    _key, environ = key_pair()
    _other, foreign = key_pair()
    assert WebPush.from_environment(allowed, hosts, environ=environ) is not None
    for broken in ({}, {'BT_PUSH_APPLICATION_SERVER_KEY': environ['BT_PUSH_APPLICATION_SERVER_KEY']},
                   {'BT_PUSH_VAPID_PRIVATE_KEY': environ['BT_PUSH_VAPID_PRIVATE_KEY']},
                   {**environ, 'BT_PUSH_APPLICATION_SERVER_KEY': foreign['BT_PUSH_APPLICATION_SERVER_KEY']},
                   {**environ, 'BT_PUSH_VAPID_PRIVATE_KEY': 'not-a-key'}):
        assert WebPush.from_environment(allowed, hosts, environ=broken) is None
    # This process has no sending key, so the host composed no sender and the pass does nothing.
    assert loaded.load('mount.py:sender') is None
    seconds, work, _log = loaded.load('workers.py:delivery_pass')(None)
    assert seconds == 3600 and asyncio.run(work()) is None


@pytest.mark.asyncio
async def test_page_hears_whether_delivery_is_on():
    loaded = module()
    from fastapi import FastAPI
    build = loaded.load('routes.py:build_router')
    Identity = loaded.load('service.py:Identity')

    class Push:
        async def identity(self, _credential):
            return Identity('buyer-one', 'session-one', 1)

    async def credential(_request):
        return 'credential'

    async def capability(_request):
        return 'c' * 64

    answers = {}
    for delivery in (True, False):
        app = FastAPI()
        app.include_router(build(Push(), Command, credential, capability, 'public-key', delivery))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            answers[delivery] = (await client.get('/v1/browser-push/config')).json()
    assert answers == {True: {'application_server_key': 'public-key', 'delivery': 'on'},
                       False: {'application_server_key': 'public-key', 'delivery': 'off'}}


@pytest.mark.asyncio
async def test_only_the_four_kinds_qualify(database_url):
    loaded = module()
    pool = await database.create_pool(database_url)
    loaded.load('postgres.py:CURRENT_POOL').set(pool)
    person, stranger = uuid4(), uuid4()
    kinds = ['quote_ready', 'bid_accepted', 'outbid', 'reservation_ready', 'payment_required', 'case_update']
    notices = {kind: uuid4() for kind in kinds}
    cleared, theirs = uuid4(), uuid4()
    try:
        async with pool.acquire() as tx:
            for kind, notice in [*notices.items(), ('outbid', cleared), ('outbid', theirs)]:
                owner = stranger if notice == theirs else person
                await tx.execute('''INSERT INTO l07_notices(id,recipient_id,source,occurrence_id,kind,resource_id,
                    resource_owner_id,resource_revision,event_time,required,sample)
                    VALUES($1,$2,'test',$3,$4,$5,$2,1,now(),true,true)''', notice, owner, str(notice), kind, uuid4())
            await tx.execute('UPDATE l07_notices SET cleared_at=now() WHERE id=$1', cleared)
            await tx.execute('''INSERT INTO l20_push_devices(id,capability,actor,session,access_revision,revision,active,subscription)
                VALUES($1,'c',$2,'session-one',1,1,1,'v1.sealed')''', DEVICE, str(person))
        identity = loaded.load('service.py:Identity')(str(person), 'session-one', 1)
        read = loaded.load('mount.py:current_notice')
        seen = {kind: await read(identity, str(notice)) for kind, notice in notices.items()}
        # Outbid and payment required are Inbox's outbid and action-needed notices; Inbox has no win or
        # message notice yet, and every other kind stays in the inbox only.
        assert {kind: value and value['kind'] for kind, value in seen.items()} == {
            'quote_ready': None, 'bid_accepted': None, 'outbid': 'outbid', 'reservation_ready': None,
            'payment_required': 'action_needed', 'case_update': None}
        outbid = seen['outbid']
        assert outbid['schema_version'] == 'browser-push.inbox.v1' and outbid['available'] is True
        assert outbid['recipient_id'] == str(person) and datetime.fromisoformat(outbid['expires_at']).utcoffset() == timedelta(0)
        assert (await read(identity, str(cleared)))['available'] is False
        assert await read(identity, str(theirs)) is None

        # The schedule offers exactly those two to the bound device, and nothing for a cleared notice.
        offered = []

        class Push:
            async def dispatch(self, credential, notice, device, now):
                offered.append((credential.actor, credential.session, notice, device))
                return 'sent'

        schedule = loaded.load('workers.py:Schedule')(Push())
        app = SimpleNamespace(state=SimpleNamespace(pool=pool, identity=None))
        await schedule.once(app)
        assert sorted(offered) == sorted((str(person), 'session-one', str(notices[kind]), DEVICE)
                                         for kind in ('outbid', 'payment_required'))
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_refused_deliveries_never_hold_back_a_newer_alert(database_url):
    """More refused deliveries than one read takes must not keep a fresh outbid from being tried."""
    loaded = module()
    pool = await database.create_pool(database_url)
    loaded.load('postgres.py:CURRENT_POOL').set(pool)
    Denied = loaded.load('service.py:Denied')
    person = uuid4()
    stale = [uuid4() for _ in range(40)]
    fresh = uuid4()

    async def notice(tx, notice_id, minutes_ago):
        await tx.execute('''INSERT INTO l07_notices(id,recipient_id,source,occurrence_id,kind,resource_id,
            resource_owner_id,resource_revision,event_time,required,sample)
            VALUES($1,$2,'test',$3,'outbid',$4,$2,1,now(),true,true)''', notice_id, person, str(notice_id), uuid4())
        await tx.execute("UPDATE l07_notices SET received_at=now()-make_interval(mins=>$2) WHERE id=$1",
                         notice_id, minutes_ago)
    try:
        async with pool.acquire() as tx:
            for notice_id in stale:
                await notice(tx, notice_id, 20)
            await tx.execute('''INSERT INTO l20_push_devices(id,capability,actor,session,access_revision,revision,active,subscription)
                VALUES($1,'c',$2,'session-one',1,1,1,'v1.sealed')''', DEVICE, str(person))
        offered = []

        class Push:
            async def dispatch(self, _credential, notice_id, _device, _now):
                offered.append(notice_id)
                if notice_id != str(fresh):
                    raise Denied()
                return 'sent'

        schedule = loaded.load('workers.py:Schedule')(Push())
        app = SimpleNamespace(state=SimpleNamespace(pool=pool, identity=None))
        first = await schedule.once(app)
        assert len(first) == 32 and {state for _key, state in first} == {'refused'}
        second = await schedule.once(app)
        assert len(second) == 8 and {state for _key, state in second} == {'refused'}
        assert sorted(offered) == sorted(str(n) for n in stale)
        async with pool.acquire() as tx:
            await notice(tx, fresh, 0)
        # All forty stale deliveries are still within their window and still refused, yet the
        # fresh alert is read and sent on the very next pass.
        assert await schedule.once(app) == [((str(fresh), DEVICE, 1), 'sent')]
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_schedule_waits_after_an_uncertain_answer_and_drops_refusals():
    loaded = module()
    Schedule, Denied = loaded.load('workers.py:Schedule'), loaded.load('service.py:Denied')
    rows = [{'notice': 'n1', 'device': DEVICE, 'actor': 'a', 'session': 's', 'revision': 1},
            {'notice': 'n2', 'device': DEVICE, 'actor': 'a', 'session': 's', 'revision': 1}]

    class Pool:
        def acquire(self):
            pool = self

            class Held:
                async def __aenter__(self):
                    return pool

                async def __aexit__(self, *_):
                    return False
            return Held()

        async def fetch(self, *_):
            return rows

    calls = []

    class Push:
        async def dispatch(self, _credential, notice, _device, _now):
            calls.append(notice)
            if notice == 'n2':
                raise Denied()
            return 'pending'

    clock = {'now': 0.0}
    schedule = Schedule(Push(), clock=lambda: clock['now'])
    app = SimpleNamespace(state=SimpleNamespace(pool=Pool(), identity=None))
    assert [state for _key, state in await schedule.once(app, NOW)] == ['pending', 'refused']
    clock['now'] = 10
    assert await schedule.once(app, NOW) == []
    clock['now'] = 16
    assert [key[0] for key, _state in await schedule.once(app, NOW)] == ['n1']
    assert calls == ['n1', 'n2', 'n1']
