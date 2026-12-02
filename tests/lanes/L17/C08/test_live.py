"""The live brand assessment mount and the business jobs list, over real PostgreSQL and fixture providers."""
import base64
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID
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

ROOT = Path(__file__).resolve().parents[4]
MODULES = ROOT / 'services/service-operations/modules'
ORG = '17000000-0000-4000-8000-000000000001'
OTHER_ORG = '17000000-0000-4000-8000-000000000002'
STAFF = '17000000-0000-4000-8000-000000000003'
NEXT = '17000000-0000-4000-8000-000000000004'
WATCH = '17000000-0000-4000-8000-000000000005'
APPROVER = '17000000-0000-4000-8000-000000000006'
QUALITY = '17000000-0000-4000-8000-000000000007'
REQUESTS = ['17000000-0000-4000-8000-00000000010' + str(n) for n in (3, 2, 1)]
REQUEST = REQUESTS[0]
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
ACTORS = {'staff': STAFF, 'next': NEXT, 'records-only': STAFF, 'other-business': STAFF, 'assess-only': STAFF}


def principal(token, organization):
    permissions = {'records-only': ['business.records.read'], 'assess-only': ['business.jobs.write']}.get(
        token, ['business.jobs.write', 'business.records.read'])
    org = OTHER_ORG if token == 'other-business' else organization
    return {'actor': {'subject_id': ACTORS[token], 'organization_id': org, 'session_id': 'fixture'}, 'roles': ['brand'],
            'permissions': [], 'organizations': [org],
            'organization_grants': [{'organization_id': org, 'permissions': permissions, 'roles': ['technical_staff']}]}


def configuration():
    return {'base_model': 'base', 'caliber': 'caliber',
            'selections': {name: {'option_id': name + '-option', 'option_revision': 1}
                           for name in ('color', 'material', 'dial', 'sophistication', 'movement')}}


class Providers:
    def __init__(self):
        self.revision = 1
        self.assessor = STAFF
        self.status = {}
        self.official = True
        self.catalog_calls = []
        # Orders' accepted jobs for this business; None means Orders refuses this member here, as it does without access.
        self.work = None
        self.work_page = 2
        self.orders_calls = []
        # The watch Catalog lists as bound to each request; ... means Catalog answers without that fact.
        self.bound_watch = ...

    def respond(self, request):
        path = request.url.path
        for prefix, status in self.status.items():
            if path.startswith(prefix):
                return httpx.Response(status)
        token = request.headers.get('Authorization', '').removeprefix('Bearer ')
        if path == '/internal/v1/principal':
            return httpx.Response(200, json=principal(token, request.url.params['organization_id']))
        if path.startswith('/v1/businesses/'):
            return httpx.Response(200, json={'id': path.rsplit('/', 1)[1], 'kind': 'brand', 'state': 'active', 'platform_onboarded': True,
                                             'authenticated_business': True, 'capabilities': ['customization']})
        if path.startswith('/v1/directory/providers/'):
            return httpx.Response(200, json={'organization_id': path.rsplit('/', 1)[1], 'official': self.official, 'active': True, 'kind': 'brand'})
        if path.startswith('/internal/v2/customization-requests/'):
            claims = jwt.decode(token, KEY.public_key(), algorithms=['RS256'], audience='catalog', issuer='beirut-time-identity')
            assert claims['type'] == 'service' and claims['sub'] == 'service-operations'
            subject = path.split('/')[4]
            if path.endswith('/bindings'):
                return httpx.Response(200, json={'request_id': subject, 'request_revision': self.revision, 'assessor_id': self.assessor,
                                                 'watch_id': WATCH, 'approver_id': APPROVER, 'quality_reviewer_id': QUALITY})
            return httpx.Response(200, json={'id': subject, 'revision': self.revision, 'brand_id': ORG, 'status': 'submitted',
                                             'configuration': configuration()})
        if path == '/v2/customization-requests':
            self.catalog_calls.append(dict(request.url.params))
            assert request.url.params['organization_id'] == ORG and token in ('staff', 'assess-only')
            before = request.url.params.get('before')
            limit = int(request.url.params['limit'])
            start = REQUESTS.index(before) + 1 if before else 0
            chosen = REQUESTS[start:start + limit]
            following = chosen[-1] if start + limit < len(REQUESTS) else None
            created = datetime(2026, 11, 20, tzinfo=timezone.utc)
            bound = {} if self.bound_watch is ... else {'bound_watch_id': self.bound_watch}
            return httpx.Response(200, json={'items': [{'id': item, 'revision': 1, 'created_at': (created - timedelta(days=index)).isoformat(), **bound}
                                                       for index, item in enumerate(chosen)], 'next_cursor': following})
        if path == '/v1/work-authority/jobs':
            return self.orders(request, token)
        return httpx.Response(404)

    def orders(self, request, token):
        """Orders' accepted-jobs list: newest first, an opaque cursor after each job, its own error envelope."""
        self.orders_calls.append(dict(request.url.params))
        if self.work is None or request.url.params['organization_id'] != ORG:
            return httpx.Response(403, json={'error': {'code': 'access_denied', 'message': 'Denied.', 'request_id': 'fixture', 'details': None}})
        cursor = request.url.params.get('cursor')
        listed = [{**item, 'cursor': 'after-' + item['id']} for item in self.work]
        positions = [item['cursor'] for item in listed]
        if cursor is not None and cursor not in positions:
            return httpx.Response(422, json={'error': {'code': 'invalid_cursor', 'message': 'Start again.', 'request_id': 'fixture', 'details': None}})
        start = positions.index(cursor) + 1 if cursor else 0
        size = min(int(request.url.params['limit']), self.work_page)
        chosen = listed[start:start + size]
        return httpx.Response(200, json={'items': chosen, 'next_cursor': chosen[-1]['cursor'] if start + size < len(listed) else None})


