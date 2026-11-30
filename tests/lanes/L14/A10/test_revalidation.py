import argparse
import asyncio
from contextlib import contextmanager
from datetime import datetime
import fcntl
import json
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest

import revalidation as proof
from native_provider import NativeProvider
from run_native import claim_stock, new_report, revalidate, write_report


def identifier(int_value):
    return str(UUID(int=int_value))


def hex_id(int_value):
    return UUID(int=int_value).hex


@pytest.fixture
def retained_run(tmp_path, monkeypatch):
    monkeypatch.setattr(proof, 'Dataset', lambda: SimpleNamespace(bidders=2))
    clock = SimpleNamespace(now=1773200000)
    monkeypatch.setattr(proof, 'time', SimpleNamespace(time=lambda: clock.now, monotonic=proof.time.monotonic))
    subjects = [identifier(i) for i in range(1, 4)]
    emails = [f'sample-{i}@example.test' for i in range(3)]
    credentials = [{'email': email, 'password': 'private-password'} for email in emails]
    accounts = {str(i): {'account': {'id': subject, 'email': email}, 'refresh_cookie': cookie}
                for i, (subject, email, cookie) in enumerate(zip(subjects, emails, ('seller-cookie', 'expired', None)))}
    sessions = {email: {'subject_id': subject, 'refresh_cookie': 'stale-' + str(i)}
                for i, (email, subject) in enumerate(zip(emails, subjects))}
    series = hex_id(9)
    inputs = {'schema_version': 1, 'stock_series': series, 'seller': credentials[0],
              'actors': credentials[1:], 'sessions': sessions}
    proof.private_write(tmp_path / 'walkthrough.local.json', {'accounts': accounts})
    proof.private_write(tmp_path / 'a10-input.json', inputs)
    proof.private_write(tmp_path / 'a10-login-checkpoint.json',
                        {'window_start': clock.now, 'last_at': clock.now, 'used': 49})
    claim_stock(tmp_path, series)
    marker = tmp_path / 'a10-sessions-in-use'
    marker.unlink()
    provider = NativeProvider(tmp_path, inputs, None, None)
    provider.subjects = dict(enumerate(subjects[1:]))
    lot = identifier(30)
    provider.lots['bidders'] = {'id': lot}
    bindings, operations = [], []
    for actor in range(2):
        key, op = identifier(31 + actor), identifier(33 + actor)
        outcome = {'operation_id': op, 'auction_id': lot, 'status': 'succeeded', 'code': 'bid_accepted',
                   'revision': actor + 2, 'accepted_sequence': actor + 1}
        operations.append((key, outcome))
        provider.retain_operation(actor, lot, key, 'bid', outcome)
        provider.acknowledged.append((actor, key, outcome))
        binding = {'auction_id': lot, 'sequence': actor + 1, 'revision': actor + 2, 'kind': 'bid_accepted',
                   'event_id': identifier(35 + actor), 'notice_id': identifier(37 + actor),
                   'inbox_id': identifier(39 + actor), 'available_at': proof.utc()}
        provider.bound_notices[(actor, binding['event_id'], 'bid_accepted')] = binding
        bindings.append(binding)
    report = new_report()
    report['revalidation_bindings_digest'] = proof.retain_bindings(tmp_path, provider, report['source_revision'])
    report['status'] = 'passed'
    write_report(tmp_path, report)
    summary = tmp_path / 'scenarios/a10/summary.json'
    source = 'native-source-fingerprint'
    initial = proof.digest(report)
    proof.private_write(summary.with_name('owner-binding.json'), {
        'schema_version': 1, 'stock_series': series, 'source_revision': source, 'dispatch_status': 0,
        'report_digest': initial, 'owner_revision': report['source_revision']})

    def invoke(attempt, **overrides):
        args = {'stock_series': series, 'source_revision': source, 'initial_report_digest': initial,
                'revalidation_id': hex_id(100), 'attempt_id': hex_id(attempt), **overrides}
        status = asyncio.run(revalidate(tmp_path, argparse.Namespace(**args)))
        path = summary.parent / 'revalidation' / args['revalidation_id'] / (args['attempt_id'] + '.json')
        return status, json.loads(path.read_text()) if path.exists() else None

    @contextmanager
    def lease():
        path = tmp_path / 'walkthrough.local.lock'
        path.touch(mode=0o600)
        with path.open('r+') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            with monkeypatch.context() as scope:
                scope.setenv('BT_WALKTHROUGH_LEASE_FD', str(handle.fileno()))
                yield

    def handback():
        journal_path = tmp_path / 'walkthrough.local.json'
        journal = proof.private_json(journal_path)
        private_input = proof.private_json(tmp_path / 'a10-input.json')
        for record in journal['accounts'].values():
            email = record['account']['email']
            record['refresh_cookie'] = private_input['sessions'][email]['refresh_cookie']
        proof.private_write(journal_path, journal)
        marker.unlink()

    return SimpleNamespace(invoke=invoke, lease=lease, handback=handback, marker=marker, clock=clock,
                           series=series, summary=summary, emails=emails, subjects=subjects,
                           operations=operations, bindings=bindings,
                           cursor=proof.bindings_path(tmp_path, series).with_name(f'revalidation-{hex_id(100)}.json'),
                           input_path=tmp_path / 'a10-input.json')


