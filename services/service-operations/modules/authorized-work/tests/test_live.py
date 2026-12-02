"""The live authorized work mount over real PostgreSQL, with Orders answered by a stand-in that speaks Orders' own
statuses and error envelopes for the work-authority read and the hold."""
import asyncio
import hashlib
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID
import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

ROOT = Path(__file__).resolve().parents[5]
MODULES = ROOT / 'services/service-operations/modules'
BASE = '/v1/authorized-work'
ACTOR, ORG, OTHER_ORG = str(UUID(int=4)), str(UUID(int=5)), str(UUID(int=55))
JOB, WATCH, QUOTE, LINE = str(UUID(int=2)), str(UUID(int=3)), str(UUID(int=6)), str(UUID(int=7))
CUSTOMER, STRANGER = str(UUID(int=8)), str(UUID(int=9))
PEOPLE = {'customer': CUSTOMER, 'stranger': STRANGER}
OPERATIONS, REJECTIONS = 'l19_authorized_work_operations', 'l19_authorized_work_rejections'
WRITE, READ = 'business.jobs.write', 'business.records.read'
PERMISSIONS = {'staff': [WRITE, READ], 'records-only': [READ], 'checker': [WRITE, READ]}
SECOND = '19000000-0000-4000-8000-0000000000b9'


def principal(token, organization):
    member = SECOND if token == 'checker' else ACTOR
    return {'actor': {'subject_id': member, 'organization_id': organization, 'session_id': 'fixture'}, 'roles': ['brand'],
            'permissions': [], 'organizations': [organization],
            'organization_grants': [{'organization_id': organization, 'permissions': PERMISSIONS[token],
                                     'roles': ['technical_staff']}]}


def person(token):
    return {'actor': {'subject_id': PEOPLE[token], 'organization_id': None, 'session_id': 'fixture'},
            'roles': ['buyer'], 'permissions': [], 'organizations': [], 'organization_grants': []}


def refusal(status, code, message='Synthetic refusal.'):
    return httpx.Response(status, json={'error': {'code': code, 'message': message, 'request_id': 'fixture', 'details': None}})


