"""Trust answers the audit read with an honest empty page: no trust record names a business."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_contracts.comms.audit_references.models import AuditQuery, OwnerPage
from bt_contracts_core.models import Actor
from bt_runtime.app.settings import Settings
from bt_runtime.principal import CurrentPrincipal, OrganizationGrant
from service_app import main as trust

pytest_plugins = ['bt_runtime.testing']
MODULE = Path(__file__).resolve().parents[1]
PERMISSION = 'audit.references.read'
BUSINESS, OTHER, OPERATOR, BUYER = (uuid4() for _ in range(4))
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
    """Identity's current principal, as Trust reaches it over HTTP."""

    def __init__(self):
        self.status, self.calls = 200, []

    def __call__(self, request):
        self.calls.append(request)
        if self.status == 'down':
            raise httpx.ConnectError('identity cannot be reached', request=request)
        token = request.headers['authorization'].removeprefix('Bearer ')
        return httpx.Response(200, json=PRINCIPALS[token].model_dump(mode='json'))


@pytest_asyncio.fixture
async def service(database_url, monkeypatch):
    # Trust builds its app from its own copy of the shared factory's names, so the quiet loops go there.
    monkeypatch.setitem(trust._create_app.__globals__, 'LoopSupervisor', Quiet)
    app = trust.create_app(Settings(database_url=database_url, service_name='trust', modules_path=MODULE,
                                    service_auth_public_key=''))
    identity = Identity()
    async with app.router.lifespan_context(app):
        app.state.audit_owner_clients = {'identity': DependencyClient('identity', 'http://identity.test', transport=httpx.MockTransport(identity))}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            yield client, identity
        await app.state.audit_owner_clients['identity'].aclose()


def question(organization=BUSINESS, **values):
    fields = {'after': START, 'before': START + timedelta(days=1)} | values
    return AuditQuery(operation_id=uuid4(), organization_id=organization, **fields)


async def listing(client, q, token='platform'):
    return await client.get(PATH, params=q.model_dump(mode='json', exclude_none=True),
                            headers={'Authorization': f'Bearer {token}'})


@pytest.mark.asyncio
async def test_trust_answers_an_empty_page_at_its_first_revision_for_any_business(service):
    client, identity = service
    for token, organization in (('platform', BUSINESS), ('business', BUSINESS), ('platform', OTHER)):
        q = question(organization)
        answer = await listing(client, q, token)
        assert answer.status_code == 200, answer.text
        assert answer.headers['cache-control'] == 'no-store'
        page = OwnerPage.model_validate_json(answer.content)
        assert page.query == q and page.reader_id == OPERATOR
        assert (page.items, page.total, page.revision, page.next_offset) == ([], 0, 1, None)
    assert [request.url.path for request in identity.calls] == ['/internal/v1/principal'] * 3
    assert (await listing(client, question(expected_revision=1))).status_code == 200
    assert (await listing(client, question(expected_revision=2))).status_code == 409
    lookup = await client.get(f'{PATH}/operations/{uuid4()}', headers={'Authorization': 'Bearer platform'},
                              params={'organization_id': str(BUSINESS), 'expected_revision': 1})
    assert lookup.status_code == 404


@pytest.mark.asyncio
async def test_a_trust_reader_without_the_operator_role_or_the_grant_is_refused(service):
    client, identity = service
    assert (await listing(client, question(), 'buyer')).status_code == 403
    assert (await listing(client, question(OTHER), 'business')).status_code == 403
    lookup = await client.get(f'{PATH}/operations/{uuid4()}', headers={'Authorization': 'Bearer buyer'},
                              params={'organization_id': str(BUSINESS), 'expected_revision': 1})
    assert lookup.status_code == 403
    assert (await client.get(PATH, params=question().model_dump(mode='json', exclude_none=True))).status_code == 401
    wide = question().model_dump(mode='json', exclude_none=True) | {'before': (START + timedelta(days=32)).isoformat()}
    calls = len(identity.calls)
    assert (await client.get(PATH, params=wide, headers={'Authorization': 'Bearer platform'})).status_code == 422
    assert len(identity.calls) == calls
    identity.status = 'down'
    assert (await listing(client, question())).status_code == 503
