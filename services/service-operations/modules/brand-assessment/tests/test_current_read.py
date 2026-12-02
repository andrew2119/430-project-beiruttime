"""Catalog and Pricing read one recorded brand assessment by its id, checked against fresh Catalog facts.

Regression for F46/F47: Approve and Reject stayed off because no service answered
GET /internal/v1/brand-assessments/{id}/current, so Catalog read it as unavailable.
The business jobs list keeps a feasible assessed request reachable, because staff send its quote from there.
"""
import asyncio
import time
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
from bt_runtime.modules import discover

MODULES = Path(__file__).resolve().parents[2]
ORG = '17000000-0000-4000-8000-000000000001'
STAFF = '17000000-0000-4000-8000-000000000003'
NEXT = '17000000-0000-4000-8000-000000000004'
WATCH = '17000000-0000-4000-8000-000000000005'
REPLACEMENT_WATCH = '17000000-0000-4000-8000-000000000009'
APPROVER = '17000000-0000-4000-8000-000000000006'
QUALITY = '17000000-0000-4000-8000-000000000007'
BUYER = '17000000-0000-4000-8000-000000000008'
REQUEST = '17000000-0000-4000-8000-000000000103'
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
PUBLIC = KEY.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
ISSUER = 'beirut-time-identity'


class Catalog:
    """Identity and Catalog as the module sees them: the member's principal and the request's current facts."""

    def __init__(self):
        self.revision = 1
        self.assessor = STAFF
        self.approver = APPROVER
        self.watch = WATCH
        self.down = False
        self.missing_path = None
        self.invalid_json_path = None
        self.omitted_binding_field = None
        self.before_bindings = None

    async def respond(self, request):
        path = request.url.path
        token = request.headers.get('Authorization', '').removeprefix('Bearer ')
        if path == '/internal/v1/principal':
            organization = request.url.params['organization_id']
            return httpx.Response(200, json={
                'actor': {'subject_id': STAFF, 'organization_id': organization, 'session_id': 'fixture'},
                'roles': ['brand'], 'permissions': [], 'organizations': [organization],
                'organization_grants': [{'organization_id': organization, 'roles': ['technical_staff'],
                                         'permissions': ['business.jobs.write', 'business.records.read']}]})
        if path.startswith('/v1/businesses/'):
            return httpx.Response(200, json={'id': path.rsplit('/', 1)[1], 'kind': 'brand', 'state': 'active',
                                             'platform_onboarded': True, 'authenticated_business': True,
                                             'capabilities': ['customization']})
        if path == '/v2/customization-requests':
            item = {'id': REQUEST, 'revision': self.revision, 'created_at': '2026-11-30T10:00:00+00:00',
                    'assessor_id': self.assessor, 'bound_watch_id': self.watch}
            return httpx.Response(200, json={'items': [item], 'next_cursor': None})
        if path.startswith('/internal/v2/customization-requests/'):
            if self.down:
                return httpx.Response(503)
            claims = jwt.decode(token, KEY.public_key(), algorithms=['RS256'], audience='catalog', issuer=ISSUER)
            assert claims['type'] == 'service' and claims['sub'] == 'service-operations'
            if path == self.missing_path:
                return httpx.Response(404)
            if path == self.invalid_json_path:
                return httpx.Response(200, content=b'{')
            subject = path.split('/')[4]
            if path.endswith('/bindings'):
                if self.before_bindings is not None:
                    before_bindings, self.before_bindings = self.before_bindings, None
                    await before_bindings()
                body = {'request_id': subject, 'request_revision': self.revision, 'binding_revision': 2,
                        'watch_id': self.watch, 'recovery_operator_id': None, 'assessor_id': self.assessor,
                        'approver_id': self.approver, 'quality_reviewer_id': QUALITY}
                return httpx.Response(200, json={key: value for key, value in body.items()
                                                 if key != self.omitted_binding_field})
            selections = {name: {'option_id': name + '-option', 'option_revision': 1}
                          for name in ('color', 'material', 'dial', 'sophistication', 'movement')}
            return httpx.Response(200, json={
                'id': subject, 'revision': self.revision, 'brand_id': ORG, 'buyer_id': BUYER, 'status': 'submitted',
                'configuration': {'base_model': 'base', 'caliber': 'caliber', 'selections': selections}})
        return httpx.Response(404)


