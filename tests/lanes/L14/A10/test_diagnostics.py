import asyncio
import json
from uuid import UUID

import httpx
import pytest

from diagnostics import FailedExchange, call_evidence, failure_fields
from native_provider import NativeProvider
from run_native import new_report, run_claimed


def identifier(number):
    return str(UUID(int=number))


@pytest.mark.parametrize('notice_failure, reason, route, status, request_id, kind', [
    ('unavailable', 'communications_http_503', '/v1/bid-notice-receipts/' + identifier(601),
     503, 'notice_503', 'incomplete_prerequisite'),
    ('missing_inbox', 'inbox_binding_missing', '/v1/inbox', 200, 'actual-inbox-200', 'assertion_failure'),
    ('missing_notice', 'bid_notice_binding_missing', '/v1/bid-notices', 200, 'actual-notice-200', 'assertion_failure'),
    ('malformed_page', 'inbox_page_shape', '/v1/inbox', 200, 'actual-inbox-200', 'assertion_failure'),
])
def test_measured_failures_survive_other_bidder_and_notice_successes(
        tmp_path, monkeypatch, notice_failure, reason, route, status, request_id, kind):
    lot = {'id': identifier(500)}

    class Writer:
        port = 8104

        def __init__(self, path):
            pass

        async def start(self):
            pass

        async def stop(self):
            pass

    class SampleOwner(NativeProvider):
        async def prepare(self):
            self.tokens = {person: str(person) for person in range(200)}

        async def renew_session(self, actor):
            pass

        async def lot(self, name):
            return lot

        async def snapshot(self, subject):
            return lot

        async def command(self, current, actor):
            return {'amount_minor': 100}

        async def maybe_restart_writer(self, minimum_acks):
            pass

    def unavailable(request_id):
        return httpx.Response(503, json={'error': {'code': 'owner_unavailable', 'detail': 'private-exchange-data'}},
                              headers={'X-Request-ID': request_id, 'X-Private': 'private-exchange-header'})

    def handle(request):
        person = int(request.headers['Authorization'].removeprefix('Bearer '))
        route = request.url.path
        sequence = person + 1
        source = {'event_id': identifier(600 + person), 'auction_id': lot['id'],
                  'sequence': sequence, 'revision': sequence + 1, 'kind': 'bid_accepted'}
        notice, inbox = identifier(900 + person), identifier(1200 + person)
        if route.endswith('/bids'):
            if person == 0:
                return unavailable('admission-503')
            payload = {'status': 'succeeded', 'operation_id': identifier(1500 + person),
                       'revision': source['revision'], 'accepted_sequence': sequence}
        elif '/bid-receipts/' in route:
            payload = source
        elif '/bid-notice-receipts/' in route:
            if person == 1 and notice_failure == 'unavailable':
                return unavailable('notice_503')
            payload = {**source, 'notice_id': notice, 'inbox_id': inbox,
                       'available_at': '2026-11-25T00:00:00+00:00'}
        elif route.endswith('/bid-notices'):
            if person == 1 and notice_failure == 'missing_notice':
                return httpx.Response(200, json={'items': []}, headers={'X-Request-ID': 'actual-notice-200'})
            payload = {'items': [{**source, 'id': notice}]}
        elif route.endswith('/inbox'):
            if person == 1 and notice_failure in ('missing_inbox', 'malformed_page'):
                items = [] if notice_failure == 'missing_inbox' else [{'private-field': 'private-exchange-data'}]
                return httpx.Response(200, json={'items': items}, headers={'X-Request-ID': 'actual-inbox-200'})
            payload = {'items': [{'id': inbox, 'resource_id': lot['id'], 'kind': source['kind'], 'required': True}]}
        else:
            raise AssertionError('Unexpected route')
        return httpx.Response(200, json=payload, headers={'X-Request-ID': 'successful-sibling'})

    monkeypatch.setattr('run_native.Replica', Writer)
    monkeypatch.setattr('run_native.NativeProvider', SampleOwner)
    monkeypatch.setattr('run_native.SCENARIOS', ('bidders', 'notices'))
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    assert asyncio.run(run_claimed(tmp_path, {}, new_report())) == 1
    text = (tmp_path / 'scenarios/a10/summary.json').read_text()
    assert all(secret not in text for secret in ('private-exchange-data', 'private-exchange-header',
                                                   'successful-sibling', 'Authorization'))
    rows = json.loads(text)['scenarios']
    assert rows['bidders']['participant_failures'] == {'auction_http_503': 1}
    assert rows['notices']['participant_failures'] == {'bid_not_acknowledged': 1, reason: 1}
    expected = [('bidders', 1, 'incomplete_prerequisite', {'service': 'auction', 'method': 'POST',
                 'route': f"/v1/auctions/{lot['id']}/bids", 'status': 503, 'request_id': 'admission-503'}),
                ('notices', 2, kind, {'service': 'communications', 'method': 'GET', 'route': route,
                 'status': status, 'request_id': request_id})]
    for name, errors, failure_kind, call in expected:
        row = rows[name]
        assert row['measurements']['samples'] == 200 and row['measurements']['errors'] == errors
        assert row['measurements']['p50_ms'] is not None and row['measurements']['p95_ms'] is not None
        assert row['failure_kind'] == failure_kind
        assert row['failing_call'] == call


