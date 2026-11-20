"""Native request, process ownership and fail-closed report checks."""
import asyncio
import json
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from contract import CASES, Dataset
from native_provider import MissingCapability, NativeProvider, Replica, local_url, private_json
from run_native import execute


def test_request_retries_preserve_command_and_reference():
    requests = []
    async def handle(request):
        requests.append(request)
        if len(requests) < 3:
            raise httpx.ReadTimeout('test timeout')
        return httpx.Response(200, json={'status': 'pending'})
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            provider = NativeProvider(None, {}, None, client)
            provider.tokens[0] = 'test-token'
            result = await provider.request('auction', 'POST', '/v1/test', actor=0,
                                            body={'amount_minor': 100}, key='test-operation')
            assert result['status'] == 'pending'
    asyncio.run(scenario())
    assert len(requests) == 3
    assert len({r.headers['Idempotency-Key'] for r in requests}) == 1
    assert len({r.content for r in requests}) == 1
    assert all(r.url.host == '127.0.0.1' for r in requests)


@pytest.mark.parametrize('value', ['https://example.test', 'http://localhost:8103',
                                   'http://127.0.0.1.example.test', 'file:///tmp/test'])
def test_external_provider_configuration_refused(value):
    with pytest.raises(MissingCapability):
        local_url(value)


def test_private_configuration_permissions(tmp_path):
    path = tmp_path / 'settings.json'
    path.write_text('{}')
    path.chmod(0o644)
    with pytest.raises(MissingCapability):
        private_json(path)
    path.chmod(0o600)
    assert private_json(path) == {}


@pytest.mark.parametrize('key', [
    'BT_DATABASE_OWNER_URL', 'BT_MIGRATION_DATABASE_URL', 'BT_TEST_DATABASE_READ_URL'])
@pytest.mark.parametrize('value', [
    'postgresql://test-owner:test-password@127.0.0.1:54329/test',
    'http://127.0.0.1:54329/test',
    'postgresql://test-owner:test-password@example.test:54329/test',
    'postgresql://test-owner:test-password@127.0.0.1:5432/test'])
def test_replica_database_manifest_urls(tmp_path, monkeypatch, key, value):
    socket = MagicMock()
    socket.return_value.__enter__.return_value.getsockname.return_value = ('127.0.0.1', 8104)
    monkeypatch.setattr('native_provider.socket.socket', socket)
    database_url = 'postgresql://test-runtime:test-password@127.0.0.1:54329/test'
    configured = {'BT_DATABASE_URL': database_url, key: value,
                  'BT_SERVICE_URL': 'http://127.0.0.1:8103'}
    path = tmp_path / 'native-v1.json'
    path.write_text(json.dumps({'schema_version': 1, 'services': {
        'auction': {'env': configured}}}))
    path.chmod(0o600)
    (tmp_path / 'domain-contracts' / 'bt_contracts').mkdir(parents=True)
    if value.startswith('postgresql:') and '127.0.0.1:54329/' in value:
        replica = Replica(tmp_path)
        assert replica.env['BT_DATABASE_URL'] == database_url
        assert key not in replica.env
        assert replica.env['BT_SERVICE_URL'] == configured['BT_SERVICE_URL']
    else:
        with pytest.raises(MissingCapability, match='loopback_provider_configuration'):
            Replica(tmp_path)


def test_missing_setup_writes_every_named_failure(tmp_path):
    assert asyncio.run(execute(tmp_path)) == 1
    result = json.loads((tmp_path / 'scenarios/a10/summary.json').read_text())
    assert result['status'] == 'failed'
    assert set(result['scenarios']) == {'viewers', 'bidders', 'notices', *CASES}
    assert all(row['state'] == 'failed' and row['missing_capability']
               and row['operation_ids'] == [] for row in result['scenarios'].values())


