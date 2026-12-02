"""The seller facts a watch page shows are whole and from their owners, or not given at all."""
import asyncio
from datetime import timezone
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

pytest_plugins = ["bt_runtime.testing"]
MODULES = Path(__file__).resolve().parents[2]
PUBLISH = "ARRAY['identity.listings.publish']"


class Owners:
    """Orders and Trust as they answer over HTTP, so the real reads and their checks run."""

    def __init__(self):
        self.asked = []
        self.answers = {}

    def answer(self, request):
        path = request.url.path
        self.asked.append(path)
        for prefix, reply in self.answers.items():
            if path.startswith(prefix):
                return reply
        raise AssertionError(f'unexpected read {path}')

    def client(self, name):
        async def handle(request):
            reply = self.answer(request)
            if isinstance(reply, Exception):
                raise reply
            if reply == 'slow':
                await asyncio.sleep(5)
            status, body = reply
            return httpx.Response(status, json=body)
        return DependencyClient('test.' + name, f'http://{name}', timeout=.25,
                                transport=httpx.MockTransport(handle))


def sales(count):
    return 200, {'simulated': True, 'items': [{'listing_id': str(uuid4()), 'released_at': '2026-01-01T00:00:00Z'}
                                              for _ in range(count)]}


def reviews(distribution):
    return 200, {'items': [], 'total': sum(distribution), 'distribution': distribution, 'average': None,
                 'page': 1, 'next_page': None}


def inspection(watch, result=None):
    return 200, {'schema_version': 'private-inspection.v1', 'watch_id': str(watch), 'watch_revision': None,
                 'inspection': result, 'revision': 0, 'recorded_at': None}


@pytest_asyncio.fixture
async def facts(database_url):
    app = create_app(Settings(database_url=database_url, service_name='identity',
                              modules_path=MODULES, service_auth_public_key=''))
    app.state.pool = await db.create_pool(database_url)
    owners = Owners()
    app.state.seller_facts_clients = {name: owners.client(name) for name in ('orders', 'trust')}
    pool = app.state.pool

    async def private_seller():
        person = uuid4()
        await pool.execute(
            "INSERT INTO identity_accounts(id,email,display_name,password_hash) VALUES($1,$2,'Nadia Haddad','test-password-hash')",
            person, f'{person.hex}@example.test')
        await pool.execute(
            "INSERT INTO identity_private_applications(id,subject_id,revision,status,identity_name,contact,payout_reference) "
            "VALUES($1,$2,2,'approved','Nadia Legal','nadia-contact','DEMO-test')", uuid4(), person)
        await pool.execute(
            f"INSERT INTO identity_access_grants(id,subject_id,role,permissions) VALUES($1,$2,'private_seller',{PUBLISH})",
            uuid4(), person)
        return person

    async def dealer():
        owner, shop = uuid4(), uuid4()
        await pool.execute(
            "INSERT INTO identity_accounts(id,email,display_name,password_hash) VALUES($1,$2,'Shop Owner','test-password-hash')",
            owner, f'{owner.hex}@example.test')
        await pool.execute(
            "INSERT INTO l02_businesses(id,legal_name,public_name,kind,capabilities,assurance_reference,created_by) "
            "VALUES($1,'Private Legal Name','Cedar Watches','dealer',ARRAY['business.stock.write'],'private-reference',$2)",
            shop, owner)
        await pool.execute(
            f"INSERT INTO identity_access_grants(id,subject_id,organization_id,role,permissions) VALUES($1,$2,$3,'dealer',{PUBLISH})",
            uuid4(), owner, shop)
        return owner, shop

    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        async def read(seller, watch, **extra):
            return await client.get(f'/v1/public/sellers/{seller}/facts',
                                    params={'watch_id': str(watch), 'listing_revision': 4, **extra})
        yield pool, owners, private_seller, dealer, read
    await asyncio.gather(*(c.aclose() for c in app.state.seller_facts_clients.values()))
    await pool.close()


def ready(owners, subject, watch, sold=3, distribution=(0, 0, 0, 1, 2), result=None):
    owners.answers = {f'/v1/sellers/{subject}/completed-sales': sales(sold),
                      f'/v1/transaction-reviews/sellers/{subject}': reviews(list(distribution)),
                      f'/v1/public/private-inspections/watches/{watch}': inspection(watch, result)}


def unavailable(response):
    assert response.status_code == 503
    assert response.headers['cache-control'] == 'no-store'
    assert response.json() == {'code': 'unavailable'}
    assert 'released_sales' not in response.text


