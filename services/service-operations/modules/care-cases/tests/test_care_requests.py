"""A customer's saved business choice opens cleaning and bracelet fit, and nobody else's records."""
import json
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import httpx
import pytest
import pytest_asyncio

from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

pytest_plugins = ['bt_runtime.testing']
MODULES = Path(__file__).resolve().parents[2]
CLEANING = '/v1/cleaning'
FIT = '/v1/fit-measurement'
QUOTE = {'process': 'Hand wipe and soft brush', 'limitations': 'Scratches stay', 'lead_time': 'One week',
         'terms': 'Work starts after payment', 'price_minor': 4050}


def bearer(person):
    return {'Authorization': 'Bearer ' + person}


class Shop:
    def __init__(self, app, client):
        self.app, self.client = app, client
        self.people, self.businesses = {}, {}
        self.business_answers = None

    def upstream(self, request):
        if request.url.path == '/internal/v1/principal':
            person = self.people.get(request.headers.get('Authorization', '').removeprefix('Bearer '))
            if person is None:
                return httpx.Response(401)
            selected = request.url.params.get('organization_id')
            if selected and selected not in person['organizations']:
                return httpx.Response(403)
            return httpx.Response(200, json={**person, 'actor': {**person['actor'], 'organization_id': selected}})
        if self.business_answers is not None:
            if self.business_answers == 0:
                return httpx.Response(500)
            self.business_answers -= 1
        found = self.businesses.get(request.url.path.removeprefix('/v1/businesses/'))
        return httpx.Response(200, json=found) if found else httpx.Response(404)

    def person(self, business=None, permissions=('business.jobs.write',)):
        identity = str(uuid4())
        grants = [{'organization_id': business, 'roles': ['dealer'], 'permissions': list(permissions)}] if business else []
        self.people[identity] = {
            'actor': {'subject_id': identity, 'session_id': 'test', 'organization_id': None},
            'roles': ['dealer'] if business else ['buyer'], 'permissions': [],
            'organizations': [business] if business else [], 'organization_grants': grants}
        return identity

    async def business(self, published=True, capabilities=('cleaning', 'bracelet_fit')):
        identity = str(uuid4())
        self.businesses[identity] = {
            'id': identity, 'public_name': 'Atelier Cedar', 'kind': 'dealer', 'state': 'active',
            'platform_onboarded': True, 'authenticated_business': True, 'capabilities': ['sales', 'servicing']}
        async with self.app.state.pool.acquire() as conn:
            await conn.execute("""INSERT INTO directory_profiles(organization_id,revision,capabilities,contact,
                visit_en,visit_ar,scope_en,scope_ar,published)
                VALUES($1,1,$3,'+961 1 000 000','By appointment','By appointment',
                'Servicing','Servicing',$2)""", UUID(identity), published, list(capabilities))
        return identity

    async def choose(self, customer, business):
        """What saving a choice in the directory leaves behind: the choice and its receipt."""
        async with self.app.state.pool.acquire() as conn:
            revision = await conn.fetchval("""INSERT INTO directory_choices(actor_id,id,organization_id,capability,
                purpose,revision,profile_revision) VALUES($1,$2,$3,'cleaning','servicing',1,1)
                ON CONFLICT(actor_id) DO UPDATE SET organization_id=$3,revision=directory_choices.revision+1
                RETURNING revision""", UUID(customer), uuid4(), UUID(business))
            await conn.execute("""INSERT INTO directory_commands(actor_id,command,key,digest,result)
                VALUES($1,'choose',$2,$3,$4::jsonb)""", UUID(customer), str(uuid4()), '0' * 64,
                json.dumps({'organization_id': business, 'revision': revision}))

    async def listed(self, person, business):
        response = await self.get(person, f'{CLEANING}/business?organization_id={business}')
        assert response.status_code == 200, response.text
        return response.json()

    async def write(self, person, business, request_id, revision=1, **changes):
        body = {**QUOTE, **changes, 'quote_id': str(uuid4()), 'request_revision': revision}
        response = await self.post(person, f'{CLEANING}/business/{request_id}/quote?organization_id={business}', body)
        return body['quote_id'], response

    async def approve(self, person, business, request_id, quote_id):
        return await self.post(person, f'{CLEANING}/business/{request_id}/approval?organization_id={business}',
                               {'quote_id': quote_id})

    async def offered(self, customer, case):
        return (await self.get(customer, f"{CLEANING}/requests/{case['request_id']}")).json()['quote']

    async def get(self, person, path):
        return await self.client.get(path, headers=bearer(person))

    async def post(self, person, path, body):
        return await self.client.post(path, json=body, headers=bearer(person))

    async def case(self, customer):
        return (await self.get(customer, '/v1/care-cases/current')).json()['case']

    async def cleaning(self, customer, case, action='request', quote=None):
        read = (await self.get(customer, f"{CLEANING}/requests/{case['request_id']}")).json()
        record = read['record']
        body = {**read['binding'], 'operation_id': str(uuid4()), 'action': action,
                'expected_revision': record['revision'] if record else 0, 'areas': ['bracelet', 'case'],
                'condition': 'Light marks', 'preservation_limits': 'Leave the dial', 'assessment_permission': True,
                'no_submersion_promise': True, 'no_movement_service': True, 'no_polishing': True,
                'quote_id': quote['quote_id'] if quote else None,
                'quote_revision': quote['quote_revision'] if quote else None,
                'terms_revision': quote['terms_revision'] if quote else None}
        return await self.post(customer, f"{CLEANING}/requests/{case['request_id']}", body)


