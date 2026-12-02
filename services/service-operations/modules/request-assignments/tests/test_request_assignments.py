"""Brand staff assign who handles a customization request; Catalog keeps exactly one assignment per operation."""
import asyncio
import json
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import jwt
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from bt_runtime.modules import discover

MODULES = Path(__file__).resolve().parents[2]
PEOPLE = ('assessor_id', 'approver_id', 'quality_reviewer_id', 'recovery_operator_id')


class World:
    """Identity and Catalog as this module reads them, with Catalog keeping each operation once."""

    def __init__(self, public):
        self.public, self.brand, self.other = public, uuid4(), uuid4()
        self.people = {name: uuid4() for name in ('owner', 'member', 'colleague', 'buyer', 'viewer', 'outsider')}
        self.request_id, self.watch = uuid4(), uuid4()
        self.request = {'id': str(self.request_id), 'revision': 1, 'buyer_id': str(self.people['buyer']),
                        'brand_id': str(self.brand), 'status': 'submitted', 'watch_context': 'owned_watch'}
        self.binding = {'request_id': str(self.request_id), 'request_revision': 1, 'binding_revision': 1,
                        'watch_id': str(self.watch), **{name: None for name in PEOPLE}}
        self.kept, self.sent, self.lose = {}, [], 0

    def grants(self, name):
        if name == 'outsider':
            return [{'organization_id': str(self.other), 'roles': ['brand'], 'permissions': ['business.jobs.write']}]
        permissions = {'owner': ['business.staff.manage', 'business.jobs.write'], 'viewer': ['business.stock.write']}
        return [{'organization_id': str(self.brand), 'roles': ['brand'],
                 'permissions': permissions.get(name, ['business.jobs.write'])}]

    def identity(self, request):
        path = request.url.path
        if path == '/internal/v1/principal':
            name = request.headers.get('Authorization', '').removeprefix('Bearer ')
            if name not in self.people:
                return httpx.Response(401)
            grants = self.grants(name)
            selected = request.url.params.get('organization_id')
            if selected not in {grant['organization_id'] for grant in grants}:
                return httpx.Response(403)
            return httpx.Response(200, json={
                'actor': {'subject_id': str(self.people[name]), 'session_id': 'fixture', 'organization_id': selected},
                'roles': ['buyer', 'brand'], 'permissions': [], 'organizations': [g['organization_id'] for g in grants],
                'organization_grants': grants})
        if not self.service(request, 'identity'):
            return httpx.Response(401)
        if path != f'/internal/v1/businesses/{self.brand}/job-staff':
            return httpx.Response(404)
        # The buyer happens to work for the brand too; they must still never handle their own request.
        staff = ('owner', 'member', 'colleague', 'buyer')
        return httpx.Response(200, json={'business_id': str(self.brand), 'active': True, 'items': [
            {'subject_id': str(self.people[name]), 'display_name': name.title()} for name in staff]})

    def service(self, request, audience):
        token = request.headers.get('Authorization', '').removeprefix('Bearer ')
        try:
            claims = jwt.decode(token, self.public, algorithms=['RS256'], audience=audience)
        except jwt.InvalidTokenError:
            return False
        return claims['sub'] == 'service-operations' and claims['type'] == 'service'

    def catalog(self, request):
        if not self.service(request, 'catalog'):
            return httpx.Response(401)
        path = request.url.path
        base = f'/internal/v2/customization-requests/{self.request_id}'
        if request.method == 'GET':
            if path == base:
                return httpx.Response(200, json=self.request)
            if path == base + '/bindings':
                return httpx.Response(200, json=self.binding)
            return httpx.Response(404)
        if path != base + '/assignment':
            return httpx.Response(404)
        command = json.loads(request.content)
        self.sent.append(command)
        kept = self.kept.get(command['operation_id'])
        if kept is None:
            if command['expected_binding_revision'] != self.binding['binding_revision']:
                return httpx.Response(409, json={'error': {'code': 'stale_revision', 'message': 'stale'}})
            self.binding.update({name: command[name] for name in PEOPLE},
                                binding_revision=self.binding['binding_revision'] + 1)
            kept = self.kept[command['operation_id']] = dict(self.binding)
        if self.lose:
            # Catalog kept the assignment but its answer never arrived.
            self.lose -= 1
            return httpx.Response(503)
        return httpx.Response(200, json=kept)


@pytest_asyncio.fixture
async def brand(database_access, monkeypatch):
    await db.migrate(database_access.owner_url, MODULES)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    world = World(key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode())
    app = create_app(Settings(database_url=database_access.runtime_url, modules_path=MODULES,
                              service_name='service-operations'))
    app.state.pool = await db.create_pool(database_access.runtime_url)
    app.state.l17_assignment_clients = {
        'identity': DependencyClient('identity', 'http://identity', transport=httpx.MockTransport(world.identity)),
        'catalog': DependencyClient('catalog', 'http://catalog', transport=httpx.MockTransport(world.catalog))}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations') as client:
        yield app, client, world
    for dependency in app.state.l17_assignment_clients.values():
        await dependency.aclose()
    await app.state.pool.close()