class Orders:
    """Orders' work-authority answers for one accepted job of one business."""

    def __init__(self):
        self.binding = {'source_revision': 1, 'quote_id': QUOTE, 'quote_revision': 1, 'policy_revision': 1}
        self.payment = 'paid_held'
        self.custody = True
        self.committed = True
        self.valid = timedelta(seconds=60)
        self.holds = {}
        self.hold_calls = []
        self.delay = 0
        self.refuse_capability = False
        self.order_kind = 'service_job'

    def allowed(self, token, permissions):
        return not self.refuse_capability and any(item in PERMISSIONS[token] for item in permissions)

    def current(self, request):
        """The same order of checks Orders makes: the job, its commitment, then its custody."""
        if request.url.params['organization_id'] != ORG or request.url.path.split('/')[4] != JOB:
            return refusal(404, 'job_unknown')
        if not self.committed:
            return refusal(409, 'commitment_not_current')
        if not self.custody:
            return refusal(409, 'custody_not_current')
        return None

    async def respond(self, request):
        path = request.url.path
        token = request.headers.get('Authorization', '').removeprefix('Bearer ')
        if path == '/internal/v1/principal':
            organization = request.url.params.get('organization_id')
            return httpx.Response(200, json=person(token) if organization is None else principal(token, organization))
        if path.startswith('/v1/orders/'):
            # Orders shows a personal order to its buyer alone.
            if PEOPLE.get(token) != CUSTOMER:
                return refusal(403, 'access_denied')
            if path != '/v1/orders/' + JOB:
                return httpx.Response(404)
            return httpx.Response(200, json={'order': {'id': JOB, 'buyer_id': CUSTOMER, 'order_kind': self.order_kind},
                                             'history': []})
        if path == '/v1/work-authority/jobs':
            if not self.allowed(token, (WRITE, READ)):
                return refusal(403, 'access_denied')
            if request.url.params.get('cursor') == 'not-a-page':
                return refusal(422, 'invalid_cursor')
            return httpx.Response(200, json={'items': [{
                'id': JOB, 'watch_id': WATCH, 'order_kind': 'service', 'payment_state': self.payment,
                'custody': self.custody, 'held': bool(self.holds), 'created_at': '2026-11-20T09:00:00+00:00'}],
                'next_cursor': None})
        if path.endswith('/holds'):
            return await self.hold(request, token)
        if path.startswith('/v1/work-authority/jobs/'):
            use = request.url.params.get('use', 'read')
            if not self.allowed(token, (WRITE, READ) if use == 'read' else (WRITE,)):
                return refusal(403, 'access_denied')
            failure = self.current(request)
            if failure:
                return failure
            if use == 'work' and self.holds and request.url.params.get('kind') not in ('loss', 'damage', 'material_change'):
                return refusal(409, 'work_held')
            return httpx.Response(200, json={
                'actor_id': SECOND if token == 'checker' else ACTOR, 'organization_id': ORG, 'subject_id': JOB,
                'watch_id': WATCH, **self.binding,
                'accepted_line_ids': [LINE], 'required_line_ids': [LINE], 'responsible_actor_id': ACTOR,
                'state': 'authorized', 'valid_until': (datetime.now(timezone.utc) + self.valid).isoformat(),
                'custody_current': True, 'payment_state': self.payment, 'commitment_current': True})
        return httpx.Response(404)

    async def hold(self, request, token):
        body = json.loads(request.content)
        self.hold_calls.append(body['operation_id'])
        if self.delay:
            await asyncio.sleep(self.delay)
        if not self.allowed(token, (WRITE,)):
            return refusal(403, 'access_denied')
        failure = self.current(request)
        if failure:
            return failure
        digest = hashlib.sha256(request.content).hexdigest()
        previous = self.holds.get(body['operation_id'])
        if previous:
            return httpx.Response(200, json=previous[1]) if previous[0] == digest else refusal(409, 'hold_conflict')
        if body['watch_id'] != WATCH or any(body[name] != value for name, value in self.binding.items()):
            return refusal(409, 'stale')
        receipt = {name: body[name] for name in ('actor_id', 'organization_id', 'quote_id', 'quote_revision',
                                                  'policy_revision', 'operation_id', 'subject_id', 'watch_id',
                                                  'source_revision')}
        receipt.update(state='held', work_held=True, handover_held=True, payout_held=True, invalidates_quality=True,
                       hold_revision=len(self.holds) + 1)
        self.holds[body['operation_id']] = (digest, receipt)
        return httpx.Response(200, json=receipt)


@pytest_asyncio.fixture
async def live(database_url, database_owner_url):
    await db.migrate(database_owner_url, MODULES)
    app = create_app(Settings(database_url=database_url, modules_path=MODULES, service_name='service-operations'))
    app.state.pool = await db.create_pool(database_url)
    orders = Orders()
    app.state.l19_clients = {
        'identity': DependencyClient('identity', 'http://fixture', transport=httpx.MockTransport(orders.respond)),
        'orders': DependencyClient('orders', 'http://fixture', timeout=0.5, transport=httpx.MockTransport(orders.respond)),
    }
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations') as client:
        yield client, app, orders
    for item in app.state.l19_clients.values():
        await item.aclose()
    await app.state.pool.close()


def command(number=1, **changes):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    return {'schema_version': 'authorized-work.v1', 'operation_id': str(UUID(int=1000 + number)), 'subject_id': JOB,
            'watch_id': WATCH, 'actor_id': ACTOR, 'organization_id': ORG, 'expected_revision': 0, 'source_revision': 1,
            'quote_id': QUOTE, 'quote_revision': 1, 'policy_revision': 1, 'kind': 'progress', 'line_ids': [LINE],
            'parts': [], 'readings': [], 'note': 'Synthetic observation', 'observed_at': now.isoformat(),
            'next_actor': ACTOR, 'next_action': 'Check actual work', 'next_review_at': (now + timedelta(hours=1)).isoformat(),
            **changes}


def incident(number, kind='damage', **changes):
    return command(number, kind=kind, line_ids=[], **changes)


async def post(client, body, token='staff'):
    return await client.post(BASE + '/commands', params={'organization_id': ORG}, json=body,
                             headers={'Authorization': 'Bearer ' + token})


async def get(client, path, token='staff', **params):
    return await client.get(BASE + path, params={'organization_id': ORG, **params},
                            headers={'Authorization': 'Bearer ' + token})