def code(response):
    return response.json()['error']['code']


@pytest_asyncio.fixture
async def shop(database_url):
    app = create_app(Settings(database_url=database_url, service_name='service-operations'))
    app.state.pool = await db.create_pool(database_url)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations')
    built = Shop(app, client)
    app.state.l23_care_identity = DependencyClient('identity', 'http://identity',
                                                   transport=httpx.MockTransport(built.upstream))
    try:
        yield built
    finally:
        await client.aclose()
        await app.state.pool.close()


@pytest.mark.asyncio
async def test_the_saved_business_choice_names_the_care_request(shop):
    business, hidden = await shop.business(), await shop.business(published=False)
    customer, other = shop.person(), shop.person()
    assert await shop.case(customer) is None
    await shop.choose(customer, business)
    case = await shop.case(customer)
    assert case['organization_id'] == business and case['customer_id'] == customer
    assert case['business_name'] == 'Atelier Cedar'
    assert case == await shop.case(customer)
    assert await shop.case(other) is None
    await shop.choose(customer, hidden)
    assert await shop.case(customer) is None
    assert (await shop.client.get('/v1/care-cases/current')).status_code == 401


@pytest.mark.asyncio
async def test_a_customer_accepts_a_quote_that_two_people_prepared(shop):
    business, elsewhere = await shop.business(), await shop.business()
    customer, other = shop.person(), shop.person()
    writer, approver = shop.person(business), shop.person(business)
    reader = shop.person(business, ('business.records.read',))
    outsider = shop.person(elsewhere)
    await shop.choose(customer, business)
    case = await shop.case(customer)
    asked = await shop.cleaning(customer, case)
    assert asked.status_code == 200, asked.text
    assert (await shop.get(other, f"{CLEANING}/requests/{case['request_id']}")).status_code == 403

    base = f"{CLEANING}/business"
    mine = f"?organization_id={business}"
    listed = await shop.get(reader, base + mine)
    assert listed.status_code == 200, listed.text
    item = listed.json()['items'][0]
    assert item['request_id'] == case['request_id'] and item['quote'] is None and customer not in listed.text
    assert (await shop.get(customer, base + mine)).status_code == 403
    assert (await shop.get(outsider, base + mine)).status_code == 403
    assert (await shop.get(outsider, f'{base}?organization_id={elsewhere}')).json()['items'] == []

    path = f"{base}/{case['request_id']}"
    body = {**QUOTE, 'quote_id': str(uuid4()), 'request_revision': item['revision']}
    assert (await shop.post(reader, path + '/quote' + mine, body)).status_code == 403
    stolen = await shop.post(outsider, f'{path}/quote?organization_id={elsewhere}', body)
    assert stolen.status_code == 403
    written = await shop.post(writer, path + '/quote' + mine, body)
    assert written.status_code == 200, written.text
    assert (await shop.post(writer, path + '/quote' + mine, body)).status_code == 200
    changed = await shop.post(writer, path + '/quote' + mine, {**body, 'price_minor': 1})
    assert code(changed) == 'operation_conflict'

    read = (await shop.get(customer, f"{CLEANING}/requests/{case['request_id']}")).json()
    assert read['quote'] is None, 'an unapproved quote stays inside the business'
    approval = {'quote_id': body['quote_id']}
    assert code(await shop.post(writer, path + '/approval' + mine, approval)) == 'second_person_required'
    approved = await shop.post(approver, path + '/approval' + mine, approval)
    assert approved.status_code == 200, approved.text
    assert (await shop.post(approver, path + '/approval' + mine, approval)).status_code == 200

    quote = (await shop.get(customer, f"{CLEANING}/requests/{case['request_id']}")).json()['quote']
    assert quote['total_minor'] == 4050 and quote['business_fee_minor'] == 203 and quote['buyer_fee_minor'] == 0
    accepted = await shop.cleaning(customer, case, 'accept', quote)
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()['state'] == 'accepted'
    after = (await shop.get(writer, base + mine)).json()['items'][0]
    assert after['state'] == 'accepted' and after['quote']['approved'] is True
    late = await shop.post(writer, path + '/quote' + mine,
                           {**QUOTE, 'quote_id': str(uuid4()), 'request_revision': after['revision']})
    assert code(late) == 'accepted_scope_locked'


