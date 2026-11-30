"""The reviewer lease, the service store and the mounted routes, with the other services faked."""
import asyncio
import importlib.util
import json
import sys
import types
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI

ROOT = Path(__file__).resolve().parents[4]
SELLER, REPORTER, REVIEWER, BIDDER = (str(uuid4()) for _ in range(4))
CASE, LISTING, WATCH, OTHER_WATCH = (str(uuid4()) for _ in range(4))


@pytest.fixture
def module(monkeypatch):
    """The trust module as the service loads it, with its published contract."""
    spec = importlib.util.spec_from_file_location(
        'l19_checks_contract', ROOT / 'packages/contracts-trust/fraud-signals/v1.py')
    contract = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(contract)
    monkeypatch.setitem(sys.modules, 'bt_contracts.trust.fraud_signals.v1', contract)
    package = types.ModuleType('l19_checks')
    package.__path__ = [str(ROOT / 'services/trust/modules/fraud-signals')]
    monkeypatch.setitem(sys.modules, 'l19_checks', package)
    for name in ('core', 'adapter', 'provider', 'store', 'routes'):
        monkeypatch.delitem(sys.modules, 'l19_checks.' + name, raising=False)
    return importlib.import_module('l19_checks.routes')


class Records:
    """Just the rows the lease and the store read and write."""

    def __init__(self):
        self.case = {'target_kind': 'listing', 'target_id': LISTING, 'subject_id': SELLER,
                     'reporter_id': REPORTER, 'assigned_to': REVIEWER, 'status': 'assigned'}
        self.revisions, self.operations = {}, {}

    @asynccontextmanager
    async def acquire(self, timeout=None):
        yield self

    @asynccontextmanager
    async def transaction(self):
        yield

    async def execute(self, query, *values):
        if query.startswith('INSERT INTO fraud_signal_subjects'):
            self.revisions[values[:3]] = values[3]
        elif query.startswith('INSERT INTO fraud_signal_operations'):
            operation, actor, *scope, digest, result = values
            self.operations[operation] = {'actor': actor, 'scope': tuple(scope),
                                          'digest': digest, 'result': result}

    async def fetchrow(self, query, *values):
        if 'moderation_cases' in query:
            return self.case if str(values[0]) == CASE else None
        return self.operations.get(values[0])

    async def fetchval(self, query, *values):
        if query.startswith('SELECT count'):
            return sum(row['scope'] == values for row in self.operations.values())
        return self.revisions.get(values)

    async def fetch(self, query, *values):
        return [row for row in self.operations.values() if row['scope'] == values[:3]]


class Service:
    def __init__(self, answer, status=200):
        self.answer, self.status, self.calls = answer, status, []

    async def request(self, method, path, **kwargs):
        self.calls.append((path, kwargs.get('params')))
        return httpx.Response(self.status, json=self.answer)


def principal(permissions):
    return {'actor': {'subject_id': REVIEWER, 'organization_id': None}, 'session_id': str(uuid4()),
            'permissions': permissions, 'organizations': [], 'organization_grants': []}


@pytest.fixture
def desk(module, monkeypatch):
    now = datetime.now(timezone.utc)
    photo = lambda watch: {'photo_id': str(uuid4()), 'normalized_hash': 'a' * 64,
                           'normalization_version': 'v1', 'watch_id': watch, 'seller_id': SELLER}
    bids = [{'bid_id': f'auction-{index}:1', 'auction_id': f'auction-{index}', 'bidder_id': BIDDER,
             'seller_id': SELLER, 'accepted_at': (now - timedelta(days=index + 1)).isoformat(),
             'automatic': False} for index in range(3)]
    upstream = {
        'identity': Service(principal(['moderation.review'])),
        'catalog': Service({'listing_id': LISTING, 'watch_id': WATCH, 'seller_id': SELLER,
                            'organization_id': None, 'revision': 4,
                            'photos': [photo(WATCH), photo(OTHER_WATCH)]}),
        'auction': Service({'bids': bids}),
    }
    # The principal's own shape belongs to the shared runtime; read only what the lease reads.
    provider = sys.modules['l19_checks.provider']

    async def current(client, token, request_id):
        answer = client.answer
        return types.SimpleNamespace(permissions=answer['permissions'],
                                     actor=types.SimpleNamespace(subject_id=answer['actor']['subject_id']))

    monkeypatch.setattr(provider, 'current_principal', current)
    app = FastAPI()

    @app.middleware('http')
    async def identify(request, call_next):
        request.state.request_id = 'request-0001'
        return await call_next(request)

    app.include_router(module.router)
    app.state.pool = Records()
    app.state.fraud_signal_clients = upstream

    def call(method, path, **kwargs):
        async def send():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
                return await client.request(method, path, headers={'Authorization': 'Bearer reviewer'}, **kwargs)
        return asyncio.run(send())

    return call, app.state.pool, upstream