def path(world, organization=None):
    return f'/v1/customization-assignments/{world.request_id}?organization_id={organization or world.brand}'


def headers(name, key=None):
    return {'Authorization': 'Bearer ' + name, **({'Idempotency-Key': key} if key else {})}


def choice(world, assessor='owner', approver='member', quality='colleague', recovery='owner', expected=1, revision=1):
    names = (assessor, approver, quality, recovery)
    return {'request_revision': revision, 'expected_binding_revision': expected,
            **{field: str(world.people[name]) for field, name in zip(PEOPLE, names)}}


@pytest.mark.asyncio
async def test_a_job_member_assigns_three_people_once_even_when_the_answer_is_lost(brand):
    _, client, world = brand
    shown = await client.get(path(world), headers=headers('member'))
    assert shown.status_code == 200, shown.text
    body = shown.json()
    assert body['watch_id'] == str(world.watch) and body['assignment'] is None
    # The buyer is never offered, even though they also work for the brand.
    assert {person['subject_id'] for person in body['candidates']} == {
        str(world.people[name]) for name in ('owner', 'member', 'colleague')}

    world.lose = 1
    # Not only the owner: any member with the brand's job permission assigns, and the recovery
    # operator may be one of the three reviewers.
    first = await client.post(path(world), json=choice(world), headers=headers('member', 'assign-1'))
    assert first.status_code == 202 and first.json()['state'] == 'pending', first.text
    again = await client.post(path(world), json=choice(world), headers=headers('member', 'assign-1'))
    assert again.status_code == 200, again.text
    assert (again.json()['state'], again.json()['operation_id']) == ('assigned', first.json()['operation_id'])
    assert len(world.sent) == 2 and world.sent[0] == world.sent[1] and len(world.kept) == 1
    sent = world.sent[0]
    assert (sent['brand_id'], sent['buyer_id'], sent['watch_id']) == (
        str(world.brand), str(world.people['buyer']), str(world.watch))
    assert sent['source_revision'] == 1 and sent['expected_binding_revision'] == 1
    assert world.binding['assessor_id'] == str(world.people['owner'])

    replay = await client.post(path(world), json=choice(world), headers=headers('member', 'assign-1'))
    assert replay.status_code == 200 and len(world.sent) == 2
    changed = await client.post(path(world), json=choice(world, expected=2), headers=headers('member', 'assign-1'))
    assert changed.status_code == 409 and changed.json()['error']['code'] == 'idempotency_conflict'
    later = await client.post(path(world), json=choice(world, assessor='colleague', quality='owner', expected=2),
                              headers=headers('owner', 'assign-2'))
    assert later.status_code == 200, later.text
    assert world.sent[-1]['source_revision'] == 2
    assert (await client.get(path(world), headers=headers('owner'))).json()['assignment']['state'] == 'assigned'


@pytest.mark.asyncio
async def test_the_relay_retries_the_same_assignment_after_a_lost_answer(brand):
    app, client, world = brand
    world.lose = 1
    first = await client.post(path(world), json=choice(world), headers=headers('owner', 'relayed'))
    assert first.status_code == 202, first.text
    await app.state.pool.execute("UPDATE l17_request_assignments SET next_attempt_at=now() WHERE operation_id=$1",
                                 UUID(first.json()['operation_id']))
    module = next(item for item in discover(MODULES) if item.id == 'L17.request-assignments')
    assert await module.load('relay.py:settle')(app) == 1
    assert await app.state.pool.fetchval('SELECT state FROM l17_request_assignments WHERE operation_id=$1',
                                         UUID(first.json()['operation_id'])) == 'assigned'
    assert len(world.sent) == 2 and world.sent[0] == world.sent[1]


@pytest.mark.asyncio
async def test_three_different_people_and_never_the_buyer(brand):
    _, client, world = brand
    cases = [
        (choice(world, approver='owner'), 'people_not_distinct'),
        (choice(world, quality='member'), 'people_not_distinct'),
        (choice(world, recovery='buyer'), 'buyer_assigned'),
        (choice(world, assessor='buyer'), 'buyer_assigned'),
        (choice(world, recovery='viewer'), 'not_current_staff'),
        (choice(world, quality='outsider'), 'not_current_staff'),
    ]
    for number, (body, code) in enumerate(cases):
        refused = await client.post(path(world), json=body, headers=headers('owner', f'refused-{number}'))
        assert refused.status_code == 422 and refused.json()['error']['code'] == code, (number, refused.text)
    assert world.sent == []


@pytest.mark.asyncio
async def test_people_without_the_brands_job_permission_are_refused(brand):
    _, client, world = brand
    for name in ('viewer', 'outsider', 'buyer-without-account'):
        assert (await client.get(path(world), headers=headers(name))).status_code in (401, 403)
    viewer = await client.post(path(world), json=choice(world), headers=headers('viewer', 'viewer'))
    assert viewer.status_code == 403, viewer.text
    # A member of another brand cannot reach this brand's request through their own brand either.
    elsewhere = await client.get(path(world, world.other), headers=headers('outsider'))
    assert elsewhere.status_code == 403, elsewhere.text
    assert (await client.get(f'/v1/customization-assignments/{world.request_id}',
                             headers=headers('member'))).status_code == 403
    assert world.sent == []