async def request_with_staff(shop):
    business = await shop.business()
    customer, writer, approver = shop.person(), shop.person(business), shop.person(business)
    await shop.choose(customer, business)
    case = await shop.case(customer)
    assert (await shop.cleaning(customer, case)).status_code == 200
    return business, customer, writer, approver, case


@pytest.mark.asyncio
async def test_only_the_newest_unexpired_quote_can_be_approved_and_accepted(shop):
    business, customer, writer, approver, case = await request_with_staff(shop)
    request = case['request_id']
    first, _ = await shop.write(writer, business, request)
    assert (await shop.approve(approver, business, request, first)).status_code == 200
    assert (await shop.offered(customer, case))['total_minor'] == 4050
    second, _ = await shop.write(writer, business, request, price_minor=5000)
    assert await shop.offered(customer, case) is None, 'a replaced quote is withdrawn'
    third, _ = await shop.write(writer, business, request, price_minor=6000)
    assert code(await shop.approve(approver, business, request, second)) == 'stale_quote'
    async with shop.app.state.pool.acquire() as conn:
        await conn.execute("UPDATE l21_cleaning_quotes SET expires_at=now()-interval '1 minute' WHERE quote_id=$1",
                           UUID(third))
    assert code(await shop.approve(approver, business, request, third)) == 'stale_quote'
    assert (await shop.listed(writer, business))['items'][0]['quote'] is None
    assert await shop.offered(customer, case) is None


@pytest.mark.asyncio
async def test_a_former_business_loses_open_requests_and_they_never_reopen(shop):
    business, customer, writer, approver, case = await request_with_staff(shop)
    request = case['request_id']
    await shop.choose(customer, business)
    assert await shop.case(customer) == case, 'saving the same business again keeps the request'
    quote, written = await shop.write(writer, business, request)
    assert written.status_code == 200, written.text
    await shop.choose(customer, await shop.business())
    assert (await shop.listed(writer, business))['items'] == []
    assert code(await shop.approve(approver, business, request, quote)) == 'stale_source'
    assert code((await shop.write(writer, business, request))[1]) == 'stale_source'
    await shop.choose(customer, business)
    again = await shop.case(customer)
    assert again['request_id'] != request and again['watch_id'] != case['watch_id']
    assert (await shop.listed(writer, business))['items'] == []
    assert (await shop.get(customer, f'{CLEANING}/requests/{request}')).status_code == 403


@pytest.mark.asyncio
async def test_an_accepted_agreement_stays_readable_after_the_customer_moves_on(shop):
    business, customer, writer, approver, case = await request_with_staff(shop)
    quote, _ = await shop.write(writer, business, case['request_id'])
    assert (await shop.approve(approver, business, case['request_id'], quote)).status_code == 200
    accepted = await shop.cleaning(customer, case, 'accept', await shop.offered(customer, case))
    assert accepted.status_code == 200, accepted.text
    await shop.choose(customer, await shop.business())
    kept = (await shop.listed(writer, business))['items']
    assert [item['state'] for item in kept] == ['accepted'] and kept[0]['quote']['price_minor'] == 4050


@pytest.mark.asyncio
async def test_cleaning_and_fit_need_a_profile_that_offers_them(shop):
    business = await shop.business(capabilities=('maintenance',))
    customer, writer = shop.person(), shop.person(business)
    await shop.choose(customer, business)
    case = await shop.case(customer)
    assert case['capabilities'] == ['maintenance']
    assert (await shop.get(customer, f"{CLEANING}/requests/{case['request_id']}")).status_code == 403
    listed = await shop.listed(writer, business)
    assert listed['offers'] is False and listed['items'] == []
    query = f"subject_id={customer}&watch_id={case['watch_id']}&organization_id={business}"
    assert (await shop.get(customer, f'{FIT}/context?{query}')).status_code == 403


@pytest.mark.asyncio
async def test_a_business_that_stops_offering_cleaning_cannot_quote(shop):
    business, customer, writer, approver, case = await request_with_staff(shop)
    quote, _ = await shop.write(writer, business, case['request_id'])
    async with shop.app.state.pool.acquire() as conn:
        await conn.execute("UPDATE directory_profiles SET capabilities='{maintenance}' WHERE organization_id=$1",
                           UUID(business))
    assert (await shop.listed(writer, business))['items'] == []
    assert code(await shop.approve(approver, business, case['request_id'], quote)) == 'stale_source'
    assert code((await shop.write(writer, business, case['request_id']))[1]) == 'stale_source'