def install_wire(monkeypatch, run, *, mismatch=None, malformed=None):
    calls = []

    def handle(request):
        method, route = request.method, request.url.path
        calls.append((method, route))
        if route == '/api/web/v1/identity/v1/accounts/refresh':
            assert method == 'POST' and request.headers['Cookie'] == 'bt_refresh=expired'
            return httpx.Response(401)
        if route == '/api/web/v1/identity/v1/accounts/login':
            assert method == 'POST'
            person = run.emails.index(json.loads(request.content)['email'])
            assert person in (1, 2)
            if mismatch == 'window':
                return httpx.Response(429, headers={'X-Request-ID': 'identity-window'})
            return httpx.Response(200, json={'access_token': str(person),
                'account': {'id': run.subjects[0 if mismatch == 'identity' else person],
                            'email': run.emails[person]}},
                headers={'Set-Cookie': f'bt_refresh=current-{person}'})
        assert method == 'GET'
        person = int(request.headers['Authorization'].removeprefix('Bearer '))
        assert person in (1, 2)
        key, operation = run.operations[person - 1]
        notice = run.bindings[person - 1]
        source = {key: notice[key] for key in proof.SOURCE_FIELDS}
        if route in ('/v1/accounts/me', '/v1/contacts'):
            assert request.url.port == 8101
            payload = ({'id': run.subjects[person], 'email': run.emails[person]} if route.endswith('me')
                       else {'email_verified': True})
        elif route == '/v1/auction-operations/by-key/' + key:
            assert request.url.port == 8103
            payload = {**operation, 'revision': 999} if mismatch == 'owner' else operation
        elif route == f"/v1/auctions/{notice['auction_id']}/bid-receipts/{notice['sequence']}":
            assert request.url.port == 8103 and request.url.params['kind'] == 'bid_accepted'
            payload = {**source, 'event_id': identifier(90)} if mismatch == 'receipt' else source
        elif route == '/v1/bid-notice-receipts/' + notice['event_id']:
            assert request.url.port == 8108 and request.url.params['kind'] == 'bid_accepted'
            if mismatch == 'receipt_status':
                return httpx.Response(404, json=notice, headers={'X-Request-ID': 'current-owner'})
            payload = {**notice, 'inbox_id': identifier(99)} if mismatch == 'notice' else notice
        elif route == '/v1/bid-notices':
            assert request.url.port == 8108
            payload = {'items': [{**source, 'id': notice['notice_id']}]}
        elif route == '/v1/inbox':
            assert request.url.port == 8108
            payload = {'items': [{'id': notice['inbox_id'], 'kind': notice['kind'], 'required': True,
                                  'resource_id': notice['auction_id']}]}
        else:
            raise AssertionError('Unexpected method or route')
        if malformed is not None and route == malformed[0]:
            _, field, value = malformed
            payload = ({'items': [{**payload['items'][0], field: value}]} if route == '/v1/bid-notices'
                       else {**payload, field: value})
        return httpx.Response(200, json=payload, headers={'X-Request-ID': 'current-owner'})

    client = httpx.AsyncClient
    monkeypatch.setattr(proof.httpx, 'AsyncClient',
                        lambda **kwargs: client(transport=httpx.MockTransport(handle), **kwargs))
    return calls