def work_job(number, payment='paid_held', custody=True, held=False):
    return {'id': str(UUID(int=7000 + number)), 'watch_id': str(UUID(int=7100 + number)), 'order_kind': 'service', 'payment_state': payment,
            'custody': custody, 'held': held, 'created_at': (datetime(2026, 11, 25, tzinfo=timezone.utc) - timedelta(hours=number)).isoformat()}


@pytest_asyncio.fixture
async def live(database_url, database_owner_url, monkeypatch):
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', PEM)
    await db.migrate(database_owner_url, MODULES)
    app = create_app(Settings(database_url=database_url, modules_path=MODULES, service_name='service-operations'))
    app.state.pool = await db.create_pool(database_url)
    providers = Providers()
    app.state.l17_clients = {name: DependencyClient(name, 'http://fixture', transport=httpx.MockTransport(providers.respond))
                             for name in ('identity', 'catalog', 'service-operations', 'orders')}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations') as client:
        yield client, app, providers
    for item in app.state.l17_clients.values():
        await item.aclose()
    await app.state.pool.close()


def auth(token='staff'):
    return {'Authorization': 'Bearer ' + token}


def command(**changes):
    return {**dict(schema_version='brand-assessment.v1', operation_id='operation-1', subject_id=REQUEST, watch_id=WATCH,
                   actor_id=STAFF, organization_id=ORG, expected_revision=0, request_revision=1, assignment_revision=0,
                   capability_revision=1, kind='claim'), **changes}


async def post(client, body, token='staff', organization=ORG):
    return await client.post(f'/v1/brand-assessments/{body["subject_id"]}/commands', params={'organization_id': organization},
                             headers=auth(token), json=body)


async def count(app, table):
    async with app.state.pool.acquire() as conn:
        return await conn.fetchval(f'SELECT count(*) FROM {table}')


@pytest.mark.asyncio
async def test_live_mount_serves_read_claim_and_lookup(live):
    client, app, providers = live
    read = await client.get(f'/v1/brand-assessments/{REQUEST}', params={'organization_id': ORG}, headers=auth())
    assert read.status_code == 200, read.text
    assert read.json()['state'] == 'submitted' and read.json()['current_watch_id'] == WATCH
    claimed = await post(client, command())
    assert claimed.status_code == 200, claimed.text
    assert claimed.json()['claimant'] == STAFF and claimed.json()['state'] == 'claimed'
    assert (await post(client, command())).json() == claimed.json()
    found = await client.get(f'/v1/brand-assessments/{REQUEST}/operations/operation-1', params={'organization_id': ORG}, headers=auth())
    assert found.status_code == 200 and found.json()['operation_id'] == 'operation-1'
    missing = await client.get(f'/v1/brand-assessments/{REQUEST}/operations/operation-9', params={'organization_id': ORG}, headers=auth())
    assert missing.status_code == 404
    assert await count(app, 'l17_assessment_records') == 1 and await count(app, 'l17_assessment_history') == 1


