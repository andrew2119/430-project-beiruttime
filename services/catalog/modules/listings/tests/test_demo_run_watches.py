"""The demo-only setup call that makes the four sample watches of one Lab story run."""
import hashlib
import json
import shutil
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_contracts.catalog.listings.v1 import CreateDraft
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

REPO = Path(__file__).resolve().parents[5]
RUN, OTHER = 'run-0a1b2c3d', 'run-9f8e7d6c'
NAMES = ('DEMO-WATCH-08', 'DEMO-WATCH-09', 'DEMO-WATCH-10', 'DEMO-WATCH-11')


@pytest.fixture
def demo_root(tmp_path, monkeypatch):
    """The demo's own stock file and photo records, with small stand-in photos written to match their records."""
    (tmp_path / 'watches').mkdir()
    shutil.copy(REPO / 'demo' / 'listings.json', tmp_path / 'listings.json')
    manifest = json.loads((REPO / 'demo' / 'images-manifest.json').read_text())
    for asset in manifest['assets']:
        content = ('photo ' + asset['id']).encode()
        asset['local_sha256'] = hashlib.sha256(content).hexdigest()
        (tmp_path / 'watches' / Path(asset['file']).name).write_bytes(content)
    (tmp_path / 'images-manifest.json').write_text(json.dumps(manifest))
    monkeypatch.setenv('BT_DEMO_ROOT', str(tmp_path))
    monkeypatch.setenv('BT_ENVIRONMENT', 'demo')
    return tmp_path


def stock_digest(facts):
    """The identity digest Catalog sends Identity (listings/eligibility.py): the facts that name one physical watch."""
    identity = {key: facts.get(key) for key in ('brand', 'model', 'reference', 'year', 'modified', 'modifications')}
    return hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


class World:
    """Catalog, Pricing and Auction as the setup call sees them: keyed commands answer once, whatever the repeats."""

    def __init__(self, stock=None):
        self.listings, self.keys, self.lots, self.calls, self.fail_after = {}, {}, {}, [], None
        # Identity's duplicate-stock register, shared by every run on one database: digest -> the listing holding it.
        self.stock = {} if stock is None else stock

    def hit(self, name):
        self.calls.append(name)
        if self.fail_after is not None and len(self.calls) > self.fail_after:
            return httpx.Response(500, json={})
        return None

    def catalog(self, request):
        path, method = request.url.path, request.method
        key = request.headers.get('Idempotency-Key')
        if failed := self.hit(f'{method} {path}'):
            return failed
        if path == '/v1/seller/listings' and method == 'POST':
            body = json.loads(request.content)
            # The real create-listing request refuses a body it does not accept, as the live route does.
            CreateDraft.model_validate(body)
            found = self.keys.get(body['demo_key'])
            if found is None:
                found = self.keys[body['demo_key']] = str(uuid4())
                self.listings[found] = {'id': found, 'status': 'draft', 'revision': 1, 'photo_ids': [],
                                        'facts': body['facts'], 'organization': request.url.params['organization_id']}
            return httpx.Response(201, json={'id': found})
        row = self.listings[path.split('/')[4]]
        if method == 'GET':
            return httpx.Response(200, json=row)
        if path.endswith('/media'):
            assert request.headers['X-Demo-Asset'] and request.content
            row.update(photo_ids=['photo-' + row['id']], revision=row['revision'] + 1)
            return httpx.Response(201, json={'listing': row})
        assert path.endswith('/publish') and key
        # Identity holds a listing whose identity digest another listing already holds, and Catalog answers 409.
        held = self.stock.setdefault(stock_digest(row['facts']), row['id'])
        if held != row['id']:
            return httpx.Response(409, json={'error': {'code': 'publication_review_pending'}})
        row.update(status='published', revision=row['revision'] + 1)
        return httpx.Response(200, json=row)

    def pricing(self, request):
        if failed := self.hit('quote'):
            return failed
        return httpx.Response(200, json={'id': str(uuid4()), 'schedule_id': 'usd-v2'})

    def auction(self, request):
        if failed := self.hit(f'{request.method} auction'):
            return failed
        listing = request.url.params.get('listing_id')
        if request.method == 'GET':
            return httpx.Response(200, json={'items': [self.lots[listing]] if listing in self.lots else []})
        body = json.loads(request.content)
        self.lots.setdefault(body['listing_id'], {'id': str(uuid4()), 'listing_id': body['listing_id']})
        return httpx.Response(200, json={'status': 'succeeded'})