@pytest_asyncio.fixture
async def live(database_url, database_owner_url, monkeypatch):
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', PEM)
    await db.migrate(database_owner_url, MODULES)
    app = create_app(Settings(database_url=database_url, modules_path=MODULES, service_name='service-operations',
                              service_auth_public_key=PUBLIC, auth_issuer=ISSUER))
    app.state.pool = await db.create_pool(database_url)
    catalog = Catalog()
    app.state.l17_clients = {name: DependencyClient(name, 'http://fixture', transport=httpx.MockTransport(catalog.respond))
                             for name in ('identity', 'catalog', 'service-operations', 'orders')}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations') as client:
        yield client, catalog
    for item in app.state.l17_clients.values():
        await item.aclose()
    await app.state.pool.close()


def peer(sender, audience='service-operations'):
    now = int(time.time())
    token = jwt.encode({'sub': sender, 'type': 'service', 'iss': ISSUER, 'aud': audience, 'iat': now, 'exp': now + 60},
                       PEM, algorithm='RS256')
    return {'Authorization': 'Bearer ' + token}


async def command(client, **changes):
    body = {'schema_version': 'brand-assessment.v1', 'operation_id': 'operation-1', 'subject_id': REQUEST,
            'watch_id': WATCH, 'actor_id': STAFF, 'organization_id': ORG, 'expected_revision': 0,
            'request_revision': 1, 'assignment_revision': 0, 'capability_revision': 1, 'kind': 'claim', **changes}
    answer = await client.post(f'/v1/brand-assessments/{REQUEST}/commands', params={'organization_id': ORG},
                               headers={'Authorization': 'Bearer staff'}, json=body)
    assert answer.status_code == 200, answer.text
    return answer.json()


async def assess(client, operation_id, expected_revision):
    done = await command(client, operation_id=operation_id, kind='assess', expected_revision=expected_revision,
                         assignment_revision=1,
                         feasibility='feasible', parts=['Sapphire caseback', 'Engraved rotor'],
                         limitations='Rotor engraving limited to 20 characters.',
                         lead_time_basis='Six weeks of workshop time.')
    return done['assessment_id']


async def assessed(client):
    await command(client)
    return await assess(client, 'operation-2', 1)


async def current(client, assessment, sender='catalog'):
    return await client.get(f'/internal/v1/brand-assessments/{assessment}/current', headers=peer(sender))


async def opened(client):
    return await client.get(f'/v1/brand-assessments/{REQUEST}', params={'organization_id': ORG},
                            headers={'Authorization': 'Bearer staff'})


@pytest.mark.asyncio
@pytest.mark.parametrize('missing', ['assessor', 'watch'])
async def test_brand_member_is_told_the_request_awaits_its_watch_and_people_not_denied(live, missing):
    """Regression (inbox 173 A): staff opening a sent request with no linked watch or people got a bare 403."""
    client, catalog = live
    setattr(catalog, missing, None)
    answer = await opened(client)
    assert answer.status_code == 409, answer.text
    assert answer.json()['error']['code'] == 'awaiting_people'


@pytest.mark.asyncio
async def test_brand_member_who_is_not_the_chosen_assessor_is_still_denied(live):
    client, catalog = live
    catalog.assessor = NEXT
    answer = await opened(client)
    assert answer.status_code == 403 and answer.json()['error']['code'] == 'denied'
    catalog.assessor = None
    catalog.approver = STAFF
    answer = await opened(client)
    assert answer.status_code == 403 and answer.json()['error']['code'] == 'denied'