def test_fresh_replay_attributes_a_duplicate_to_its_own_page():
    lot, notice, inbox = (identifier(i) for i in range(1, 4))
    binding = {'auction_id': lot, 'sequence': 1, 'kind': 'bid_accepted', 'notice_id': notice, 'inbox_id': inbox}
    row = {'resource_id': lot, 'id': inbox, 'kind': 'bid_accepted', 'required': True}

    def handle(request):
        if request.url.path.endswith('/bid-notices'):
            return httpx.Response(200, json={'items': [{**binding, 'id': notice}]})
        if 'cursor' not in request.url.params:
            return httpx.Response(200, json={'items': [row], 'next_cursor': identifier(4)},
                                  headers={'X-Request-ID': 'original-page'})
        assert request.url.params['cursor'] == identifier(4)
        return httpx.Response(200, json={'items': [{**row, 'id': identifier(5)}], 'next_cursor': identifier(6)},
                              headers={'X-Request-ID': 'duplicate-page'})

    async def observe():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            provider = NativeProvider(None, {}, None, client)
            with pytest.raises(FailedExchange, match='inbox_binding_mismatch') as error:
                await provider.assert_unique_notice(binding, None, fresh_replay=True)
            return failure_fields(error.value)

    assert asyncio.run(observe()) == {'failure_kind': 'assertion_failure', 'failing_call': {
        'service': 'communications', 'method': 'GET', 'route': '/v1/inbox', 'status': 200, 'request_id': 'duplicate-page'}}


@pytest.mark.parametrize('value,expected', [('abc-123_X', 'abc-123_X'), ('unsafe value', None), ('a' * 101, None)])
def test_call_projection_bounds_path_and_request_id(value, expected):
    response = httpx.Response(503, headers={'X-Request-ID': value})
    assert call_evidence('identity', 'GET', '/account?private=secret', response) == {
        'service': 'identity', 'method': 'GET', 'route': '/account', 'status': 503, 'request_id': expected}
    assert call_evidence('identity', 'GET', '/' + 'a' * 240, response) is None
    assert call_evidence('identity', 'OPTIONS', '/account', response) is None


def test_transport_failure_has_no_status_or_request_id():
    def handle(request):
        raise httpx.ConnectError('private-exception-message')

    async def observe():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            provider = NativeProvider(None, {}, None, client)
            with pytest.raises(FailedExchange) as error:
                await provider.request('communications', 'GET', '/v1/inbox?limit=20')
            return failure_fields(error.value)

    assert asyncio.run(observe()) == {'failure_kind': 'incomplete_prerequisite', 'failing_call': {
        'service': 'communications', 'method': 'GET', 'route': '/v1/inbox', 'status': None, 'request_id': None}}