def identity_for(staff_business, listed_business=None):
    """Identity's answers: the caller's principal (staff of staff_business) and the public record of a business."""
    def answer(request):
        if request.url.path == '/internal/v1/principal':
            return httpx.Response(200, json={
                'actor': {'subject_id': str(uuid4()), 'session_id': 'run',
                          'organization_id': str(staff_business) if staff_business else None},
                'roles': ['dealer'] if staff_business else [], 'permissions': [],
                'organizations': [str(staff_business)] if staff_business else [],
                'organization_grants': [{'organization_id': str(staff_business), 'roles': ['dealer'], 'permissions': [
                    'business.stock.write', 'identity.listings.publish']}] if staff_business else []})
        if request.url.path.startswith('/v1/businesses/'):
            business = request.url.path.rsplit('/', 1)[1]
            sets = {str(demo_seed.run_business(run).id): demo_seed.run_business(run) for run in (RUN, OTHER)}
            if business not in sets:
                return httpx.Response(404, json={})
            return httpx.Response(200, json={'id': business, 'public_name': sets[business].public_name,
                                             'sample': True, 'state': 'active'})
        return httpx.Response(404, json={})
    return answer


@pytest_asyncio.fixture
async def setup(database_access, demo_root):
    async def build(staff_business):
        app = create_app(Settings(database_url=database_access.runtime_url, service_name='catalog'))
        app.state.pool = pool = await db.create_pool(database_access.runtime_url)
        world = World(register)
        app.state.catalog_clients = {'identity': DependencyClient(
            'identity', 'http://identity', transport=httpx.MockTransport(identity_for(staff_business)))}
        app.state.demo_run_clients = {
            name: httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url='http://' + name)
            for name, handler in (('catalog', world.catalog), ('pricing', world.pricing), ('auction', world.auction))}
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')
        opened.append((client, pool))
        return client, world
    opened, register = [], {}
    yield build
    for client, pool in opened:
        await client.aclose()
        await pool.close()


async def call(client, run=RUN):
    return await client.post(f'/v1/demo-runs/{run}/watches', headers={'Authorization': 'Bearer staff'})


@pytest.mark.asyncio
async def test_the_runs_own_staff_get_four_published_watches_and_one_open_auction(setup):
    client, world = await setup(demo_seed.run_business(RUN).id)
    answer = await call(client)
    assert answer.status_code == 200, answer.text
    ids = answer.json()
    assert sorted(ids) == ['auctionWatch', 'buyNowWatch', 'offerWatch', 'rivalWatch']
    assert len(set(ids.values())) == 4
    assert all(world.listings[i]['status'] == 'published' for i in ids.values())
    assert {world.listings[i]['organization'] for i in ids.values()} == {str(demo_seed.run_business(RUN).id)}
    assert list(world.lots) == [ids['auctionWatch']]
    assert sorted(world.keys) == sorted(f'{RUN}-{name}' for name in NAMES)


@pytest.mark.asyncio
async def test_the_setup_call_answers_404_outside_the_demo(setup, monkeypatch):
    client, world = await setup(demo_seed.run_business(RUN).id)
    monkeypatch.setenv('BT_ENVIRONMENT', 'production')
    assert (await call(client)).status_code == 404
    monkeypatch.delenv('BT_ENVIRONMENT')
    assert (await call(client)).status_code == 404
    assert world.calls == []