@pytest.mark.asyncio
async def test_business_is_selected_explicitly_and_never_crossed(live):
    client, app, providers = live
    assert (await client.get(f'/v1/brand-assessments/{REQUEST}', headers=auth())).status_code == 403
    assert (await client.get(f'/v1/brand-assessments/{REQUEST}', params={'organization_id': 'not-a-business'}, headers=auth())).status_code == 422
    assert (await client.get(f'/v1/brand-assessments/{REQUEST}', params={'organization_id': ORG})).status_code == 401
    crossed = await post(client, command(), token='other-business')
    assert crossed.status_code == 403
    assert (await post(client, command(organization_id=OTHER_ORG), organization=OTHER_ORG)).status_code == 403
    assert await count(app, 'l17_assessment_receipts') == 0


@pytest.mark.asyncio
async def test_assigned_assessor_is_the_technical_qualification(live):
    client, app, providers = live
    providers.assessor = NEXT
    refused = await post(client, command())
    assert refused.status_code == 403 and refused.json()['error']['code'] == 'denied'
    providers.assessor = None
    waiting = await post(client, command())
    assert waiting.status_code == 409 and waiting.json()['error']['code'] == 'awaiting_people'
    no_grant = await post(client, command(), token='records-only')
    assert no_grant.status_code == 403
    providers.assessor = STAFF
    assert (await post(client, command(), token='assess-only')).status_code == 200


@pytest.mark.asyncio
async def test_request_revision_is_the_capability_revision(live):
    client, app, providers = live
    assert (await post(client, command())).status_code == 200
    providers.revision = 2
    current = (await client.get(f'/v1/brand-assessments/{REQUEST}', params={'organization_id': ORG}, headers=auth())).json()
    assert current['state'] == 'revised'
    assert current['current_request_revision'] == 2 and current['current_capability_revision'] == 2
    stale = await post(client, command(operation_id='operation-2', request_revision=2, capability_revision=1, expected_revision=1, assignment_revision=1))
    assert stale.status_code == 409 and stale.json()['error']['code'] == 'stale'


@pytest.mark.asyncio
async def test_provider_outage_or_missing_service_key_is_unavailable(live, monkeypatch):
    client, app, providers = live
    for prefix in ('/internal/v2/customization-requests/', '/v1/businesses/'):
        providers.status = {prefix: 503}
        answer = await post(client, command())
        assert answer.status_code == 503 and answer.json()['error']['code'] == 'unavailable'
    providers.status = {'/internal/v2/customization-requests/': 401}
    assert (await post(client, command())).status_code == 503
    providers.status = {'/internal/v1/principal': 503}
    assert (await post(client, command())).status_code == 503
    providers.status = {}
    monkeypatch.delenv('BT_SERVICE_AUTH_PRIVATE_KEY')
    assert (await post(client, command())).status_code == 503
    assert await count(app, 'l17_assessment_receipts') == 0


@pytest.mark.asyncio
async def test_reassigned_assessor_lapses_the_old_claim(live):
    client, app, providers = live
    assert (await post(client, command())).status_code == 200
    providers.assessor = NEXT
    seen = await client.get(f'/v1/brand-assessments/{REQUEST}', params={'organization_id': ORG}, headers=auth('next'))
    assert seen.status_code == 200 and seen.json()['state'] == 'revised'
    taken = await post(client, command(operation_id='operation-2', actor_id=NEXT, expected_revision=1, assignment_revision=1), token='next')
    assert taken.status_code == 200, taken.text
    assert taken.json()['claimant'] == NEXT and taken.json()['assignment_revision'] == 2
    assert (await client.get(f'/v1/brand-assessments/{REQUEST}', params={'organization_id': ORG}, headers=auth())).status_code == 403


@pytest.mark.asyncio
async def test_live_correction_is_unavailable_and_writes_nothing(live):
    client, app, providers = live
    assert (await post(client, command())).status_code == 200
    correction = await post(client, command(operation_id='operation-2', kind='correct', reason='Revise the finish',
                                            expected_revision=1, assignment_revision=1))
    assert correction.status_code == 503 and correction.json()['error']['code'] == 'unavailable'
    assert await count(app, 'l17_assessment_receipts') == 1
    assert await count(app, 'l17_assessment_outbox') == 0
    assert await count(app, 'l17_assessment_history') == 1


async def seed_intakes(app, organization, count_, start=datetime(2026, 11, 10, tzinfo=timezone.utc)):
    async with app.state.pool.acquire() as conn:
        for index in range(count_):
            await conn.execute('''INSERT INTO technical_intakes(id,organization_id,order_id,author_id,state,custody_receipt_id,custody_revision,
                received_at,private_record,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'{}'::jsonb,$9)''',
                UUID(int=index + 1 + (1000 if organization == OTHER_ORG else 0)), UUID(organization), UUID(int=index + 5000 + (1000 if organization == OTHER_ORG else 0)),
                UUID(STAFF), 'received' if index == 0 else 'awaiting_intake', UUID(int=9000 + index) if index == 0 else None,
                1 if index == 0 else None, start if index == 0 else None, start + timedelta(hours=index))