@pytest.mark.asyncio
async def test_stale_or_unlinked_requests_are_refused_before_anything_is_kept(brand):
    app, client, world = brand
    stale = await client.post(path(world), json=choice(world, expected=0), headers=headers('owner', 'stale'))
    assert stale.status_code == 409 and stale.json()['error']['code'] == 'stale_revision', stale.text
    old = await client.post(path(world), json=choice(world, revision=2), headers=headers('owner', 'old'))
    assert old.status_code == 409 and old.json()['error']['code'] == 'stale_revision', old.text
    world.binding['watch_id'] = None
    unlinked = await client.post(path(world), json=choice(world), headers=headers('owner', 'unlinked'))
    assert unlinked.status_code == 409 and unlinked.json()['error']['code'] == 'watch_required', unlinked.text
    missing = await client.post(path(world), json=choice(world), headers=headers('owner'))
    assert missing.status_code == 422
    assert world.sent == []
    assert await app.state.pool.fetchval('SELECT count(*) FROM l17_request_assignments') == 0


class Listed(World):
    """A brand's page of many different requests, each with its own Catalog record and bindings."""

    def __init__(self, public, count):
        super().__init__(public)
        self.listed = {}
        for _ in range(count):
            rid = uuid4()
            self.listed[str(rid)] = (
                {**self.request, 'id': str(rid)},
                {**self.binding, 'request_id': str(rid), 'watch_id': str(uuid4())})

    def catalog(self, request):
        if not self.service(request, 'catalog'):
            return httpx.Response(401)
        base = '/internal/v2/customization-requests/'
        rest = request.url.path.removeprefix(base)
        rid, _, tail = rest.partition('/')
        if not request.url.path.startswith(base) or rid not in self.listed or tail not in ('', 'bindings'):
            return httpx.Response(404)
        row, binding = self.listed[rid]
        return httpx.Response(200, json=binding if tail else row)


async def crowd(database_access, monkeypatch, delays, make):
    """The service as deployed: its own clients, with the same limits, whose peers answer after a short delay."""
    await db.migrate(database_access.owner_url, MODULES)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    world = make(key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode())
    handlers = {'identity': world.identity, 'catalog': world.catalog}

    def peer(name):
        async def answer(request):
            await asyncio.sleep(delays[name])
            return handlers[name](request)
        return httpx.MockTransport(answer)

    # Only the network is replaced: the service builds its own clients (its own timeout, places and waiting),
    # and whatever it opens towards Identity or Catalog reaches the delayed stand-ins instead.
    opened = httpx.AsyncClient

    def reach(*args, **options):
        for name in handlers:
            if f'//{name}:' in str(options.get('base_url', '')):
                options['transport'] = peer(name)
        return opened(*args, **options)

    monkeypatch.setattr(httpx, 'AsyncClient', reach)
    app = create_app(Settings(database_url=database_access.runtime_url, modules_path=MODULES,
                              service_name='service-operations'))
    app.state.pool = await db.create_pool(database_access.runtime_url)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations') as client:
        yield app, client, world
    for dependency in getattr(app.state, 'l17_assignment_clients', {}).values():
        await dependency.aclose()
    await app.state.pool.close()


@pytest_asyncio.fixture
async def crowded(database_access, monkeypatch):
    async for shown in crowd(database_access, monkeypatch, {'identity': 0.05, 'catalog': 0.05}, World):
        yield shown


@pytest_asyncio.fixture
async def listed(database_access, monkeypatch):
    async for shown in crowd(database_access, monkeypatch, {'identity': 0.05, 'catalog': 0.25},
                             lambda public: Listed(public, 12)):
        yield shown


@pytest.mark.asyncio
async def test_the_staff_page_loading_every_request_at_once_gets_every_people_read_answered(crowded):
    """Step 28 of the Lab walk: the page asks for one people read per listed request, together.

    Each read makes four calls to Identity and Catalog, so a dozen reads is far more than the
    four places each peer allows at once; none may be answered 503 only because the others were there."""
    _, client, world = crowded
    answers = await asyncio.gather(*(client.get(path(world), headers=headers('member')) for _ in range(12)))
    assert [answer.status_code for answer in answers] == [200] * 12, [answer.text for answer in answers if answer.status_code != 200][:1]


@pytest.mark.asyncio
async def test_the_staff_page_of_many_different_requests_gets_every_people_read_answered_when_catalog_is_slower(listed):
    """Step 28 of the Lab walk: twelve different requests, each needing its own two Catalog reads.

    The reads are not the same question, so none can share a call; twenty-four Catalog calls over four places
    take longer than the short wait the service allowed, so the last ones were answered 503 (peer catalog,
    saturated) although Catalog was well."""
    _, client, world = listed
    answers = await asyncio.gather(*(
        client.get(f'/v1/customization-assignments/{rid}?organization_id={world.brand}', headers=headers('member'))
        for rid in world.listed))
    assert [answer.status_code for answer in answers] == [200] * 12, [answer.text for answer in answers if answer.status_code != 200][:1]
