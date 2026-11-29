"""The audit references Orders reports for one business: changes people made, newest first, read only."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_contracts.comms.audit_references.models import AuditQuery, AuditReference, OwnerPage
from bt_contracts_core.models import Actor
from bt_runtime.app import main as foundation
from bt_runtime.app.settings import Settings
from bt_runtime.principal import CurrentPrincipal, OrganizationGrant
from service_app.bootstrap import create_app

pytest_plugins = ['bt_runtime.testing']
MODULE = Path(__file__).resolve().parents[1]
PERMISSION = 'audit.references.read'
BUSINESS, OTHER = uuid4(), uuid4()
OPERATOR, BUYER, STAFF, SELLER, RESPONSIBLE = (uuid4() for _ in range(5))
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
    'operator-without-grant': principal(OPERATOR, ['operator'], organizations=[BUSINESS]),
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
    """Identity's current principal, as Orders reaches it over HTTP."""

    def __init__(self):
        self.status, self.calls = 200, []

    def __call__(self, request):
        self.calls.append(request)
        if self.status == 'down':
            raise httpx.ConnectError('identity cannot be reached', request=request)
        if self.status != 200:
            return httpx.Response(self.status, json={'error': {'code': 'unauthorized'}})
        token = request.headers['authorization'].removeprefix('Bearer ')
        return httpx.Response(200, json=PRINCIPALS[token].model_dump(mode='json'))


async def seed(pool):
    """A listed watch and its order for the business, a watch of another business, a private watch, then their history."""
    rows = {}
    async with pool.acquire() as connection:
        async with connection.transaction():
            for name, organization in (('watch', BUSINESS), ('other-watch', OTHER), ('private-watch', None)):
                rows[name] = uuid4()
                await connection.execute(
                    "INSERT INTO l08_watches (id, listing_id, seller_id, organization_id, listing_revision, sale_mode)"
                    " VALUES ($1, $2, $3, $4, 1, 'fixed')", rows[name], uuid4(), SELLER, organization)
            rows['order'] = uuid4()
            await connection.execute(
                "INSERT INTO l08_orders (id, watch_id, listing_id, buyer_id, seller_id, organization_id, quote_id, state,"
                " currency, total_minor, deadline) SELECT $1, id, listing_id, $2, $3, $4, $5, 'awaiting_payment', 'USD',"
                " 150000, $6 FROM l08_watches WHERE id = $7",
                rows['order'], BUYER, SELLER, BUSINESS, uuid4(), START + timedelta(days=2), rows['watch'])
            history = (
                ('reserve-order', 'order', f'user:{BUYER}', 'reserve', 1, 1),
                ('reserve-watch', 'watch', f'user:{BUYER}', 'reserve', 2, 1),
                ('custody-check', 'order', f'user:{STAFF}', 'custody-proof-read', 2, 3),
                ('payment-confirmed', 'order', 'service:orders', 'payment-confirmed', 3, 4),
                ('other-business', 'other-watch', f'user:{BUYER}', 'reserve', 2, 2),
                ('private-sale', 'private-watch', f'user:{BUYER}', 'reserve', 2, 2),
            )
            for name, resource, actor, action, revision, hours in history:
                number = await connection.fetchval(
                    "INSERT INTO l08_audit (resource_id, actor_key, action, reason, revision, occurred_at)"
                    " VALUES ($1, $2, $3, 'Recorded by the person named', $4, $5) RETURNING id",
                    rows[resource], actor, action, revision, START + timedelta(hours=hours))
                rows[name] = UUID('0b08a0d1-0000-4000-8000-' + format(number, '012x'))
            receipts = (
                ('pending', 'pending', 'decision_required', 3, 4, 5),
                ('scope', 'denied', 'scope', 2, 3, 6),
                ('declined', 'declined', 'decision_recorded', 3, 4, 7),
                ('accepted', 'accepted', 'refund_review', 3, 4, 8),
                ('stale', 'denied', 'stale_revision', 1, 3, 9),
            )
            for name, state, reason, expected, revision, hours in receipts:
                rows[name] = uuid4()
                held = state == 'pending' or reason == 'refund_review'
                result = {
                    'schema_version': 1, 'operation_id': str(rows[name]), 'subject_id': str(rows['order']),
                    'watch_id': str(rows['watch']), 'actor_id': str(STAFF), 'organization_id': str(BUSINESS),
                    'expected_revision': expected, 'revision': revision, 'state': state, 'pending_reason': reason,
                    'next_actor': str(RESPONSIBLE) if held else None,
                    'next_review_at': (START + timedelta(hours=hours + 24)).isoformat() if held else None,
                    'effect': 'pause_fulfilment' if held else 'none', 'refundable_minor': 0, 'completed': False}
                await connection.execute(
                    "INSERT INTO l13_cancellation_receipts (operation_id, actor_id, organization_id, subject_id, watch_id,"
                    " source_revision, quote_id, quote_revision, policy_revision, command, result, created_at)"
                    " VALUES ($1, $2, $3, $4, $5, $6, $7, 1, 1, '{}'::jsonb, $8::jsonb, $9)",
                    rows[name], STAFF, BUSINESS, rows['order'], rows['watch'], expected, uuid4(), json.dumps(result),
                    START + timedelta(hours=hours))
    return rows