async def seed_record(app, subject, state, organization=ORG):
    async with app.state.pool.acquire() as conn:
        await conn.execute('INSERT INTO l17_assessment_records(subject_id,organization_id,body) VALUES($1,$2,$3::jsonb)',
                           subject, organization, json.dumps({'state': state, 'request_revision': 1, 'organization_id': organization}))


async def jobs(client, token='staff', **params):
    return await client.get('/v1/business-jobs', params={'organization_id': ORG, **params}, headers=auth(token))


@pytest.mark.asyncio
async def test_jobs_list_open_assessments_then_intakes_across_pages(live):
    client, app, providers = live
    await seed_record(app, REQUESTS[0], 'claimed')
    await seed_record(app, REQUESTS[2], 'assessed')
    await seed_intakes(app, ORG, 3)
    await seed_intakes(app, OTHER_ORG, 2)
    first = await jobs(client, limit=2)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body['kinds'] == ['assessment', 'intake']
    assert [(item['kind'], item['id'], item['status']) for item in body['items']] == [
        ('assessment', REQUESTS[0], 'claimed'), ('assessment', REQUESTS[1], 'submitted')]
    assert body['items'][0]['reference'] == REQUESTS[0] and 'name' not in body['items'][0]
    second = (await jobs(client, limit=2, cursor=body['next_cursor'])).json()
    assert [(item['kind'], item['status']) for item in second['items']] == [('intake', 'awaiting_intake'), ('intake', 'awaiting_intake')]
    assert [item['reference'] for item in second['items']] == [str(UUID(int=5002)), str(UUID(int=5001))]
    third = (await jobs(client, limit=2, cursor=second['next_cursor'])).json()
    assert [(item['kind'], item['status'], item['reference']) for item in third['items']] == [('intake', 'received', str(UUID(int=5000)))]
    assert third['next_cursor'] is None
    assert providers.catalog_calls[1]['before'] == REQUESTS[1]


@pytest.mark.asyncio
async def test_jobs_show_a_request_moved_to_another_watch_as_revised(live):
    client, app, providers = live
    assert (await post(client, command())).status_code == 200
    for bound, status in ((WATCH, 'claimed'), (str(UUID(int=7999)), 'revised'), (None, 'revised')):
        providers.bound_watch = bound
        listed = (await jobs(client, limit=1)).json()['items']
        assert [(item['id'], item['status']) for item in listed] == [(REQUESTS[0], status)]


@pytest.mark.asyncio
async def test_jobs_fill_a_page_across_kinds(live):
    client, app, providers = live
    await seed_intakes(app, ORG, 2)
    page = (await jobs(client, limit=4)).json()
    assert [item['kind'] for item in page['items']] == ['assessment', 'assessment', 'assessment', 'intake']
    rest = (await jobs(client, limit=4, cursor=page['next_cursor'])).json()
    assert [item['reference'] for item in rest['items']] == [str(UUID(int=5000))] and rest['next_cursor'] is None


@pytest.mark.asyncio
async def test_jobs_kinds_follow_grants_catalog_and_provider(live):
    client, app, providers = live
    await seed_intakes(app, ORG, 1)
    records_only = (await jobs(client, token='records-only')).json()
    assert records_only['kinds'] == ['intake'] and providers.catalog_calls == []
    assess_only = (await jobs(client, token='assess-only')).json()
    assert assess_only['kinds'] == ['assessment'] and all(item['kind'] == 'assessment' for item in assess_only['items'])
    providers.status = {'/v2/customization-requests': 403}
    refused = (await jobs(client)).json()
    assert refused['kinds'] == ['intake'] and [item['kind'] for item in refused['items']] == ['intake']
    providers.official = False
    assert (await jobs(client)).status_code == 403
    providers.status = {'/v2/customization-requests': 503}
    providers.official = True
    assert (await jobs(client)).status_code == 503
    providers.status = {}
    assert (await jobs(client, token='other-business')).status_code == 403


@pytest.mark.asyncio
async def test_jobs_reject_a_forged_cursor(live):
    client, app, providers = live
    forged = base64.urlsafe_b64encode(json.dumps({'k': 'intake', 'at': 'yesterday', 'id': 'x'}).encode()).decode()
    for cursor in ('not-a-cursor', forged, base64.urlsafe_b64encode(b'{"k":"assessment"}').decode()):
        assert (await jobs(client, cursor=cursor)).status_code == 422
    assert (await jobs(client, limit=51)).status_code == 422


