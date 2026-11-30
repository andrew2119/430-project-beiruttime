"""Census F40 regression: private messages and protected photos on the service database.

Before this module was registered nothing served `/v1/messages`, so no member could message anyone.
These proofs drive the real routes over PostgreSQL with only the catalog and orders peers faked.
"""
import io
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import pytest
from fastapi import FastAPI, Request
from bt_runtime.app import db
from bt_runtime.modules import Module

ROOT = Path(__file__).resolve().parent
ENTRY = Module('L22.messages', ROOT, ('routes.py:router',), (ROOT / 'migrations/L22_0001_messages.sql',), None, {}, {}, ())
router = ENTRY.load('routes.py:router')
routes = __import__(router.routes[0].endpoint.__module__, fromlist=['actor'])
CONTACT = __import__(routes.__package__ + '.domain', fromlist=['CONTACT']).CONTACT
LISTING, ORDER = str(uuid4()), str(uuid4())
# The seller sorts first, the order that once swapped the two roles.
SELLER, BUYER = sorted((str(uuid4()), str(uuid4())))
STRANGER = str(uuid4())
PHONE = 'Call me on +961 70 123 456 please'


class Peer:
    """Answers like a peer service; the bearer token stands for the signed-in person."""

    def __init__(self, answer):
        self.answer = answer

    async def request(self, method, path, headers=None, **_):
        who = (headers or {}).get('Authorization', '').partition(' ')[2]
        status, body = self.answer(path, who)
        return httpx.Response(status, json=body)


class World:
    def __init__(self):
        self.order = {'id': ORDER, 'watch_id': str(uuid4()), 'listing_id': LISTING, 'buyer_id': BUYER, 'seller_id': SELLER,
                      'organization_id': None, 'state': 'awaiting_payment', 'revision': 1}

    def catalog(self, path, who):
        if path == f'/v1/listings/{LISTING}/report-subject':
            return 200, {'id': LISTING, 'seller_id': SELLER, 'organization_id': None}
        if path == f'/v1/discovery/watches/{LISTING}':
            return 200, {'id': LISTING, 'title': 'Steel diver 1968', 'sale_state': 'available',
                         'seller': {'id': SELLER, 'display_name': 'Hamra Watch Room', 'kind': 'dealer'}}
        return 404, {}

    def orders(self, path, who):
        if path == f'/v1/orders/{ORDER}' and who in (BUYER, SELLER):
            return 200, {'order': dict(self.order), 'history': []}
        return 404, {}


@pytest.fixture
async def pool(database_url):
    created = await db.create_pool(database_url)
    yield created
    await created.close()


def service(pool, world):
    app = FastAPI()

    @app.middleware('http')
    async def request_id(request, call_next):
        request.state.request_id = 'request-' + uuid4().hex
        return await call_next(request)

    async def owner(request: Request):
        from types import SimpleNamespace
        return SimpleNamespace(subject_id=request.headers['Authorization'].partition(' ')[2], organization_id=None)

    app.include_router(router)
    app.dependency_overrides[routes.actor] = owner
    app.state.pool = pool
    app.state.l22_clients = {'catalog': Peer(world.catalog), 'orders': Peer(world.orders)}
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://communications.test')


def signed(person):
    return {'Authorization': 'Bearer ' + person}


async def say(http, person, thread, revision, text, operation=None):
    body = {'operation_id': operation or 'send-' + uuid4().hex, 'kind': 'send', 'body': text, 'expected_revision': revision,
            'source_revision': thread['source_revision'], 'quote_revision': None, 'policy_revision': 1}
    return await http.post(f"/v1/messages/threads/{thread['id']}/commands", json=body, headers=signed(person))


