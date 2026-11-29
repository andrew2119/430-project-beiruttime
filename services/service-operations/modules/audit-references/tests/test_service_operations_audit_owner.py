"""The audit references Service Operations reports for one business: intake, reduction and fit changes, read only."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_contracts.comms.audit_references.models import AuditQuery, AuditReference, OwnerPage
from bt_contracts_core.models import Actor
from bt_runtime.app import main as foundation
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from bt_runtime.principal import CurrentPrincipal, OrganizationGrant

pytest_plugins = ['bt_runtime.testing']
MODULE = Path(__file__).resolve().parents[1]
PERMISSION = 'audit.references.read'
BUSINESS, OTHER = uuid4(), uuid4()
OPERATOR, STAFF, FITTER, RESPONSIBLE, BUYER = (uuid4() for _ in range(5))
ORDER, WATCH = uuid4(), uuid4()
START = datetime(2026, 11, 2, 9, 0, tzinfo=timezone.utc)
PATH = '/internal/v1/audit-references'


def principal(subject, roles, permissions=(), organizations=(), grants=()):
    return CurrentPrincipal(actor=Actor(subject_id=str(subject), organization_id=None, session_id='sample-session'),
                            roles=list(roles), permissions=list(permissions), organizations=list(organizations),
                            organization_grants=[OrganizationGrant(organization_id=org, permissions=[PERMISSION])
                                                 for org in grants])


PRINCIPALS = {
    'platform': principal(OPERATOR, ['operator'], permissions=[PERMISSION]),
    'business': principal(OPERATOR, ['operator'], organizations=[BUSINESS], grants=[BUSINESS]),
    'buyer': principal(BUYER, ['buyer'], permissions=[PERMISSION]),
}


class Quiet:
    """The service's background loops are not part of these requests."""

    def __init__(self, app, workers):
        pass

    def start(self):
        pass

    async def close(self):
        pass


class Identity:
    """Identity's current principal, as Service Operations reaches it over HTTP."""

    def __init__(self):
        self.status, self.calls = 200, []

    def __call__(self, request):
        self.calls.append(request)
        if self.status == 'down':
            raise httpx.ConnectError('identity cannot be reached', request=request)
        token = request.headers['authorization'].removeprefix('Bearer ')
        return httpx.Response(200, json=PRINCIPALS[token].model_dump(mode='json'))


async def seed(pool):
    """One intake changed twice, two strap reduction steps and one fit record for the business, and another business's intake."""
    rows = {name: uuid4() for name in ('intake', 'other-intake', 'opened', 'received', 'elsewhere', 'reduction',
                                       'requested', 'unresolved', 'fit')}
    at = {name: START + timedelta(hours=hours) for name, hours in
          (('opened', 1), ('elsewhere', 1), ('received', 2), ('requested', 3), ('unresolved', 4), ('fit', 5))}
    async with pool.acquire() as connection:
        async with connection.transaction():
            for intake, organization in (('intake', BUSINESS), ('other-intake', OTHER)):
                await connection.execute(
                    "INSERT INTO technical_intakes (id, organization_id, order_id, author_id, revision, state, private_record)"
                    " VALUES ($1, $2, $3, $4, 2, 'awaiting_intake', '{}'::jsonb)", rows[intake], organization, ORDER, STAFF)
            for name, intake, revision in (('opened', 'intake', 1), ('received', 'intake', 2), ('elsewhere', 'other-intake', 1)):
                await connection.execute(
                    "INSERT INTO technical_intake_audit (id, record_id, actor_id, revision, state, created_at)"
                    " VALUES ($1, $2, $3, $4, 'awaiting_intake', $5)", rows[name], rows[intake], STAFF, revision, at[name])
            await connection.execute(
                "INSERT INTO reduction_records (id, organization_id, subject_id, watch_id, revision, state, request, result)"
                " VALUES ($1, $2, $3, $4, 2, 'unresolved', '{}'::jsonb, '{}'::jsonb)", rows['reduction'], BUSINESS, ORDER, WATCH)
            for name, state, expected in (('requested', 'requested', 0), ('unresolved', 'unresolved', 1)):
                result = {'operation_id': str(rows[name]), 'subject_id': str(ORDER), 'watch_id': str(WATCH),
                          'organization_id': str(BUSINESS), 'actor_id': str(STAFF), 'expected_revision': expected,
                          'revision': expected + 1, 'state': state,
                          'pending_reason': 'fit_or_parts' if state == 'unresolved' else None,
                          'next_actor': str(RESPONSIBLE), 'next_review_at': (at[name] + timedelta(days=1)).isoformat()}
                await connection.execute(
                    "INSERT INTO reduction_operations (operation_id, record_id, actor_id, organization_id, request_hash, result,"
                    " created_at) VALUES ($1, $2, $3, $4, 'sample', $5::jsonb, $6)",
                    rows[name], rows['reduction'], STAFF, BUSINESS, json.dumps(result), at[name])
            fit = {'operation_id': str(rows['fit']), 'subject_id': str(ORDER), 'watch_id': str(WATCH),
                   'organization_id': str(BUSINESS), 'actor_id': str(FITTER), 'expected_revision': 0, 'revision': 1,
                   'state': 'recorded', 'pending_reason': None, 'next_actor': None, 'next_review_at': None}
            await connection.execute("INSERT INTO l25_fit_operations VALUES ($1, $2, $3, 'sample', $4::jsonb)",
                                     rows['fit'], FITTER, BUSINESS, json.dumps(fit))
            await connection.execute(
                "INSERT INTO l25_fit_outbox (operation_id, subject_id, watch_id, organization_id, revision, created_at)"
                " VALUES ($1, $2, $3, $4, 1, $5)", rows['fit'], ORDER, WATCH, BUSINESS, at['fit'])
    return rows