@pytest.mark.asyncio
async def test_catalog_and_pricing_read_the_current_assessment_by_its_id(live):
    client, _ = live
    assessment = await assessed(client)
    line_ids = (await current(client, assessment)).json()['line_ids']
    for sender in ('catalog', 'pricing'):
        answer = await current(client, assessment, sender)
        assert answer.status_code == 200, answer.text
        body = answer.json()
        assert {key: body[key] for key in (
            'id', 'revision', 'request_id', 'request_revision', 'organization_id', 'status', 'current', 'qualified',
            'assessor_id', 'approver_id', 'approval_assignment_current', 'assignment_current', 'assignment_revision',
            'capability_revision', 'buyer_id', 'watch_id', 'currency', 'technical_summary')} == {
            'id': assessment, 'revision': 1, 'request_id': REQUEST, 'request_revision': 1, 'organization_id': ORG,
            'status': 'feasible', 'current': True, 'qualified': True, 'assessor_id': STAFF, 'approver_id': APPROVER,
            'approval_assignment_current': True, 'assignment_current': True, 'assignment_revision': 1,
            'capability_revision': 1, 'buyer_id': BUYER, 'watch_id': WATCH, 'currency': 'USD',
            'technical_summary': 'Rotor engraving limited to 20 characters.'}
        assert [(line['label'], line['kind'], line['mandatory'], line['part_reference'], line['builtin_key'])
                for line in body['lines']] == [
            ('Sapphire caseback', 'part', True, None, None), ('Engraved rotor', 'part', True, None, None),
            ('Workshop labor', 'labor', True, None, 'workshop_labor')]
        assert body['line_ids'] == [line['id'] for line in body['lines']] == line_ids
        assert len(set(line_ids)) == 3 and all(UUID(line_id).version == 5 for line_id in line_ids)
    replacement = await assess(client, 'operation-3', 2)
    answer = await current(client, replacement)
    assert answer.status_code == 200, answer.text
    replacement_body = answer.json()
    replacement_ids = replacement_body['line_ids']
    assert replacement_ids == [line['id'] for line in replacement_body['lines']]
    assert len(set(replacement_ids)) == 3 and all(UUID(line_id).version == 5 for line_id in replacement_ids)
    assert set(line_ids).isdisjoint(replacement_ids)


def test_part_line_ids_follow_positions_not_labels():
    module, = discover(MODULES / 'brand-assessment')
    scope_lines = module.load('service.py:scope_lines')
    record = {'assessment_id': '17000000-0000-4000-8000-000000000999',
              'parts': ['Engraved rotor', 'Engraved rotor']}
    original = scope_lines(record)
    relabeled = scope_lines({**record, 'parts': ['Plain rotor', 'Engraved rotor']})
    assert relabeled[0]['label'] == 'Plain rotor'
    assert [line['id'] for line in relabeled] == [line['id'] for line in original]
    assert len({line['id'] for line in original}) == 3


@pytest.mark.asyncio
async def test_current_assessment_read_is_for_catalog_and_pricing_services_only(live):
    client, catalog = live
    assessment = await assessed(client)
    path = f'/internal/v1/brand-assessments/{assessment}/current'
    assert (await client.get(path)).status_code == 401
    assert (await client.get(path, headers={'Authorization': 'Bearer staff'})).status_code == 401
    assert (await client.get(path, headers=peer('catalog', audience='catalog'))).status_code == 401
    assert (await current(client, assessment, 'orders')).status_code == 403
    assert (await current(client, '17000000-0000-4000-8000-000000000999')).status_code == 404
    assert (await client.get('/internal/v1/brand-assessments/not-an-id/current', headers=peer('catalog'))).status_code == 422


@pytest.mark.asyncio
async def test_current_assessment_read_is_not_current_after_the_request_or_people_change(live):
    client, catalog = live
    assessment = await assessed(client)
    catalog.revision = 2
    body = (await current(client, assessment)).json()
    assert body['current'] is False and body['request_revision'] == 1
    assert body['assignment_current'] is False and body['qualified'] is True
    assert body['approver_id'] == APPROVER and body['approval_assignment_current'] is False
    catalog.revision = 1
    catalog.assessor = NEXT
    body = (await current(client, assessment)).json()
    assert body['current'] is False and body['qualified'] is False and body['assignment_current'] is False
    assert body['approval_assignment_current'] is True
    catalog.assessor = STAFF
    catalog.watch = REPLACEMENT_WATCH
    body = (await current(client, assessment)).json()
    assert body['watch_id'] == WATCH and body['assessor_id'] == STAFF
    assert body['current'] is False and body['assignment_current'] is False and body['qualified'] is True
    assert body['approver_id'] == APPROVER and body['approval_assignment_current'] is False
    catalog.watch = WATCH
    catalog.approver = None
    body = (await current(client, assessment)).json()
    assert body['approver_id'] is None and body['approval_assignment_current'] is False
    catalog.down = True
    assert (await current(client, assessment)).status_code == 503


@pytest.mark.asyncio
@pytest.mark.parametrize('transition', ['release', 'replace'])
async def test_current_assessment_returns_not_found_if_id_changes_during_catalog_read(live, transition):
    client, catalog = live
    assessment = await assessed(client)

    async def change_assessment():
        if transition == 'release':
            await command(client, operation_id='operation-3', kind='release', expected_revision=2, assignment_revision=1)
        else:
            await assess(client, 'operation-3', 2)

    catalog.before_bindings = change_assessment
    assert (await current(client, assessment)).status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize('field', ['approver_id', 'watch_id', 'assessor_id'])