def test_owner_reads_resume_with_new_attempt_and_current_subject_cookie(retained_run, monkeypatch):
    run = retained_run
    calls = install_wire(monkeypatch, run)
    initial_bytes = run.summary.read_bytes()
    with run.lease():
        status, deferred = run.invoke(101)
        assert status == 75 and deferred['status'] == 'deferred'
        assert deferred['cursor'] == {'next': 1, 'total': 2}
        assert deferred['failure']['participant'] == 1
        assert datetime.fromisoformat(deferred['retry_at']).timestamp() == run.clock.now + 901
        assert run.marker.exists()
        assert run.invoke(102)[1]['failure']['reason'] == 'a10_session_checkpoint_handoff_required'
        run.handback()
        checkpoint = proof.private_json(run.summary.parents[2] / 'walkthrough.local.json')
        assert [checkpoint['accounts'][str(i)]['refresh_cookie'] for i in range(3)] == [
            'seller-cookie', 'current-1', None]
        prior = calls[:]
        assert run.invoke(103)[0] == 75
        assert calls == prior and not run.marker.exists()
        run.clock.now += 901
        status, complete = run.invoke(104)
        assert status == 0 and complete['status'] == 'passed' and complete['retry_at'] is None
        assert complete['cursor'] == {'next': 2, 'total': 2}
        for name, rows in complete['rows'].items():
            assert [row['participant'] for row in rows] == [0, 1]
            assert rows[0] == deferred['rows'][name][0]
            assert rows[0]['checked_at'] != rows[1]['checked_at']
        assert calls.count(('GET', '/v1/auction-operations/by-key/' + run.operations[0][0])) == 1
        assert [route.rsplit('/', 1)[-1] for method, route in calls if method == 'POST'] == [
            'refresh', 'login', 'login']
        run.handback()
        assert run.invoke(104) == (1, complete)
        prior = calls[:]
        status, replacement = run.invoke(105)
        assert status == 0 and replacement == {**complete, 'attempt_id': hex_id(105)}
        assert calls == prior and not run.marker.exists()
    assert run.summary.read_bytes() == initial_bytes
    assert 'private-password' not in json.dumps(complete) and 'current-1' not in json.dumps(complete)


@pytest.fixture
def interrupted_terminal(retained_run, monkeypatch):
    run = retained_run
    checkpoint = run.input_path.with_name('a10-login-checkpoint.json')
    proof.private_write(checkpoint, {'window_start': run.clock.now, 'last_at': run.clock.now, 'used': 0})
    with monkeypatch.context() as scope:
        calls = install_wire(scope, run)
        make_client = proof.httpx.AsyncClient

        class InterruptedExit:
            def __init__(self, **kwargs):
                self.client = make_client(**kwargs)

            async def __aenter__(self):
                return await self.client.__aenter__()

            async def __aexit__(self, *error):
                await self.client.__aexit__(*error)
                assert proof.private_json(run.cursor)['next'] == 2
                raise asyncio.CancelledError()

        scope.setattr(proof.httpx, 'AsyncClient', InterruptedExit)
        with run.lease():
            status, interrupted = run.invoke(101)
            assert status == 124 and interrupted['status'] == 'failed'
        assert calls and run.marker.exists()

    def unexpected_client(**kwargs):
        pytest.fail('Terminal recovery opened an HTTP client')

    monkeypatch.setattr(proof.httpx, 'AsyncClient', unexpected_client)
    return run, interrupted