@pytest_asyncio.fixture
async def service(database_url, monkeypatch):
    monkeypatch.setattr(foundation, 'LoopSupervisor', Quiet)
    app = create_app(Settings(database_url=database_url, service_name='service-operations', modules_path=MODULE,
                              service_auth_public_key=''))
    identity = Identity()
    async with app.router.lifespan_context(app):
        app.state.audit_owner_clients = {'identity': DependencyClient('identity', 'http://identity.test', transport=httpx.MockTransport(identity))}
        rows = await seed(app.state.pool)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield client, identity, rows
        await app.state.audit_owner_clients['identity'].aclose()


def question(organization=BUSINESS, **values):
    fields = {'after': START, 'before': START + timedelta(days=1), 'limit': 50} | values
    return AuditQuery(operation_id=uuid4(), organization_id=organization, **fields)


async def listing(client, q, token='platform'):
    return await client.get(PATH, params=q.model_dump(mode='json', exclude_none=True),
                            headers={'Authorization': f'Bearer {token}'})


def summary(page):
    return [(item.operation_id, item.state, item.reason_code, item.actor_id, item.subject_id, item.watch_id,
             item.reason_reference, item.expected_revision, item.revision, item.pending_reason, item.next_actor)
            for item in page.items]


def expected(rows):
    return [
        (rows['fit'], 'accepted', 'record_changed', FITTER, ORDER, WATCH, rows['fit'], 0, 1, None, None),
        (rows['unresolved'], 'pending', 'awaiting_owner', STAFF, ORDER, WATCH, rows['reduction'], 1, 2, 'owner_pending', RESPONSIBLE),
        (rows['requested'], 'accepted', 'record_changed', STAFF, ORDER, WATCH, rows['reduction'], 0, 1, None, None),
        (rows['received'], 'accepted', 'record_changed', STAFF, ORDER, None, rows['intake'], 1, 2, None, None),
        (rows['opened'], 'accepted', 'record_changed', STAFF, ORDER, None, rows['intake'], 0, 1, None, None),
    ]


@pytest.mark.asyncio
async def test_a_platform_reader_gets_the_business_intake_reduction_and_fit_changes_newest_first(service):
    client, identity, rows = service
    q = question()
    answer = await listing(client, q)
    assert answer.status_code == 200, answer.text
    assert answer.headers['cache-control'] == 'no-store'
    page = OwnerPage.model_validate_json(answer.content)
    assert page.query == q and page.reader_id == OPERATOR
    # Another business's intake is never reported.
    assert summary(page) == expected(rows)
    assert (page.revision, page.total, page.next_offset) == (6, 5, None)
    assert page.items[1].next_review_at == START + timedelta(hours=28)
    assert all(item.next_review_at is None for item in page.items if item.state != 'pending')
    assert [request.url.path for request in identity.calls] == ['/internal/v1/principal']
    same = await listing(client, q, 'business')
    assert same.status_code == 200 and summary(OwnerPage.model_validate_json(same.content)) == expected(rows)
    first = OwnerPage.model_validate_json((await listing(client, question(limit=2))).content)
    assert summary(first) == expected(rows)[:2] and first.next_offset == 2
    pending = OwnerPage.model_validate_json((await listing(client, question(outcome='pending'))).content)
    assert summary(pending) == [expected(rows)[1]]
    fitter = OwnerPage.model_validate_json((await listing(client, question(actor_id=FITTER))).content)
    assert summary(fitter) == [expected(rows)[0]]
    order = OwnerPage.model_validate_json((await listing(client, question(resource_id=ORDER))).content)
    assert summary(order) == expected(rows)
    other = OwnerPage.model_validate_json((await listing(client, question(OTHER))).content)
    assert [item.operation_id for item in other.items] == [rows['elsewhere']] and other.revision == 2
    assert (await listing(client, question(expected_revision=6))).status_code == 200
    assert (await listing(client, question(expected_revision=5))).status_code == 409


@pytest.mark.asyncio
async def test_one_service_operations_reference_is_found_by_its_operation_and_business(service):
    client, _, rows = service

    async def lookup(operation, revision, organization=BUSINESS):
        return await client.get(f'{PATH}/operations/{operation}', headers={'Authorization': 'Bearer platform'},
                                params={'organization_id': str(organization), 'expected_revision': revision})

    found = await lookup(rows['unresolved'], 2)
    assert found.status_code == 200 and found.headers['cache-control'] == 'no-store'
    item = AuditReference.model_validate_json(found.content)
    assert (item.operation_id, item.state, item.next_actor) == (rows['unresolved'], 'pending', RESPONSIBLE)
    assert AuditReference.model_validate_json((await lookup(rows['fit'], 1)).content).occurred_at == START + timedelta(hours=5)
    assert (await lookup(rows['received'], 1)).status_code == 409
    assert (await lookup(rows['received'], 2, OTHER)).status_code == 404
    assert (await lookup(uuid4(), 1)).status_code == 404


@pytest.mark.asyncio
async def test_a_service_operations_reader_without_the_operator_role_or_the_grant_is_refused(service):
    client, identity, _ = service
    assert (await listing(client, question(), 'buyer')).status_code == 403
    assert (await listing(client, question(OTHER), 'business')).status_code == 403
    assert (await client.get(PATH, params=question().model_dump(mode='json', exclude_none=True))).status_code == 401
    wide = question().model_dump(mode='json', exclude_none=True) | {'before': (START + timedelta(days=32)).isoformat()}
    calls = len(identity.calls)
    assert (await client.get(PATH, params=wide, headers={'Authorization': 'Bearer platform'})).status_code == 422
    assert len(identity.calls) == calls
    identity.status = 'down'
    assert (await listing(client, question())).status_code == 503