async def count(app, table):
    async with app.state.pool.acquire() as conn:
        return await conn.fetchval(f'SELECT count(*) FROM {table}')


async def refused(client, app, body, status, code):
    """The refusal, in the module's error envelope, with nothing retained as work."""
    response = await post(client, body)
    assert response.status_code == status, response.text
    assert response.json()['error']['code'] == code
    assert await count(app, OPERATIONS) == 0
    return response.json()['error']


@pytest.mark.asyncio
async def test_a_peer_address_is_taken_under_either_name(live, monkeypatch):
    address = next(module for module in list(sys.modules.values())
                   if str(getattr(module, '__file__', '') or '').endswith('authorized-work/dependencies.py')).address
    monkeypatch.delenv('BT_ORDERS_URL', raising=False)
    monkeypatch.delenv('ORDERS_API_URL', raising=False)
    assert address('orders') == 'http://orders:8000'
    monkeypatch.setenv('ORDERS_API_URL', 'http://orders.internal:8000')
    assert address('orders') == 'http://orders.internal:8000'
    monkeypatch.setenv('BT_ORDERS_URL', 'http://orders.named:8000')
    assert address('orders') == 'http://orders.named:8000'


@pytest.mark.asyncio
async def test_live_read_progress_and_lookup(live):
    client, app, orders = live
    read = await get(client, '/subjects/' + JOB)
    assert read.status_code == 200, read.text
    assert read.json()['watch_id'] == WATCH and read.json()['expected_revision'] == 0
    # One body, sent twice: a resend is the same bytes, never a second build of the same command.
    progress = command()
    recorded = await post(client, progress)
    assert recorded.status_code == 200, recorded.text
    assert recorded.json()['state'] == 'recorded' and recorded.json()['release_eligible'] is False
    assert (await post(client, progress)).json() == recorded.json()
    found = await get(client, '/operations/' + command()['operation_id'])
    assert found.status_code == 200 and found.json() == recorded.json()
    history = await get(client, f'/subjects/{JOB}/observations')
    assert history.status_code == 200 and history.json()['total'] == 1


@pytest.mark.asyncio
async def test_refusal_stale(live):
    client, app, orders = live
    orders.binding['source_revision'] = 2
    error = await refused(client, app, command(), 409, 'stale')
    assert error['details'] == {'not_applied': True}
    assert error['message'] == 'This job changed. Reload it and try again.'


@pytest.mark.asyncio
async def test_refusal_denied(live):
    client, app, orders = live
    orders.refuse_capability = True
    error = await refused(client, app, command(), 403, 'denied')
    assert error['details'] == {'not_applied': False}
    assert await count(app, REJECTIONS) == 0
    assert (await get(client, '/subjects/' + JOB)).status_code == 403


@pytest.mark.asyncio
async def test_refusal_expired(live):
    client, app, orders = live
    orders.valid = timedelta(seconds=-1)
    error = await refused(client, app, command(), 409, 'expired')
    assert error['details'] == {'not_applied': True}
    assert await count(app, REJECTIONS) == 1


@pytest.mark.asyncio
async def test_refusal_unpaid(live):
    client, app, orders = live
    # The very same command both times: built twice, a clock second could pass between them and make it a new one.
    body = command()
    for state in ('pending', 'unpaid'):
        orders.payment = state
        error = await refused(client, app, body, 409, 'unpaid')
        assert error['message'] == "Work on this job waits until the customer's payment is held."
        assert error['details'] == {'not_applied': True}
    assert await count(app, REJECTIONS) == 1


@pytest.mark.asyncio
async def test_refusal_custody_not_current(live):
    client, app, orders = live
    orders.custody = False
    for body in (command(), incident(2)):
        error = await refused(client, app, body, 409, 'custody_not_current')
        assert error['details'] == {'not_applied': True}
    assert orders.hold_calls == []
    assert await count(app, REJECTIONS) == 2


@pytest.mark.asyncio
async def test_refusal_commitment_not_current(live):
    client, app, orders = live
    orders.committed = False
    for body in (command(), incident(2, 'loss')):
        error = await refused(client, app, body, 409, 'commitment_not_current')
        assert error['details'] == {'not_applied': True}
    assert orders.hold_calls == []
    assert await count(app, REJECTIONS) == 2