async def test_listing_conversation_is_private_masked_and_durable(pool, database_url, database_owner_url):
    world = World()
    async with service(pool, world) as http:
        opened = await http.post('/v1/messages/threads', json={'kind': 'listing', 'subject_id': LISTING}, headers=signed(BUYER))
        assert opened.status_code == 200, opened.text
        thread = opened.json()
        assert thread['id'] == f'l-{LISTING}-{BUYER}' and thread['paid_held'] is False
        assert thread['context'] == {'role': 'buyer', 'watch_title': 'Steel diver 1968', 'counterpart': 'Hamra Watch Room'}
        own = await http.post('/v1/messages/threads', json={'kind': 'listing', 'subject_id': LISTING}, headers=signed(SELLER))
        assert own.status_code == 409 and own.json()['code'] == 'own_listing'
        sent = await say(http, BUYER, thread, thread['revision'], PHONE)
        assert sent.status_code == 200, sent.text
        theirs = (await http.get(f"/v1/messages/threads/{thread['id']}", headers=signed(SELLER))).json()
        assert theirs['items'][0]['mine'] is False and '70 123' not in theirs['items'][0]['body'] and '•••' in theirs['items'][0]['body']
        assert theirs['thread']['context']['role'] == 'seller'
        mine = (await http.get(f"/v1/messages/threads/{thread['id']}", headers=signed(BUYER))).json()
        assert mine['items'][0] | {'sent_at': None} == {'sequence': 1, 'actor_id': BUYER, 'mine': True, 'body': PHONE, 'sent_at': None,
                                                          'preview': theirs['items'][0]['body'], 'correction_required': True, 'photo': None}
        assert (await http.get(f"/v1/messages/threads/{thread['id']}", headers=signed(STRANGER))).status_code == 403
        # Each side keeps its own role and can name the other, whichever id sorts first.
        for person, role, other in ((BUYER, 'buyer', SELLER), (SELLER, 'seller', BUYER)):
            seen = (await http.get(f"/v1/messages/threads/{thread['id']}/status", headers=signed(person))).json()
            assert seen['thread']['context']['role'] == role and seen['counterpart'] == other
        slashed = await say(http, BUYER, thread, seen['thread']['revision'], 'Or 03/123456')
        assert slashed.status_code == 200, slashed.text
        unreadable = await say(http, BUYER, thread, slashed.json()['revision'], 'broken\x00text')
        assert unreadable.status_code == 422
        shown = (await http.get(f"/v1/messages/threads/{thread['id']}", headers=signed(SELLER))).json()
        assert shown['items'][1]['body'] == 'Or •••'
        listed = (await http.get('/v1/messages/threads', headers=signed(SELLER))).json()
        assert [item['id'] for item in listed['items']] == [thread['id']] and listed['total'] == 1
        assert (await http.get('/v1/messages/threads', headers=signed(STRANGER))).json()['items'] == []
    # Rerunning the migration on a database that already holds conversations changes nothing.
    owner = await asyncpg.connect(database_owner_url)
    try:
        await owner.execute((ROOT / 'migrations/L22_0001_messages.sql').read_text())
    finally:
        await owner.close()
    restarted = await db.create_pool(database_url)
    try:
        async with service(restarted, world) as http:
            again = (await http.get(f"/v1/messages/threads/{thread['id']}", headers=signed(SELLER))).json()
            assert again['total'] == 2 and again['items'][0]['actor_id'] == BUYER
    finally:
        await restarted.close()