@pytest_asyncio.fixture
async def service(database_url, monkeypatch):
    monkeypatch.setattr(foundation, 'LoopSupervisor', Quiet)
    app = create_app(Settings(database_url=database_url, service_name='orders', modules_path=MODULE, service_auth_public_key=''))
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


def session(token):
    return {'Authorization': f'Bearer {token}'}


def summary(page):
    return [(item.operation_id, item.state, item.reason_code, item.actor_id, item.subject_id, item.watch_id,
             item.reason_reference, item.expected_revision, item.revision, item.pending_reason, item.next_actor)
            for item in page.items]


def expected(rows):
    order, watch = rows['order'], rows['watch']
    return [
        (rows['stale'], 'denied', 'record_changed', STAFF, order, watch, rows['stale'], 1, 3, None, None),
        (rows['accepted'], 'accepted', 'record_changed', STAFF, order, watch, rows['accepted'], 3, 4, None, None),
        (rows['declined'], 'denied', 'review_recorded', STAFF, order, watch, rows['declined'], 3, 4, None, None),
        (rows['scope'], 'denied', 'scope_changed', STAFF, order, watch, rows['scope'], 2, 3, None, None),
        (rows['pending'], 'pending', 'awaiting_owner', STAFF, order, watch, rows['pending'], 3, 4, 'owner_pending', RESPONSIBLE),
        (rows['custody-check'], 'accepted', 'review_recorded', STAFF, order, watch, order, 1, 2, None, None),
        # Two changes at the same moment are ordered by their operation reference, newest written first.
        (rows['reserve-watch'], 'accepted', 'record_changed', BUYER, watch, watch, watch, 1, 2, None, None),
        (rows['reserve-order'], 'accepted', 'record_changed', BUYER, order, watch, order, 0, 1, None, None),
    ]


async def listing(client, q, token='platform'):
    return await client.get(PATH, params=q.model_dump(mode='json', exclude_none=True), headers=session(token))


@pytest.mark.asyncio
async def test_a_platform_reader_gets_the_business_changes_people_made_newest_first_with_their_reason(service):
    client, identity, rows = service
    q = question()
    answer = await listing(client, q)
    assert answer.status_code == 200, answer.text
    assert answer.headers['cache-control'] == 'no-store'
    page = OwnerPage.model_validate_json(answer.content)
    assert page.query == q and page.reader_id == OPERATOR and page.organization_id == BUSINESS
    # Rows a service wrote on its own, another business's rows and a private sale are never reported.
    assert summary(page) == expected(rows)
    assert (page.revision, page.total, page.next_offset) == (9, 8, None)
    assert page.items[4].next_review_at == START + timedelta(hours=29)
    assert all(item.next_review_at is None for item in page.items if item.state != 'pending')
    assert [request.url.path for request in identity.calls] == ['/internal/v1/principal']
    assert identity.calls[0].headers['authorization'] == 'Bearer platform'
    # A business reader with the permission for this business, and no business selected, reads the same page.
    same = await listing(client, q, 'business')
    assert same.status_code == 200 and summary(OwnerPage.model_validate_json(same.content)) == expected(rows)
    first = OwnerPage.model_validate_json((await listing(client, question(limit=3))).content)
    assert summary(first) == expected(rows)[:3] and first.next_offset == 3
    rest = OwnerPage.model_validate_json((await listing(client, question(limit=3, offset=6))).content)
    assert summary(rest) == expected(rows)[6:] and rest.next_offset is None
    pending = OwnerPage.model_validate_json((await listing(client, question(outcome='pending'))).content)
    assert summary(pending) == [expected(rows)[4]] and pending.total == 1
    by_buyer = OwnerPage.model_validate_json((await listing(client, question(actor_id=BUYER))).content)
    assert summary(by_buyer) == expected(rows)[6:]
    by_watch = OwnerPage.model_validate_json((await listing(client, question(resource_id=rows['watch']))).content)
    assert summary(by_watch) == [expected(rows)[6]]
    earlier = OwnerPage.model_validate_json((await listing(client, question(before=START + timedelta(hours=2)))).content)
    assert summary(earlier) == expected(rows)[6:] and earlier.revision == 9
    other = OwnerPage.model_validate_json((await listing(client, question(OTHER))).content)
    assert [(item.operation_id, item.organization_id) for item in other.items] == [(rows['other-business'], OTHER)]