@pytest.mark.asyncio
async def test_hold_receipt_pauses_the_job(live):
    client, app, orders = live
    assert (await post(client, command())).status_code == 200
    held = await post(client, incident(2, expected_revision=1))
    assert held.status_code == 200, held.text
    assert held.json()['state'] == 'paused' and held.json()['hold_revision'] == 1
    assert held.json()['release_eligible'] is False
    assert orders.hold_calls == [incident(2)['operation_id']]
    # Orders now holds the job, so progress is refused with a kept receipt and nothing recorded.
    paused = await post(client, command(3, expected_revision=2))
    assert paused.status_code == 409
    assert paused.json()['error']['code'] == 'paused' and paused.json()['error']['details'] == {'not_applied': True}
    assert await count(app, OPERATIONS) == 2
    assert await count(app, REJECTIONS) == 1
    listed = await get(client, '/jobs')
    assert listed.status_code == 200 and listed.json()['items'][0]['held'] is True


@pytest.mark.asyncio
async def test_pending_job_when_orders_does_not_answer(live):
    client, app, orders = live
    orders.delay = 1
    # The same body is sent again below, as a real resend is; building it twice could cross a second boundary.
    hold = incident(1)
    pending = await post(client, hold)
    assert pending.status_code == 200, pending.text
    assert pending.json()['state'] == 'pending' and pending.json()['pending_reason'] == 'orders_hold'
    assert orders.holds == {}
    lookup = await get(client, '/operations/' + incident(1)['operation_id'])
    assert lookup.json() == pending.json()
    orders.delay = 0
    held = await post(client, hold)
    assert held.status_code == 200, held.text
    assert held.json()['state'] == 'paused' and held.json()['hold_revision'] == 1
    assert orders.hold_calls == [incident(1)['operation_id']] * 2


@pytest.mark.asyncio
async def test_jobs_list_shows_held_while_a_hold_is_unconfirmed(live):
    # Regression: the list said a job was ready for work while its hold was still waiting on Orders.
    client, app, orders = live
    orders.delay = 1
    pending = await post(client, incident(1))
    assert pending.status_code == 200 and pending.json()['state'] == 'pending', pending.text
    assert orders.holds == {}
    listed = await get(client, '/jobs')
    assert listed.status_code == 200, listed.text
    assert [item['held'] for item in listed.json()['items']] == [True]


@pytest.mark.asyncio
async def test_read_only_member_cannot_write_anything(live):
    client, app, orders = live
    response = await post(client, incident(1), token='records-only')
    assert response.status_code == 403
    assert response.json()['error']['code'] == 'denied'
    assert orders.hold_calls == []
    assert await count(app, OPERATIONS) == 0 and await count(app, REJECTIONS) == 0
    assert (await get(client, '/subjects/' + JOB, token='records-only')).status_code == 200


@pytest.mark.asyncio
async def test_jobs_list_and_invalid_cursor(live):
    client, app, orders = live
    listed = await get(client, '/jobs', limit=5)
    assert listed.status_code == 200, listed.text
    assert listed.json() == {'items': [{'id': JOB, 'watch_id': WATCH, 'order_kind': 'service', 'payment_state': 'paid_held',
                                        'custody': True, 'held': False, 'hold_kind': None, 'held_since': None,
                                        'created_at': '2026-11-20T09:00:00+00:00'}],
                             'next_cursor': None}
    wrong = await get(client, '/jobs', cursor='not-a-page')
    assert wrong.status_code == 422 and wrong.json()['error']['code'] == 'invalid_cursor'
    other = await client.get(BASE + '/jobs', params={'organization_id': 'not-a-business'},
                             headers={'Authorization': 'Bearer staff'})
    assert other.status_code == 422


@pytest.mark.asyncio
async def test_orders_outage_is_unavailable_and_retains_nothing(live):
    client, app, orders = live
    original = orders.respond

    async def down(request):
        if request.url.path.startswith('/v1/work-authority'):
            return refusal(503, 'orders_unavailable')
        return await original(request)
    await app.state.l19_clients['orders'].aclose()
    app.state.l19_clients['orders'] = DependencyClient('orders', 'http://fixture', transport=httpx.MockTransport(down))
    response = await post(client, command())
    assert response.status_code == 503 and response.json()['error']['code'] == 'unavailable'
    assert await count(app, OPERATIONS) == 0 and await count(app, REJECTIONS) == 0
    assert (await get(client, '/jobs')).status_code == 503