def scan(binding, operation='operation-0001'):
    return {'schema_version': 'fraud-signals.v1', 'operation_id': operation,
            'subject_id': binding['subject_id'], 'watch_id': binding['watch_id'],
            'organization_id': binding['organization_id'],
            'expected_revision': binding['record_revision'], 'source_revision': binding['source_revision']}


def test_holder_of_the_case_runs_a_check_and_reads_it_back(desk):
    call, records, upstream = desk
    before = call('GET', f'/v1/fraud-signals/cases/{CASE}')
    assert before.status_code == 200
    assert before.json()['total'] == 0
    assert before.json()['binding'] == {'organization_id': SELLER, 'subject_id': SELLER, 'watch_id': WATCH,
                                        'source_revision': 4, 'record_revision': 0}
    body = scan(before.json()['binding'])
    result = call('POST', f'/v1/fraud-signals/scans?case={CASE}', json=body)
    assert result.status_code == 200
    assert result.json()['state'] == 'review_required'
    assert result.json()['reasons'] == [{'kind': 'exact_photo_reuse', 'count': 1},
                                        {'kind': 'repeated_pair', 'count': 1}]
    assert call('POST', f'/v1/fraud-signals/scans?case={CASE}', json=body).json() == result.json()
    after = call('GET', f'/v1/fraud-signals/cases/{CASE}').json()
    assert after['total'] == 1 and after['binding']['record_revision'] == 1
    assert call('GET', f'/v1/fraud-signals/operations/operation-0001?case={CASE}').json() == result.json()
    assert ('/internal/v1/fraud-facts/bids', {'seller_id': SELLER, 'watch_id': WATCH}) in upstream['auction'].calls
    # A second check must name the revision the first one left behind.
    stale = call('POST', f'/v1/fraud-signals/scans?case={CASE}', json={**body, 'operation_id': 'operation-0002'})
    assert stale.status_code == 409


@pytest.mark.parametrize('change', [
    {'assigned_to': None}, {'assigned_to': str(uuid4())}, {'status': 'decided'}, {'target_kind': 'user'},
    {'reporter_id': REVIEWER}, {'subject_id': REVIEWER},
])
def test_reviewer_without_an_independent_held_case_is_refused(desk, change):
    call, records, _ = desk
    records.case.update(change)
    assert call('GET', f'/v1/fraud-signals/cases/{CASE}').status_code == 403
    assert not records.operations


def test_reviewer_who_bid_or_lacks_permission_is_refused(desk):
    call, _, upstream = desk
    upstream['auction'].answer['bids'][0]['bidder_id'] = REVIEWER
    assert call('GET', f'/v1/fraud-signals/cases/{CASE}').status_code == 403
    upstream['auction'].answer['bids'][0]['bidder_id'] = BIDDER
    upstream['identity'].answer['permissions'] = []
    assert call('GET', f'/v1/fraud-signals/cases/{CASE}').status_code == 403
    assert len(upstream['catalog'].calls) == 1


def test_unread_source_is_never_a_clear_result(desk):
    call, records, upstream = desk
    upstream['auction'].status = 503
    assert call('GET', f'/v1/fraud-signals/cases/{CASE}').status_code == 503
    upstream['auction'].status = 422
    assert call('GET', f'/v1/fraud-signals/cases/{CASE}').status_code == 422
    assert not records.operations


def test_missing_case_reference_and_unknown_case(desk):
    call, _, _ = desk
    assert call('GET', '/v1/fraud-signals').status_code == 422
    assert call('GET', f'/v1/fraud-signals/cases/{uuid4()}').status_code == 403