async def test_current_assessment_reports_missing_binding_field_as_unavailable(live, field):
    client, catalog = live
    assessment = await assessed(client)
    catalog.omitted_binding_field = field
    assert (await current(client, assessment)).status_code == 503


@pytest.mark.asyncio
@pytest.mark.parametrize('suffix', ['', '/bindings'])
async def test_current_assessment_reports_missing_catalog_facts_as_unavailable(live, suffix):
    client, catalog = live
    assessment = await assessed(client)
    catalog.missing_path = f'/internal/v2/customization-requests/{REQUEST}{suffix}'
    for sender in ('catalog', 'pricing'):
        assert (await current(client, assessment, sender)).status_code == 503


@pytest.mark.asyncio
@pytest.mark.parametrize('suffix', ['', '/bindings'])
async def test_current_assessment_reports_invalid_catalog_json_as_unavailable(live, suffix):
    client, catalog = live
    assessment = await assessed(client)
    catalog.invalid_json_path = f'/internal/v2/customization-requests/{REQUEST}{suffix}'
    answer = await current(client, assessment)
    assert answer.status_code == 503


async def listed(client):
    answer = await client.get('/v1/business-jobs', params={'organization_id': ORG}, headers={'Authorization': 'Bearer staff'})
    assert answer.status_code == 200, answer.text
    return [(item['kind'], item['id'], item['status']) for item in answer.json()['items']]


@pytest.mark.asyncio
async def test_feasible_assessed_request_stays_on_the_jobs_list_for_its_quote(live):
    """Walk 2026-12-01: after Record assessment the request left the jobs list, so staff could not reach Send a quote."""
    client, _ = live
    await command(client)
    assert await listed(client) == [('assessment', REQUEST, 'claimed')]
    await assess(client, 'operation-2', 1)
    assert await listed(client) == [('assessment', REQUEST, 'assessed')]


@pytest.mark.asyncio
async def test_assessed_request_with_no_quote_to_send_leaves_the_jobs_list(live):
    client, _ = live
    await command(client)
    await command(client, operation_id='operation-2', kind='assess', expected_revision=1, assignment_revision=1,
                  feasibility='incompatible', parts=[], limitations='The case cannot take this rotor.',
                  lead_time_basis='No workshop time applies.')
    assert await listed(client) == []


@pytest_asyncio.fixture
async def crowded(database_url, database_owner_url, monkeypatch):
    """The service as deployed: its own clients, with their own limits, whose peers answer after a short delay."""
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', PEM)
    await db.migrate(database_owner_url, MODULES)
    catalog = Catalog()

    async def slow(request):
        await asyncio.sleep(0.05)
        return await catalog.respond(request)

    # Only the network is replaced: the service builds its own clients (its own timeout, places and waiting).
    opened_client = httpx.AsyncClient

    def reach(*args, **options):
        if any(f'//{name}:' in str(options.get('base_url', '')) for name in ('identity', 'catalog')):
            options['transport'] = httpx.MockTransport(slow)
        return opened_client(*args, **options)

    monkeypatch.setattr(httpx, 'AsyncClient', reach)
    app = create_app(Settings(database_url=database_url, modules_path=MODULES, service_name='service-operations',
                              service_auth_public_key=PUBLIC, auth_issuer=ISSUER))
    app.state.pool = await db.create_pool(database_url)
    async with opened_client(transport=httpx.ASGITransport(app=app), base_url='http://service-operations') as client:
        yield client
    for item in getattr(app.state, 'l17_clients', {}).values():
        await item.aclose()
    await app.state.pool.close()


@pytest.mark.asyncio
async def test_the_assessment_page_opened_for_many_requests_at_once_is_not_turned_away(crowded):
    """Step 28 of the Lab walk: a brand's page asks one assessment read per listed request, together.

    Each read makes two calls to Identity and two to Catalog, so ten reads are far more than the four places
    each peer allows at once; none may be answered 503 only because the others were there."""
    answers = await asyncio.gather(*(opened(crowded) for _ in range(10)))
    assert [answer.status_code for answer in answers] == [200] * 10, [answer.text for answer in answers][:1]