@pytest.mark.asyncio
async def test_a_page_read_from_an_older_revision_answers_conflict(service):
    client, _, _ = service
    assert (await listing(client, question(expected_revision=9))).status_code == 200
    assert (await listing(client, question(expected_revision=8))).status_code == 409
    assert (await listing(client, question(OTHER, expected_revision=2))).status_code == 200


@pytest.mark.asyncio
async def test_one_reference_is_found_by_its_operation_and_business_at_its_revision(service):
    client, _, rows = service

    async def lookup(operation, organization=BUSINESS, revision=2, token='platform'):
        return await client.get(f'{PATH}/operations/{operation}', headers=session(token),
                                params={'organization_id': str(organization), 'expected_revision': revision})

    found = await lookup(rows['custody-check'])
    assert found.status_code == 200 and found.headers['cache-control'] == 'no-store'
    item = AuditReference.model_validate_json(found.content)
    assert (item.operation_id, item.organization_id, item.state, item.reason_code, item.revision) == (
        rows['custody-check'], BUSINESS, 'accepted', 'review_recorded', 2)
    assert item.occurred_at == START + timedelta(hours=3)
    pending = await lookup(rows['pending'], revision=4, token='business')
    assert pending.status_code == 200 and AuditReference.model_validate_json(pending.content).next_actor == RESPONSIBLE
    assert (await lookup(rows['custody-check'], revision=1)).status_code == 409
    assert (await lookup(rows['custody-check'], OTHER)).status_code == 404
    assert (await lookup(rows['payment-confirmed'], revision=3)).status_code == 404
    assert (await lookup(rows['private-sale'])).status_code == 404
    assert (await lookup(uuid4())).status_code == 404


@pytest.mark.asyncio
async def test_a_reader_without_the_operator_role_or_the_grant_is_refused(service):
    client, identity, rows = service
    for token in ('buyer', 'operator-without-grant'):
        assert (await listing(client, question(), token)).status_code == 403
        lookup = await client.get(f'{PATH}/operations/{rows["custody-check"]}', headers=session(token),
                                  params={'organization_id': str(BUSINESS), 'expected_revision': 2})
        assert lookup.status_code == 403
    # A grant for one business never reads another.
    assert (await listing(client, question(OTHER), 'business')).status_code == 403
    assert (await client.get(PATH, params=question().model_dump(mode='json', exclude_none=True))).status_code == 401
    identity.status = 'down'
    assert (await listing(client, question())).status_code == 503


@pytest.mark.asyncio
async def test_a_question_outside_the_contract_is_refused_before_anyone_is_asked(service):
    client, identity, _ = service
    wide = question().model_dump(mode='json', exclude_none=True) | {'before': (START + timedelta(days=32)).isoformat()}
    for params in (wide, {'organization_id': str(BUSINESS)},
                   [*question().model_dump(mode='json', exclude_none=True).items(), ('limit', '5')],
                   question().model_dump(mode='json', exclude_none=True) | {'limit': '-1'}):
        assert (await client.get(PATH, params=params, headers=session('platform'))).status_code == 422
    assert identity.calls == []