def test_missing_notice_observations_cannot_be_reported_as_latency():
    provider = NativeProvider(None, {}, None, None)
    with pytest.raises(MissingCapability, match='complete_bid_notice_observations'):
        asyncio.run(provider.run_load('notices', Dataset()))


def test_history_rejects_gap_and_stalled_cursor():
    provider = NativeProvider(None, {}, None, None)
    provider.request = AsyncMock(return_value={'items': [{'sequence': 2}], 'has_more': False})
    with pytest.raises(AssertionError, match='gap free'):
        asyncio.run(provider.history('test-lot', 0))


def test_viewer_coverage_is_concurrent_and_measured():
    provider = NativeProvider(None, {}, None, None)
    provider.lot = AsyncMock(return_value={'id': 'test-lot'})
    provider.command = AsyncMock(return_value={})
    provider.submit = AsyncMock(return_value={'status': 'succeeded', 'accepted_sequence': 7})
    active = peak = 0
    async def snapshot(identifier, replica=None):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(.001)
        active -= 1
        return {'accepted_sequence': 7}
    provider.snapshot = snapshot
    async def request(*args, **kwargs):
        assert kwargs['actor'] in range(50)
        return await snapshot('test-lot')
    provider.request = request
    rows = asyncio.run(provider.run_load('viewers', Dataset()))
    assert len(rows) == 100 and peak == 100
    assert {(r.participant, r.replica) for r in rows} == {
        (p, r) for p in range(50) for r in range(2)}
    assert all(r.sequence == 7 and r.elapsed_ms > 0 and not r.error for r in rows)


def test_owned_replica_stop_reaps_only_its_child():
    from unittest.mock import Mock
    from native_provider import Replica
    replica = object.__new__(Replica)
    child = Mock()
    child.poll.side_effect = [None, -9]
    replica.process = child
    asyncio.run(replica.stop())
    child.kill.assert_called_once_with()
    child.wait.assert_called_once_with(timeout=0)
    assert replica.process is None
    asyncio.run(replica.stop())
    child.kill.assert_called_once()


def test_stale_http_denial_keeps_public_code():
    provider = NativeProvider(None, {}, None, None)
    provider.request = AsyncMock(return_value={'error': {'code': 'stale_revision'}})
    result = asyncio.run(provider.submit({'id': 'test-lot'}, 0, {}, 'test-key'))
    assert result == {'status': 'denied', 'code': 'stale_revision'}
    assert not provider.operations


def test_bidder_rebinds_only_after_stale_denial_and_restarts_mid_load():
    from unittest.mock import Mock
    replica = Mock(restart=AsyncMock())
    provider = NativeProvider(None, {}, replica, None)
    provider.lot = AsyncMock(return_value={'id': 'test-lot'})
    provider.snapshot = AsyncMock(return_value={'id': 'test-lot', 'revision': 2})
    provider.command = AsyncMock(return_value={'expected_revision': 2})
    calls = []
    async def submit(lot, actor, body, key, replica=None):
        calls.append((actor, key))
        assert replica is None
        if len(calls) == 1:
            return {'status': 'denied', 'code': 'stale_revision'}
        return {'status': 'succeeded', 'accepted_sequence': len(calls) - 1}
    provider.submit = submit
    async def lookup(*args, **kwargs):
        return {'status': 'succeeded', 'accepted_sequence': len(calls) - 1}
    provider.request = lookup
    provider.observe_notice = AsyncMock(return_value=None)
    rows = asyncio.run(provider.run_load('bidders', Dataset(bidders=2)))
    assert len(rows) == 2 and all(not row.error for row in rows)
    assert len({key for _, key in calls}) == 3
    assert provider.snapshot.await_count == 3
    replica.restart.assert_awaited_once()