@pytest.mark.asyncio
@pytest.mark.parametrize('change', [{'state': 'revoked', 'platform_onboarded': False, 'authenticated_business': False},
                                    {'capabilities': ['sales']}])
async def test_a_business_that_loses_official_status_takes_no_more_care_work(shop, change):
    business, customer, writer, approver, case = await request_with_staff(shop)
    request = case['request_id']
    quote, written = await shop.write(writer, business, request)
    assert written.status_code == 200, written.text
    shop.businesses[business].update(change)
    assert await shop.case(customer) is None
    assert (await shop.get(customer, f'{CLEANING}/requests/{request}')).status_code == 403
    listed = await shop.listed(writer, business)
    assert listed['offers'] is False and listed['items'] == []
    assert code((await shop.write(writer, business, request))[1]) == 'not_official'
    assert code(await shop.approve(approver, business, request, quote)) == 'not_official'
    query = f"subject_id={customer}&watch_id={case['watch_id']}&organization_id={business}"
    assert (await shop.get(customer, f'{FIT}/context?{query}')).status_code == 403


@pytest.mark.asyncio
async def test_a_saved_quote_is_not_reported_as_failed_when_identity_goes_quiet(shop):
    business, customer, writer, approver, case = await request_with_staff(shop)
    shop.business_answers = 1
    quote, written = await shop.write(writer, business, case['request_id'])
    assert written.status_code == 200, written.text
    shop.business_answers = 1
    approved = await shop.approve(approver, business, case['request_id'], quote)
    assert approved.status_code == 200, approved.text


@pytest.mark.asyncio
@pytest.mark.parametrize('answer', [{'capabilities': 'no_servicing'}, {'id': 'another business'},
                                    {'platform_onboarded': 'yes'}, {'state': None}])
async def test_care_stops_when_identity_cannot_confirm_the_business(shop, answer):
    business, customer, writer, approver, case = await request_with_staff(shop)
    shop.businesses[business].update(answer)
    assert (await shop.get(customer, '/v1/care-cases/current')).status_code == 503
    assert (await shop.get(customer, f"{CLEANING}/requests/{case['request_id']}")).status_code == 503
    assert (await shop.write(writer, business, case['request_id']))[1].status_code == 503


@pytest.mark.asyncio
async def test_cleaning_tables_survive_a_second_run(database_owner_url):
    connection = await asyncpg.connect(database_owner_url)
    try:
        for name in ('L21_0001_cleaning.sql', 'L21_0002_cleaning_quotes.sql'):
            await connection.execute((MODULES / 'cleaning' / 'migrations' / name).read_text())
        assert await connection.fetchval("SELECT to_regclass('l21_cleaning_quotes') IS NOT NULL")
    finally:
        await connection.close()


@pytest.mark.asyncio
async def test_a_wrist_measurement_stays_with_the_customer_and_the_chosen_business(shop):
    business, next_business = await shop.business(), await shop.business()
    customer, other = shop.person(), shop.person()
    await shop.choose(customer, business)
    case = await shop.case(customer)
    scope = {'subject_id': customer, 'watch_id': case['watch_id'], 'organization_id': business}
    query = '&'.join(f'{name}={value}' for name, value in scope.items())
    opened = await shop.get(customer, f'{FIT}/context?{query}')
    assert opened.status_code == 200, opened.text
    assert opened.json()['record'] is None
    body = {**scope, 'schema_version': 'fit-measurement.v1', 'operation_id': str(uuid4()), 'expected_revision': 0,
            'source_revision': opened.json()['source_revision'], 'circumference': '17.5', 'unit': 'cm',
            'method': 'tape', 'source': 'buyer_measured', 'target': 'comfortable', 'final_fit_pass': False}
    saved = await shop.post(customer, f'{FIT}/records', body)
    assert saved.status_code == 200, saved.text
    assert saved.json()['circumference_mm'] == 175 and saved.json()['final_fit_pass'] is False
    assert (await shop.post(customer, f'{FIT}/records', body)).json() == saved.json()
    assert (await shop.get(other, f'{FIT}/context?{query}')).status_code == 403
    assert (await shop.post(other, f'{FIT}/records', {**body, 'operation_id': str(uuid4())})).status_code == 403
    await shop.choose(customer, next_business)
    assert (await shop.get(customer, f'{FIT}/context?{query}')).status_code == 403