@pytest.mark.asyncio
async def test_a_private_watch_page_gets_whole_facts_and_an_empty_record(facts):
    pool, owners, private_seller, _, read = facts
    person, watch = await private_seller(), uuid4()
    ready(owners, person, watch)
    response = await read(person, watch)
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'no-store'
    body = response.json()
    joined = await pool.fetchval('SELECT created_at FROM identity_accounts WHERE id=$1', person)
    assert body == {
        'schema_version': 'catalog-public-facts.v1', 'seller_id': str(person), 'organization_id': None,
        'watch_id': str(watch), 'listing_revision': 4, 'revision': 2, 'city': None, 'released_sales': 3,
        'joined_at': joined.astimezone(timezone.utc).isoformat(),
        'review_distribution': [0, 0, 0, 1, 2],
        # No owner publishes watch history entries yet: the record is empty, never invented.
        'history': [], 'history_next_cursor': None,
        # No inspection recorded is no result, which the watch page states as pending.
        'inspection': None,
    }
    for secret in ('Nadia', 'nadia-contact', 'DEMO-test', '@example.test'):
        assert secret not in response.text


@pytest.mark.asyncio
async def test_a_passed_inspection_is_stated(facts):
    _, owners, private_seller, _, read = facts
    person, watch = await private_seller(), uuid4()
    ready(owners, person, watch, result='passed')
    assert (await read(person, watch)).json()['inspection'] == 'passed'


@pytest.mark.asyncio
async def test_a_dealer_watch_page_counts_the_business(facts):
    _, owners, _, dealer, read = facts
    owner, shop = await dealer()
    watch = uuid4()
    ready(owners, shop, watch, sold=0, distribution=(0, 0, 0, 0, 0))
    response = await read(owner, watch)
    assert response.status_code == 200
    body = response.json()
    assert body['organization_id'] == str(shop)
    assert (body['released_sales'], body['review_distribution']) == (0, [0, 0, 0, 0, 0])
    assert f'/v1/sellers/{shop}/completed-sales' in owners.asked
    assert 'Private Legal Name' not in response.text and 'private-reference' not in response.text


@pytest.mark.asyncio
async def test_nobody_public_is_denied_without_asking_the_owners(facts):
    pool, owners, private_seller, _, read = facts
    response = await read(uuid4(), uuid4())
    assert (response.status_code, response.json()) == (403, {'code': 'denied'})
    person = await private_seller()
    await pool.execute("UPDATE identity_private_applications SET status='suspended' WHERE subject_id=$1", person)
    assert (await read(person, uuid4())).status_code == 403
    assert owners.asked == []


@pytest.mark.asyncio
async def test_a_stale_revision_or_any_cursor_is_refused(facts):
    _, owners, private_seller, _, read = facts
    person, watch = await private_seller(), uuid4()
    ready(owners, person, watch)
    assert (await read(person, watch, revision=2)).status_code == 200
    stale = await read(person, watch, revision=1)
    assert (stale.status_code, stale.json()) == (409, {'code': 'stale_revision'})
    cursor = await read(person, watch, cursor='next')
    assert (cursor.status_code, cursor.json()) == (409, {'code': 'invalid_cursor'})


@pytest.mark.asyncio
@pytest.mark.parametrize('broken', [
    ('completed-sales', (404, {'detail': 'Not Found'})),
    ('completed-sales', (200, {'simulated': True})),
    ('completed-sales', sales(100)),
    ('completed-sales', httpx.ConnectError('down')),
    ('transaction-reviews', (503, {})),
    ('transaction-reviews', reviews([0, 0, 0, 1])),
    ('transaction-reviews', reviews([0, 0, 0, -1, 2])),
    ('transaction-reviews', reviews([0, 0, 0, 2, 2])),
    ('private-inspections', (200, {'schema_version': 'private-inspection.v1', 'watch_id': str(uuid4()),
                                   'inspection': 'passed'})),
    ('private-inspections', (200, {'schema_version': 'private-inspection.v1', 'inspection': 'approved'})),
    ('private-inspections', 'slow'),
], ids=['sales-404', 'sales-malformed', 'sales-cut-short', 'sales-down', 'reviews-503', 'reviews-four',
        'reviews-negative', 'more-reviews-than-sales', 'inspection-wrong-watch', 'inspection-unknown',
        'inspection-late'])
async def test_one_missing_part_means_no_facts_at_all(facts, broken):
    _, owners, private_seller, _, read = facts
    person, watch = await private_seller(), uuid4()
    ready(owners, person, watch)
    part, reply = broken
    for prefix in owners.answers:
        if part in prefix:
            if part == 'private-inspections' and isinstance(reply, tuple) and 'watch_id' not in reply[1]:
                reply = (reply[0], {**reply[1], 'watch_id': str(watch)})
            owners.answers[prefix] = reply
    unavailable(await read(person, watch))