@pytest.mark.asyncio
async def test_jobs_end_with_accepted_orders_work_across_pages(live):
    client, app, providers = live
    await seed_intakes(app, ORG, 1)
    providers.work = [work_job(1, held=True), work_job(2, custody=False), work_job(3, payment='pending'), work_job(4)]
    pages, cursor = [], None
    while True:
        response = await jobs(client, limit=2, **({'cursor': cursor} if cursor else {}))
        assert response.status_code == 200, response.text
        body = response.json()
        assert body['kinds'] == ['assessment', 'intake', 'work']
        pages.append([(item['kind'], item['status']) for item in body['items']])
        cursor = body['next_cursor']
        if cursor is None:
            break
    assert pages == [[('assessment', 'submitted'), ('assessment', 'submitted')], [('assessment', 'submitted'), ('intake', 'received')],
                     [('work', 'work_held'), ('work', 'work_awaiting_custody')], [('work', 'work_awaiting_payment'), ('work', 'work_authorized')]]
    assert all(call['organization_id'] == ORG and call['limit'] == '50' for call in providers.orders_calls)
    assert [call.get('cursor') for call in providers.orders_calls][-2:] == [None, 'after-' + str(UUID(int=7002))]


@pytest.mark.asyncio
async def test_jobs_resume_after_the_last_shown_job_when_a_newer_one_arrives(live):
    # Regression: a position counted inside an Orders page repeated a shown job after a newer one arrived.
    client, app, providers = live
    providers.status = {'/v2/customization-requests': 403}
    providers.official = False
    providers.work = [work_job(n) for n in range(1, 4)]
    providers.work_page = 50
    first = (await jobs(client, limit=2)).json()
    assert first['kinds'] == ['work'] and [item['reference'] for item in first['items']] == [str(UUID(int=7001)), str(UUID(int=7002))]
    providers.work = [work_job(0), *providers.work]
    rest = (await jobs(client, limit=2, cursor=first['next_cursor'])).json()
    assert [item['reference'] for item in rest['items']] == [str(UUID(int=7003))] and rest['next_cursor'] is None
    assert [call.get('cursor') for call in providers.orders_calls] == [None, 'after-' + str(UUID(int=7002))]


@pytest.mark.asyncio
async def test_jobs_show_held_while_a_hold_is_unconfirmed(live):
    # Regression: a job paused by a hold Orders had not confirmed was listed as ready for work.
    client, app, providers = live
    providers.status = {'/v2/customization-requests': 403}
    providers.official = False
    providers.work = [work_job(1), work_job(2), work_job(3)]
    async with app.state.pool.acquire() as conn:
        for number, organization, paused in ((1, ORG, True), (2, OTHER_ORG, True), (3, ORG, False)):
            await conn.execute('INSERT INTO l19_authorized_work_jobs(subject_id,organization_id,revision,paused) VALUES($1,$2,1,$3)',
                               UUID(int=7000 + number), UUID(organization), paused)
    page = (await jobs(client)).json()
    assert [item['status'] for item in page['items']] == ['work_held', 'work_authorized', 'work_authorized']


@pytest.mark.asyncio
async def test_jobs_work_kind_follows_orders(live):
    client, app, providers = live
    await seed_intakes(app, ORG, 1)
    hidden = (await jobs(client)).json()
    assert hidden['kinds'] == ['assessment', 'intake'] and all(item['kind'] != 'work' for item in hidden['items'])
    providers.work = []
    assert (await jobs(client)).json()['kinds'] == ['assessment', 'intake', 'work']
    providers.status = {'/v1/work-authority/jobs': 503}
    assert (await jobs(client)).status_code == 503
    providers.status = {}
    providers.work = [{**work_job(1), 'held': 'yes'}]
    assert (await jobs(client)).status_code == 503
    providers.work = [{**work_job(1), 'created_at': '2026-11-25T00:00:00'}]
    assert (await jobs(client)).status_code == 503


@pytest.mark.asyncio
async def test_jobs_reject_a_forged_work_cursor(live):
    client, app, providers = live
    providers.work = [work_job(1)]
    def encoded(state):
        return base64.urlsafe_b64encode(json.dumps(state).encode()).decode().rstrip('=')
    for state in ({'k': 'work'}, {'k': 'work', 'cursor': ''}, {'k': 'work', 'cursor': 7},
                  {'k': 'work', 'cursor': 'x' * 201}, {'k': 'work', 'cursor': None, 'skip': 0}):
        assert (await jobs(client, cursor=encoded(state))).status_code == 422
    assert (await jobs(client, cursor=encoded({'k': 'work', 'cursor': 'forged'}))).status_code == 422