def test_recovery_checks_load_receipts_history_and_winner():
    from unittest.mock import Mock
    replica = Mock(restart=AsyncMock())
    provider = NativeProvider(None, {}, replica, None)
    provider.lots['bidders'] = {'id': 'test-lot'}
    receipt = {'status': 'succeeded', 'accepted_sequence': 1}
    provider.acknowledged = [(0, 'test-key', receipt)]
    provider.owned_acknowledged = list(provider.acknowledged)
    provider.mid_load_restarted = True
    provider.history = AsyncMock(return_value=[{
        'sequence': 1, 'bidder': 'Bidder test', 'amount_minor': 400000}])
    winner = {'winner': 'Bidder test', 'closing_minor': 400000, 'status': 'closed'}
    async def request(service, method, path, **kwargs):
        return receipt if 'by-key' in path else winner
    provider.request = AsyncMock(side_effect=request)
    result = asyncio.run(provider.exercise('worker_restart_acknowledged_bids', Dataset(bidders=1)))
    assert result.invariants == ('all_acknowledged_retained', 'same_sequence')
    replica.restart.assert_awaited_once()
    assert provider.history.await_count == 4


def test_preparation_paces_login_batches_and_refreshes_sessions(monkeypatch):
    provider = NativeProvider(None, {
        'seller': {'email': 'seller@example.test'},
        'actors': [{'email': f'buyer{i}@example.test'} for i in range(200)]},
        None, type('Client', (), {'cookies': type('Cookies', (), {
            'get': lambda self, name: 'test-refresh-cookie', 'clear': lambda self: None})()})())
    logins = refreshes = 0
    async def request(service, method, path, **kwargs):
        nonlocal logins, refreshes
        if path.endswith('/login'):
            logins += 1
            provider.refresh_cookies[kwargs['session_actor']] = 'test-refresh-cookie'
            return {'access_token': 'test-token', 'account': {'id': logins}}
        if path.endswith('/refresh'):
            refreshes += 1
            assert kwargs['cookie'] == 'test-refresh-cookie'
            provider.tokens[kwargs['session_actor']] = 'test-current-token'
            provider.refresh_cookies[kwargs['session_actor']] = 'test-refresh-cookie'
            return {'access_token': 'test-current-token'}
        return {'email_verified': True}
    provider.request = request
    sleep = AsyncMock()
    monkeypatch.setattr('native_provider.asyncio.sleep', sleep)
    asyncio.run(provider.prepare())
    assert logins == refreshes == 201
    assert [call.args for call in sleep.await_args_list] == [(901,)] * 4
    assert set(provider.tokens.values()) == {'test-current-token'}


def test_quote_request_uses_current_schedule():
    provider = NativeProvider(None, {}, None, None)
    provider.request = AsyncMock(side_effect=[
        {'id': 'test-quote', 'revision': 1, 'payable_minor': 412000},
        {'reviewed_at': 'test-time'}])
    asyncio.run(provider.command({'id': 'test-lot', 'revision': 2,
                                 'next_minimum_minor': 400000}, 0))
    for call in provider.request.await_args_list:
        assert call.kwargs['body']['schedule_id'] == 'usd-v2'