@pytest.mark.asyncio
async def test_another_runs_staff_and_a_non_run_account_are_refused(setup):
    for staff in (demo_seed.run_business(OTHER).id, uuid4(), None):
        client, world = await setup(staff)
        answer = await call(client)
        assert answer.status_code == 403, (staff, answer.text)
        assert world.calls == [] and world.keys == {}


@pytest.mark.asyncio
async def test_a_name_that_is_not_a_run_is_not_found(setup):
    client, world = await setup(demo_seed.run_business(RUN).id)
    assert (await call(client, 'run-nothex00')).status_code == 404
    assert (await call(client, 'demo-run-1')).status_code == 404
    assert world.calls == []


@pytest.mark.asyncio
async def test_a_repeat_reads_the_four_watches_and_makes_no_second_set(setup):
    client, world = await setup(demo_seed.run_business(RUN).id)
    first = (await call(client)).json()
    made = len(world.listings)
    second = await call(client)
    assert second.status_code == 200 and second.json() == first
    assert len(world.listings) == made == 4 and len(world.lots) == 1


@pytest.mark.asyncio
async def test_a_setup_that_stopped_part_way_finishes_with_the_next_call(setup):
    client, world = await setup(demo_seed.run_business(RUN).id)
    world.fail_after = 9
    stopped = await call(client)
    assert stopped.status_code == 503, stopped.text
    assert stopped.json()['error']['code'] == 'try_later'
    world.fail_after = None
    done = await call(client)
    assert done.status_code == 200, done.text
    assert len(world.listings) == 4 and len(world.lots) == 1
    assert all(row['status'] == 'published' and row['photo_ids'] for row in world.listings.values())
    assert (await call(client)).json() == done.json()


@pytest.mark.asyncio
async def test_two_runs_each_get_their_own_four_watches(setup):
    one, world_one = await setup(demo_seed.run_business(RUN).id)
    two, world_two = await setup(demo_seed.run_business(OTHER).id)
    first, second = (await call(one)).json(), (await call(two, OTHER)).json()
    assert not set(first.values()) & set(second.values())
    assert {key.split('-DEMO')[0] for key in world_one.keys} == {RUN}
    assert {key.split('-DEMO')[0] for key in world_two.keys} == {OTHER}


@pytest.mark.asyncio
async def test_a_second_call_while_one_is_running_is_asked_to_wait(setup, database_access):
    import asyncpg
    client, world = await setup(demo_seed.run_business(RUN).id)
    holder = await asyncpg.connect(database_access.runtime_url)
    try:
        assert await holder.fetchval('SELECT pg_try_advisory_lock(hashtextextended($1,0))', 'catalog:demo-run:' + RUN)
        busy = await call(client)
        assert busy.status_code == 409 and busy.json()['error']['code'] == 'try_later'
        assert world.calls == []
    finally:
        await holder.execute('SELECT pg_advisory_unlock_all()')
        await holder.close()


@pytest.mark.asyncio
async def test_a_second_run_is_not_held_as_duplicate_stock_of_the_first(setup):
    """w070: every run listed the same reference, so Identity held a later run's watches as duplicate stock
    (409 at publish) and the story start answered 503 on any demo that had already run one story."""
    one, world_one = await setup(demo_seed.run_business(RUN).id)
    two, world_two = await setup(demo_seed.run_business(OTHER).id)
    first = await call(one)
    assert first.status_code == 200, first.text
    second = await call(two, OTHER)
    assert second.status_code == 200, second.text
    assert all(world_two.listings[i]['status'] == 'published' for i in second.json().values())
    references = [row['facts']['reference'] for row in (*world_one.listings.values(), *world_two.listings.values())]
    assert len(set(references)) == 8 and all(ref.startswith((RUN, OTHER)) for ref in references)