async def test_order_conversation_reveals_contact_only_once_paid_and_cannot_be_blocked(pool):
    world = World()
    async with service(pool, world) as http:
        assert (await http.post('/v1/messages/threads', json={'kind': 'order', 'subject_id': ORDER}, headers=signed(STRANGER))).status_code == 404
        thread = (await http.post('/v1/messages/threads', json={'kind': 'order', 'subject_id': ORDER}, headers=signed(SELLER))).json()
        assert thread['id'] == 'o-' + ORDER and thread['active_support'] is True and thread['context']['role'] == 'seller'
        assert thread['context']['watch_title'] == 'Steel diver 1968'
        block = {'operation_id': 'block-1', 'kind': 'block', 'target': BUYER, 'expected_revision': thread['revision'],
                 'source_revision': 1, 'quote_revision': None, 'policy_revision': 1}
        refused = await http.post(f"/v1/messages/threads/{thread['id']}/commands", json=block, headers=signed(SELLER))
        assert refused.status_code == 409 and refused.json()['code'] == 'support_required'
        assert (await say(http, SELLER, thread, thread['revision'], PHONE)).status_code == 200
        before = (await http.get(f"/v1/messages/threads/{thread['id']}", headers=signed(BUYER))).json()
        assert '70 123' not in before['items'][0]['body']
        world.order.update(state='paid_held', revision=2)
        after = (await http.get(f"/v1/messages/threads/{thread['id']}", headers=signed(BUYER))).json()
        assert after['thread']['paid_held'] is True and after['items'][0]['body'] == PHONE
        # An expiry with an unresolved payment keeps the conversation open to support.
        world.order.update(state='expired_fenced', revision=3)
        fenced = (await http.get(f"/v1/messages/threads/{thread['id']}/status", headers=signed(SELLER))).json()['thread']
        assert fenced['active_support'] is True
        assert CONTACT.sub('•••', 'Try HTTPS://wa.me/123') == 'Try •••'
        world.order.update(buyer_id=STRANGER, revision=4)
        # A changed order removes the old buyer at once.
        assert (await http.get(f"/v1/messages/threads/{thread['id']}", headers=signed(BUYER))).status_code == 403


async def test_business_listings_do_not_open_a_conversation_nobody_can_read(pool):
    world = World()
    world.order['organization_id'] = str(uuid4())
    async with service(pool, world) as http:
        refused = await http.post('/v1/messages/threads', json={'kind': 'order', 'subject_id': ORDER}, headers=signed(BUYER))
        assert refused.status_code == 422 and refused.json()['code'] == 'unsupported'


async def test_photos_are_scrubbed_and_shown_only_to_members(pool):
    from PIL import Image
    world = World()
    picture = io.BytesIO()
    exif = Image.Exif()
    exif[0x010F] = 'Hidden camera maker'
    Image.new('RGB', (64, 48), (180, 120, 40)).save(picture, format='JPEG', exif=exif.tobytes())
    async with service(pool, world) as http:
        thread = (await http.post('/v1/messages/threads', json={'kind': 'listing', 'subject_id': LISTING}, headers=signed(BUYER))).json()
        path = f"/v1/messages/threads/{thread['id']}/photos?expected_revision={thread['revision']}&source_revision=1&policy_revision=1"
        headers = signed(BUYER) | {'Idempotency-Key': 'photo-1', 'Content-Type': 'image/jpeg'}
        sent = await http.post(path, content=picture.getvalue(), headers=headers)
        assert sent.status_code == 200, sent.text
        assert (await http.post(path, content=picture.getvalue(), headers=headers)).json() == sent.json()
        broken = await http.post(path, content=b'not a picture', headers=signed(BUYER) | {'Idempotency-Key': 'photo-2'})
        assert broken.status_code == 422 and broken.json()['code'] == 'unsafe_photo'
        captioned = await http.post(path + '&body=hello', content=picture.getvalue(), headers=signed(BUYER) | {'Idempotency-Key': 'photo-3'})
        assert captioned.status_code == 422
        uninvited = await http.post(path, content=picture.getvalue(), headers=signed(STRANGER) | {'Idempotency-Key': 'photo-4'})
        assert uninvited.status_code == 403
        page = (await http.get(f"/v1/messages/threads/{thread['id']}", headers=signed(SELLER))).json()
        photo = page['items'][0]['photo']
        assert photo['width'] == 64 and photo['height'] == 48 and page['total'] == 1
        shown = await http.get(f"/v1/messages/threads/{thread['id']}/photos/{photo['id']}", headers=signed(SELLER))
        assert shown.status_code == 200 and shown.headers['content-type'] == 'image/jpeg'
        assert shown.headers['cache-control'] == 'private, no-store'
        with Image.open(io.BytesIO(shown.content)) as clean:
            assert dict(clean.getexif()) == {}
        hidden = await http.get(f"/v1/messages/threads/{thread['id']}/photos/{photo['id']}", headers=signed(STRANGER))
        assert hidden.status_code == 403 and hidden.headers['content-type'].startswith('application/json')