async def mine(client, subject=JOB, token='customer'):
    return await client.get(f'{BASE}/mine/{subject}', headers={'Authorization': 'Bearer ' + token})


@pytest.mark.asyncio
async def test_a_customer_reads_the_steps_of_their_own_job_without_internal_notes(live):
    client, app, orders = live
    empty = await mine(client)
    assert empty.status_code == 200, empty.text
    assert empty.json() == {'subject_id': JOB, 'paused': False, 'items': []}
    first = command(1, note='Private bench note')
    assert (await post(client, first)).status_code == 200
    waiting = command(2, kind='waiting_parts', line_ids=[], expected_revision=1, note='Private supplier note')
    assert (await post(client, waiting)).status_code == 200
    shown = await mine(client)
    assert shown.status_code == 200, shown.text
    assert [item['kind'] for item in shown.json()['items']] == ['progress', 'waiting_parts']
    assert all(set(item) == {'kind', 'noted_at'} for item in shown.json()['items'])
    assert datetime.fromisoformat(shown.json()['items'][0]['noted_at']) == datetime.fromisoformat(first['observed_at'])
    # Waiting for a part is a step, not a pause: the next step can still be recorded.
    assert shown.json()['paused'] is False
    assert 'Private' not in shown.text and ACTOR not in shown.text


@pytest.mark.asyncio
async def test_job_steps_are_refused_to_anyone_but_the_jobs_customer(live):
    client, app, orders = live
    assert (await post(client, command())).status_code == 200
    stranger = await mine(client, token='stranger')
    assert stranger.status_code == 403 and stranger.json()['error']['code'] == 'denied'
    assert (await mine(client, subject=str(UUID(int=999)))).status_code == 403
    assert (await client.get(f'{BASE}/mine/{JOB}')).status_code == 401
    orders.order_kind = 'sale'
    assert (await mine(client)).status_code == 403


@pytest.mark.asyncio
async def test_only_a_second_member_who_may_work_jobs_records_the_quality_check(live):
    client, app, orders = live
    path = f'/subjects/{JOB}/quality'

    async def standing(token):
        response = await get(client, path, token=token)
        assert response.status_code == 200, response.text
        return response.json()['status'], response.json()['blocked']

    async def record(body, token):
        return await client.post(BASE + path, params={'organization_id': ORG}, json=body,
                                 headers={'Authorization': 'Bearer ' + token})

    assert await standing('checker') == ('work_open', 'work_not_complete')
    assert (await post(client, command())).status_code == 200
    assert await standing('staff') == ('awaiting_check', 'own_work')
    assert await standing('records-only') == ('awaiting_check', 'read_only')
    finding = {'note': 'Synthetic finding', 'passed': True}
    entry = {'schema_version': 'authorized-work.v1', 'operation_id': str(UUID(int=2001)), 'expected_revision': 1,
             'tests': [{'name': 'Synthetic test', 'result': 'Synthetic result', 'passed': True}],
             'condition': finding, 'fit': finding, 'returned_parts': finding}
    for token, status, code in (('staff', 409, 'own_work'), ('records-only', 403, 'denied')):
        response = await record(entry, token)
        assert (response.status_code, response.json()['error']['code']) == (status, code), response.text
    for broken in (entry | {'tests': []}, entry | {'passed': True}, entry | {'fit': {'note': '  ', 'passed': True}},
                   entry | {'condition': {'note': 'Synthetic finding', 'passed': 'yes'}}):
        assert (await record(broken, 'checker')).status_code == 422
    orders.holds['held'] = None
    held = await record(entry, 'checker')
    assert (held.status_code, held.json()['error']['code']) == (409, 'paused'), held.text
    orders.holds.clear()
    assert await count(app, 'l19_authorized_work_checks') == 0
    passed = await record(entry, 'checker')
    assert passed.status_code == 200, passed.text
    assert passed.json()['status'] == 'passed' and passed.json()['checks'][0]['by_you'] is True
    assert (await record(entry, 'checker')).json() == passed.json()
    assert await count(app, 'l19_authorized_work_checks') == 1