def test_session_rotation_is_retained_and_serialized(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr('native_provider.time.monotonic', lambda: clock[0])
    cookies = []
    async def handle(request):
        if request.url.path.endswith('/refresh'):
            cookies.append(request.headers['Cookie'])
            await asyncio.sleep(0)
            return httpx.Response(200, json={'access_token': 'test-renewed-token',
                                            'expires_in': 300},
                                  headers={'Set-Cookie': f'bt_refresh=test-rotation-{len(cookies)}; Path=/'})
        assert request.headers['Authorization'] == 'Bearer test-renewed-token'
        return httpx.Response(200, json={})
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            provider = NativeProvider(None, {}, None, client)
            provider.tokens[0] = 'test-old-token'
            provider.refresh_cookies[0] = 'test-initial-cookie'
            provider.session_deadlines[0] = 99
            await asyncio.gather(*(provider.request('auction', 'GET', '/v1/test', actor=0)
                                   for _ in range(8)))
            clock[0] += 600
            await provider.request('auction', 'GET', '/v1/test', actor=0)
            assert provider.refresh_cookies[0] == 'test-rotation-2'
    asyncio.run(scenario())
    assert cookies == ['bt_refresh=test-initial-cookie', 'bt_refresh=test-rotation-1']


def test_notice_measurement_requires_bound_recipient_event_and_public_inbox():
    import time
    provider = NativeProvider(None, {}, None, None)
    provider.notice_binding = AsyncMock(return_value=('test-notice', 'test-inbox'))
    notice = {'id': 'test-notice', 'auction_id': 'test-lot',
              'sequence': 3, 'kind': 'bid_accepted'}
    provider.request = AsyncMock(side_effect=[
        {'items': [notice]}, {'notice': notice}, {'items': [{'id': 'test-inbox'}]}])
    row = asyncio.run(provider.observe_notice({'id': 'test-lot'}, 7,
        {'accepted_sequence': 3}, time.monotonic() - .1))
    assert row.participant == 7 and row.sequence == 3 and row.elapsed_ms >= 100
    provider.notice_binding.assert_awaited_once_with({'id': 'test-lot'}, 7, 3)
    assert all(call.kwargs == {'actor': 7} for call in provider.request.await_args_list)
    assert provider.request.await_args_list[-1].args[2] == '/v1/inbox?limit=50'


def test_notice_wrong_event_never_passes(monkeypatch):
    provider = NativeProvider(None, {}, None, None)
    provider.request = AsyncMock(return_value={'items': [{
        'id': 'test-unrelated', 'auction_id': 'test-lot',
        'sequence': 2, 'kind': 'bid_accepted'}]})
    provider.notice_binding = AsyncMock()
    clock = [0]
    def tick():
        clock[0] += 10
        return clock[0]
    monkeypatch.setattr('native_provider.time.monotonic', tick)
    monkeypatch.setattr('native_provider.asyncio.sleep', AsyncMock())
    with pytest.raises(MissingCapability, match='notice_recipient_event_visibility_timeout'):
        asyncio.run(provider.observe_notice({'id': 'test-lot'}, 7, {'accepted_sequence': 3}, 0))
    provider.notice_binding.assert_not_awaited()


def test_notice_database_binding_uses_source_event_and_current_subject(tmp_path, monkeypatch):
    from unittest.mock import Mock
    from uuid import NAMESPACE_URL, UUID, uuid5
    import asyncpg
    path = tmp_path / 'native-v1.json'
    path.write_text(json.dumps({'services': {name: {'env': {
        'BT_DATABASE_URL': 'postgresql://127.0.0.1:54329/test'}}
        for name in ('auction', 'communications')}}))
    path.chmod(0o600)
    event, subject, lot, inbox = [UUID(int=i) for i in range(1, 5)]
    notice = uuid5(NAMESPACE_URL, f'bid-notice:{event}:{subject}:bid_accepted')
    source = Mock(fetch=AsyncMock(return_value=[{'event_id': event}]), close=AsyncMock())
    receiver = Mock(fetchrow=AsyncMock(return_value={'id': notice}),
                    fetch=AsyncMock(return_value=[{'id': inbox}]), close=AsyncMock())
    monkeypatch.setattr(asyncpg, 'connect', AsyncMock(side_effect=[source, receiver]))
    provider = NativeProvider(tmp_path, {}, None, None)
    provider.subjects[7] = str(subject)
    assert asyncio.run(provider.notice_binding({'id': str(lot)}, 7, 3)) == (str(notice), str(inbox))
    assert source.fetch.await_args.args[1:] == (str(lot), '3', str(subject))
    assert receiver.fetchrow.await_args.args[1:] == (notice, event, subject, lot, 3)
    source.close.assert_awaited_once()
    receiver.close.assert_awaited_once()