def test_terminal_cursor_republishes_after_interruption_without_new_reads(interrupted_terminal):
    run, interrupted = interrupted_terminal
    original_rows = proof.private_json(run.cursor)['rows']
    run.clock.now += 901
    with run.lease():
        assert run.invoke(102)[1]['failure']['reason'] == 'a10_session_checkpoint_handoff_required'
        run.handback()
        status, result = run.invoke(103)
        assert status == 0 and result['status'] == 'passed'
        assert result['attempt_id'] != interrupted['attempt_id'] and result['revalidation_id'] == interrupted['revalidation_id']
        assert result['rows'] == original_rows and result['cursor'] == {'next': 2, 'total': 2}
        assert result['retry_at'] is None and 'failure' not in result and not run.marker.exists()
        assert run.invoke(103) == (1, result)


@pytest.mark.parametrize('field', ['binding', 'owner', 'receipt', 'notice', 'utc', 'retry', 'claim', 'stock'])
def test_malformed_terminal_cursor_cannot_be_published(interrupted_terminal, field):
    run, _ = interrupted_terminal
    with run.lease():
        run.handback()
        cursor = proof.private_json(run.cursor)
        expected = 'a10_revalidation_cursor_unavailable'
        if field == 'binding':
            cursor['binding']['revalidation_id'] = hex_id(200)
        elif field == 'owner':
            cursor['rows']['owner'][1]['participant'] = True
        elif field == 'receipt':
            cursor['rows']['receipt'].pop()
        elif field == 'notice':
            cursor['rows']['notice'][0]['inbox_id'] = identifier(99)
        elif field == 'utc':
            cursor['rows']['notice'][0]['checked_at'] = '2026-11-25T00:00:00+01:00'
        elif field == 'retry':
            cursor['retry_at'] = proof.utc()
        elif field == 'claim':
            run.cursor.parent.rename(run.cursor.parent.with_name('missing-claim'))
            expected = 'a10_permanent_claim_required'
        else:
            inputs = proof.private_json(run.input_path)
            inputs['stock_series'] = hex_id(200)
            proof.private_write(run.input_path, inputs)
            expected = 'a10_current_same_series_input_required'
        if field != 'claim':
            proof.private_write(run.cursor, cursor)
        status, result = run.invoke(102)
    assert status == 1 and result['status'] == 'failed' and result['failure']['reason'] == expected
    assert result['rows'] == proof.empty_rows() and not run.marker.exists()


def test_terminal_cursor_success_requires_durable_new_report(interrupted_terminal, monkeypatch):
    run, _ = interrupted_terminal

    def unavailable(path, report):
        assert report['status'] == 'passed' and path.name == hex_id(102) + '.json'
        raise OSError('Cannot persist the result')

    with run.lease():
        run.handback()
        with monkeypatch.context() as scope:
            scope.setattr('run_native.private_write', unavailable)
            assert run.invoke(102) == (1, None)
        assert run.invoke(103)[0] == 0


@pytest.mark.parametrize('mismatch,check,code', [('owner', 'owner', 200), ('receipt', 'receipt', 200),
    ('notice', 'notice', 200), ('receipt_status', 'notice', 404)])
def test_live_binding_mismatch_is_attributed_and_does_not_advance(retained_run, monkeypatch, mismatch, check, code):
    run = retained_run
    calls = install_wire(monkeypatch, run, mismatch=mismatch)
    with run.lease():
        status, result = run.invoke(101)
    assert status == 1 and result['status'] == 'failed' and result['retry_at'] is None
    assert result['cursor'] == {'next': 0, 'total': 2}
    assert result['failure']['check'] == check
    assert result['failure']['failure_kind'] == ('incomplete_prerequisite' if code == 404 else 'assertion_failure')
    call = result['failure']['failing_call']
    assert call['request_id'] == 'current-owner' and call['status'] == code and '?' not in call['route']
    if code == 404:
        assert not any(route in ('/v1/bid-notices', '/v1/inbox') for _, route in calls)
    assert len(result['rows']['owner']) == (check != 'owner')
    assert len(result['rows']['receipt']) == (check == 'notice')
    assert not result['rows']['notice']


