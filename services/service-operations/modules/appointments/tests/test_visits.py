"""A visit starts from the customer's saved service choice and only the business confirms it."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import httpx
import pytest
import pytest_asyncio

from bt_bulkheads import DependencyClient
from bt_contracts.service.appointments import v1 as contract
from bt_contracts.service.appointments.v1 import Command, Visit
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

pytest_plugins = ['bt_runtime.testing']
API = '/v1/appointments'
NOW = datetime(2027, 1, 1, tzinfo=timezone.utc)
MODULE = Path(__file__).resolve().parents[1]


class Shop:
    def __init__(self, app, client):
        self.app, self.client = app, client
        self.people, self.businesses = {}, {}

    def upstream(self, request):
        if request.url.path == '/internal/v1/principal':
            person = self.people.get(request.headers.get('Authorization', '').removeprefix('Bearer '))
            if person is None:
                return httpx.Response(401)
            # Identity selects only a business the account currently holds.
            selected = request.url.params.get('organization_id')
            if selected and selected not in person['organizations']:
                return httpx.Response(403)
            return httpx.Response(200, json={**person, 'actor': {**person['actor'], 'organization_id': selected}})
        found = self.businesses.get(request.url.path.removeprefix('/v1/businesses/'))
        return httpx.Response(200, json=found) if found else httpx.Response(404)

    def person(self, business=None, permissions=('business.jobs.write',)):
        identity = str(uuid4())
        grants = [{'organization_id': business, 'roles': ['dealer'], 'permissions': list(permissions)}] if business else []
        self.people[identity] = {
            'actor': {'subject_id': identity, 'session_id': 'test', 'organization_id': None},
            'roles': ['buyer', 'dealer'] if business else ['buyer'], 'permissions': [],
            'organizations': [business] if business else [], 'organization_grants': grants}
        return identity

    async def business(self):
        identity = str(uuid4())
        self.businesses[identity] = {
            'id': identity, 'public_name': 'Atelier Cedar', 'kind': 'dealer', 'state': 'active',
            'platform_onboarded': True, 'authenticated_business': True}
        async with self.app.state.pool.acquire() as conn:
            await conn.execute("""INSERT INTO directory_profiles(organization_id,revision,capabilities,contact,
                visit_en,visit_ar,scope_en,scope_ar,published)
                VALUES($1,1,'{maintenance}','+961 1 000 000','By appointment','By appointment',
                'Servicing','Servicing',true)""", UUID(identity))
        return identity

    async def choose(self, customer, business):
        async with self.app.state.pool.acquire() as conn:
            await conn.execute("""INSERT INTO directory_choices(actor_id,id,organization_id,capability,purpose,
                revision,profile_revision) VALUES($1,$2,$3,'maintenance','servicing',1,1)
                ON CONFLICT(actor_id) DO UPDATE SET organization_id=$3,revision=directory_choices.revision+1""",
                UUID(customer), uuid4(), UUID(business))

    async def get(self, person, path=''):
        return await self.client.get(API + path, headers={'Authorization': 'Bearer ' + person})

    async def send(self, person, body):
        return await self.client.post(API + '/commands', json=body, headers={'Authorization': 'Bearer ' + person})

    async def request(self, customer, civil_time='2027-01-10T10:00', **changes):
        binding = (await self.get(customer, '/context')).json()['binding']
        body = {**binding, 'schema_version': 'appointments.v1', 'operation_id': str(uuid4()),
                'appointment_id': str(uuid4()), 'expected_revision': 0, 'kind': 'request', 'purpose': 'assessment',
                'civil_time': civil_time, 'timezone': 'Asia/Beirut', 'selected_instant': None,
                'repeated_time_confirmed': False, 'duration_minutes': 30, **changes}
        return body, await self.send(customer, body)


def act(person, visit, kind, **changes):
    """The next command a screen builds from a listed visit."""
    kept = {name: value for name, value in visit.items()
            if name not in ('business_name', 'state', 'revision', 'instant', 'operation_id', 'actor_id',
                            'confirmed_by', 'pending_reason', 'next_actor', 'next_review_at', 'expected_revision',
                            'custody_received', 'work_authorized', 'physical_release_allowed')}
    return {**kept, 'actor_id': person, 'operation_id': str(uuid4()), 'kind': kind,
            'expected_revision': visit['revision'], 'selected_instant': None, **changes}


def code(response):
    return response.json()['error']['code']


@pytest_asyncio.fixture
async def shop(database_url):
    app = create_app(Settings(database_url=database_url, service_name='service-operations'))
    app.state.pool = await db.create_pool(database_url)
    app.state.appointments_clock = lambda: NOW
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations')
    built = Shop(app, client)
    app.state.l20_identity = DependencyClient('identity', 'http://identity',
                                              transport=httpx.MockTransport(built.upstream))
    try:
        yield built
    finally:
        await client.aclose()
        await app.state.pool.close()


@pytest.mark.asyncio
async def test_customer_requests_and_only_the_business_confirms(shop):
    business = await shop.business()
    customer, staff, stranger = shop.person(), shop.person(business), shop.person()
    assert (await shop.get(customer, '/context')).json() == {'binding': None, 'business_name': None}
    await shop.choose(customer, business)
    body, asked = await shop.request(customer)
    assert asked.status_code == 200, asked.text
    assert asked.json()['state'] == 'requested'
    assert asked.json()['instant'] == '2027-01-10T08:00:00Z'
    own = (await shop.get(customer)).json()['items'][0]
    assert own['business_name'] == 'Atelier Cedar'
    assert (await shop.send(customer, act(customer, own, 'confirm'))).status_code == 403
    listed = (await shop.get(staff, f'/business?organization_id={business}')).json()['items'][0]
    assert 'actor_id' not in listed and 'confirmed_by' not in listed and customer not in json.dumps(listed)
    assert (await shop.get(stranger, f'/business?organization_id={business}')).status_code == 403
    confirm = act(staff, listed, 'confirm')
    confirmed = await shop.send(staff, confirm)
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()['state'] == 'confirmed'
    assert customer not in confirmed.text
    assert (await shop.send(staff, confirm)).json() == confirmed.json()
    assert code(await shop.send(staff, {**confirm, 'duration_minutes': 45})) == 'duplicate_conflict'
    assert (await shop.get(customer)).json()['items'][0]['state'] == 'confirmed'
    found = await shop.get(customer, f"/operations/{body['operation_id']}")
    assert found.json() == asked.json()
    assert (await shop.get(stranger, f"/operations/{body['operation_id']}")).status_code == 404
    assert (await shop.get(stranger)).json() == {'items': []}
    assert (await shop.client.get(API)).status_code == 401


@pytest.mark.asyncio
async def test_a_new_time_needs_a_new_confirmation(shop):
    business = await shop.business()
    customer, staff = shop.person(), shop.person(business)
    await shop.choose(customer, business)
    _, asked = await shop.request(customer)
    confirmed = (await shop.send(staff, act(staff, asked.json(), 'confirm'))).json()
    moved = await shop.send(customer, act(customer, confirmed, 'reschedule', civil_time='2027-01-11T11:00'))
    assert moved.status_code == 200, moved.text
    assert (moved.json()['state'], moved.json()['confirmed_by']) == ('requested', None)
    assert code(await shop.send(staff, act(staff, confirmed, 'confirm'))) == 'stale_revision'


@pytest.mark.asyncio
async def test_overlap_changed_choice_and_the_open_visit_limit(shop):
    business, elsewhere = await shop.business(), await shop.business()
    first, second, staff = shop.person(), shop.person(), shop.person(business)
    await shop.choose(first, business)
    await shop.choose(second, business)
    _, one = await shop.request(first)
    _, two = await shop.request(second, '2027-01-10T10:15')
    assert (await shop.send(staff, act(staff, one.json(), 'confirm'))).status_code == 200
    assert code(await shop.send(staff, act(staff, two.json(), 'confirm'))) == 'slot_conflict'
    _, touching = await shop.request(second, '2027-01-10T10:30')
    assert (await shop.send(staff, act(staff, touching.json(), 'confirm'))).status_code == 200
    await shop.choose(second, elsewhere)
    assert code(await shop.send(staff, act(staff, two.json(), 'confirm'))) == 'choice_changed'
    listed = (await shop.get(staff, f'/business?organization_id={business}')).json()['items']
    assert [item['state'] for item in listed] == ['confirmed', 'confirmed']
    await shop.choose(second, business)
    assert code(await shop.send(staff, act(staff, two.json(), 'confirm'))) == 'slot_conflict'
    for day in range(12, 16):
        _, extra = await shop.request(first, f'2027-01-{day}T10:00')
        assert extra.status_code == 200, extra.text
    _, over = await shop.request(first, '2027-01-20T10:00')
    assert code(over) == 'too_many_visits'


@pytest.mark.asyncio
async def test_cancellation_stays_open_to_the_owner_and_the_business_only(shop):
    business = await shop.business()
    customer, staff, stranger = shop.person(), shop.person(business), shop.person()
    await shop.choose(customer, business)
    _, asked = await shop.request(customer)
    visit = asked.json()
    foreign = await shop.send(stranger, act(stranger, visit, 'cancel'))
    absent = await shop.send(stranger, act(stranger, {**visit, 'appointment_id': str(uuid4())}, 'cancel'))
    assert (foreign.status_code, code(foreign)) == (absent.status_code, code(absent)) == (404, 'not_found')
    shop.businesses[business]['state'] = 'revoked'
    assert code(await shop.get(customer, '/context')) == 'not_official'
    cancelled = await shop.send(customer, act(customer, visit, 'cancel'))
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()['state'] == 'cancelled'
    shop.businesses[business]['state'] = 'active'
    again = act(customer, cancelled.json(), 'reschedule', civil_time='2027-01-12T10:00')
    assert code(await shop.send(customer, again)) == 'cancelled'
    _, other = await shop.request(customer)
    declined = await shop.send(staff, act(staff, other.json(), 'cancel'))
    assert declined.status_code == 200, declined.text


@pytest.mark.asyncio
async def test_a_lost_answer_never_creates_a_second_visit(shop):
    business = await shop.business()
    customer = shop.person()
    await shop.choose(customer, business)
    body, asked = await shop.request(customer)
    _, again = await shop.request(customer)
    assert code(again) == 'already_requested'
    shop.businesses[business]['state'] = 'revoked'
    replay = await shop.send(customer, body)
    assert replay.status_code == 200, replay.text
    assert replay.json() == asked.json()
    assert len((await shop.get(customer)).json()['items']) == 1


@pytest.mark.asyncio
async def test_a_retry_that_overtakes_the_first_answer_still_receives_it(shop, monkeypatch):
    business = await shop.business()
    customer = shop.person()
    await shop.choose(customer, business)
    body, asked = await shop.request(customer)
    shop.businesses[business]['state'] = 'revoked'
    route = next(item for item in shop.app.routes if getattr(item, 'path', '') == API + '/commands')
    store = route.endpoint.__globals__['store']
    stored, looked = store.replayed, []

    async def not_yet_saved(pool, command):
        looked.append(command)
        return None if len(looked) == 1 else await stored(pool, command)

    monkeypatch.setattr(store, 'replayed', not_yet_saved)
    replay = await shop.send(customer, body)
    assert replay.status_code == 200, replay.text
    assert replay.json() == asked.json()


@pytest.mark.asyncio
async def test_moving_a_visit_stays_inside_the_same_limits(shop):
    business = await shop.business()
    customer = shop.person()
    await shop.choose(customer, business)
    _, old = await shop.request(customer, '2027-01-02T10:00')
    shop.app.state.appointments_clock = lambda: datetime(2027, 1, 3, tzinfo=timezone.utc)
    for day in range(12, 17):
        _, latest = await shop.request(customer, f'2027-01-{day}T10:00')
        assert latest.status_code == 200, latest.text
    sixth = act(customer, old.json(), 'reschedule', civil_time='2027-01-20T10:00')
    assert code(await shop.send(customer, sixth)) == 'too_many_visits'
    doubled = act(customer, latest.json(), 'reschedule', civil_time='2027-01-12T10:00')
    assert code(await shop.send(customer, doubled)) == 'already_requested'
    moved = act(customer, latest.json(), 'reschedule', civil_time='2027-01-22T10:00')
    assert (await shop.send(customer, moved)).status_code == 200


@pytest.mark.asyncio
async def test_naming_another_customers_choice_says_nothing_about_it(shop):
    business, elsewhere = await shop.business(), await shop.business()
    customer, stranger = shop.person(), shop.person()
    await shop.choose(customer, business)
    body, _ = await shop.request(customer)
    for named in (business, elsewhere):
        probe = {**body, 'actor_id': stranger, 'organization_id': named,
                 'operation_id': str(uuid4()), 'appointment_id': str(uuid4())}
        assert code(await shop.send(stranger, probe)) == 'choice_changed'


@pytest.mark.asyncio
async def test_a_new_choice_of_the_same_business_keeps_the_request_answerable(shop):
    business = await shop.business()
    customer, staff = shop.person(), shop.person(business)
    await shop.choose(customer, business)
    _, asked = await shop.request(customer)
    await shop.choose(customer, business)
    confirmed = await shop.send(staff, act(staff, asked.json(), 'confirm'))
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()['state'] == 'confirmed'


@pytest.mark.asyncio
async def test_a_request_whose_time_has_started_leaves_the_business_list(shop):
    business = await shop.business()
    customer, staff = shop.person(), shop.person(business)
    await shop.choose(customer, business)
    _, asked = await shop.request(customer)
    started = datetime.fromisoformat(asked.json()['instant']) + timedelta(minutes=5)
    shop.app.state.appointments_clock = lambda: started
    assert (await shop.get(staff, f'/business?organization_id={business}')).json() == {'items': []}
    assert len((await shop.get(customer)).json()['items']) == 1


@pytest.mark.asyncio
async def test_beirut_times_never_shift_silently(shop):
    business = await shop.business()
    customer = shop.person()
    await shop.choose(customer, business)
    _, past = await shop.request(customer, '2026-12-31T10:00')
    assert code(past) == 'elapsed'
    _, skipped = await shop.request(customer, '2027-03-28T00:30')
    assert code(skipped) == 'missing_time'
    body, twice = await shop.request(customer, '2027-10-30T23:30')
    candidates = twice.json()['error']['details']['candidates']
    # Clocks in Beirut go back at midnight, so 23:30 happens in summer time and again in winter time.
    assert code(twice) == 'repeated_time'
    assert [datetime.fromisoformat(value) for value in candidates] == [
        datetime(2027, 10, 30, 20, 30, tzinfo=timezone.utc), datetime(2027, 10, 30, 21, 30, tzinfo=timezone.utc)]
    chosen = await shop.send(customer, {**body, 'selected_instant': candidates[1], 'repeated_time_confirmed': True})
    assert chosen.status_code == 200, chosen.text
    assert datetime.fromisoformat(chosen.json()['instant']) == datetime.fromisoformat(candidates[1])
    _, unreadable = await shop.request(customer, duration_minutes=121)
    assert code(unreadable) == 'invalid_request'


@pytest.mark.asyncio
async def test_the_migration_can_run_again(database_owner_url):
    sql = (MODULE / 'migrations/L20_0002_appointments.sql').read_text()
    conn = await asyncpg.connect(database_owner_url)
    try:
        await conn.execute(sql)
        await conn.execute(sql)
        assert await conn.fetchval("SELECT to_regclass('appointment_visits') IS NOT NULL")
    finally:
        await conn.close()


def test_published_examples_match_the_contract():
    data = json.loads(Path(contract.__file__).with_name('fixtures.json').read_text())
    for item in data['commands'].values():
        Command.model_validate(item)
    Visit.model_validate(data['outcomes']['request'])