@pytest.mark.parametrize('target,field,value', [
    (target, 'sequence', value) for target in ('source', 'receipt', 'listing') for value in (True, 1.0, 0)
] + [('source', 'revision', 2.0), ('receipt', 'revision', 2.0)])
def test_malformed_live_generations_are_not_current_evidence(retained_run, monkeypatch, target, field, value):
    run = retained_run
    binding = run.bindings[0]
    service, check, route, reason = {
        'source': ('auction', 'receipt', f"/v1/auctions/{binding['auction_id']}/bid-receipts/1",
                   'auction_source_receipt_mismatch'),
        'receipt': ('communications', 'notice', '/v1/bid-notice-receipts/' + binding['event_id'],
                    'communications_receipt_mismatch'),
        'listing': ('communications', 'notice', '/v1/bid-notices', 'bid_notice_page_shape'),
    }[target]
    calls = install_wire(monkeypatch, run, malformed=(route, field, value))
    with run.lease():
        status, result = run.invoke(101)
    assert status == 1 and result['status'] == 'failed'
    assert result['cursor'] == {'next': 0, 'total': 2} and not result['rows']['notice']
    assert len(result['rows']['receipt']) == (target != 'source')
    assert result['failure'] == {'participant': 0, 'check': check, 'reason': reason,
        'failure_kind': 'assertion_failure', 'failing_call': {'service': service, 'method': 'GET',
            'route': route, 'status': 200, 'request_id': 'current-owner'}}
    assert calls[-1] == ('GET', route)


def test_measured_identity_429_defers_without_a_second_login(retained_run, monkeypatch):
    run = retained_run
    calls = install_wire(monkeypatch, run, mismatch='window')
    with run.lease():
        status, result = run.invoke(101)
    assert status == 75 and run.marker.exists()
    assert result['failure']['failing_call'] == {'service': 'identity', 'method': 'POST',
        'route': '/v1/accounts/login', 'status': 429, 'request_id': 'identity-window'}
    assert len(calls) == 2


def test_wrong_signed_in_subject_cannot_replace_the_consumed_cookie(retained_run, monkeypatch):
    run = retained_run
    calls = install_wire(monkeypatch, run, mismatch='identity')
    with run.lease():
        status, result = run.invoke(101)
        assert status == 1 and result['failure']['reason'] == 'prepared_session_identity_mismatch'
        assert result['failure']['check'] == 'identity' and len(calls) == 2
        run.handback()
    journal = proof.private_json(run.summary.parents[2] / 'walkthrough.local.json')
    assert journal['accounts']['1']['refresh_cookie'] is None


def test_wrong_claim_or_report_refuses_before_any_auth(retained_run, monkeypatch):
    run = retained_run
    calls = install_wire(monkeypatch, run)
    with run.lease():
        assert run.invoke(101, stock_series=hex_id(10))[1]['failure']['reason'] == 'a10_permanent_claim_required'
        assert run.invoke(102, initial_report_digest='0' * 64)[1]['failure']['reason'] == (
            'a10_same_series_initial_binding_required')
    assert not calls and not run.marker.exists()


def test_missing_exact_lease_or_source_refuses_before_any_auth(retained_run, monkeypatch):
    run = retained_run
    calls = install_wire(monkeypatch, run)
    monkeypatch.delenv('BT_WALKTHROUGH_LEASE_FD', raising=False)
    assert run.invoke(101) == (1, None)
    with run.lease():
        status, result = run.invoke(102, source_revision='other-source')
    assert status == 1 and result['failure']['reason'] == 'a10_same_series_initial_binding_required'
    assert not calls and not run.marker.exists()
