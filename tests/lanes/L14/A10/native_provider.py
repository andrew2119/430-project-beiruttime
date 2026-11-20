"""Bounded native auction requests and owned replica recovery."""
import asyncio
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import httpx

from contract import CaseResult, Sample

ROOT = Path(__file__).resolve().parents[4]


class MissingCapability(RuntimeError):
    pass


def private_json(path):
    if path.stat().st_mode & 0o077:
        raise MissingCapability('private_configuration_mode')
    return json.loads(path.read_text())


def local_url(value, *, database=False):
    parsed = urlsplit(value)
    if (parsed.hostname != '127.0.0.1' or
            parsed.scheme not in (('postgresql', 'postgres') if database else ('http',)) or
            (database and parsed.port != 54329)):
        raise MissingCapability('loopback_provider_configuration')


class Replica:
    """Only the child created here is ever stopped or restarted."""
    def __init__(self, run_dir):
        config = private_json(run_dir / 'native-v1.json')
        if config.get('schema_version') != 1:
            raise MissingCapability('native_configuration_v1')
        configured = config['services']['auction']['env']
        if not isinstance(configured, dict) or not all(
                isinstance(k, str) and isinstance(v, str) for k, v in configured.items()):
            raise MissingCapability('auction_runtime_environment')
        local_url(configured['BT_DATABASE_URL'], database=True)
        for key, value in configured.items():
            if key.endswith('_URL') and key != 'BT_DATABASE_URL':
                local_url(value, database='DATABASE' in key)
        contracts = run_dir / 'domain-contracts'
        if not (contracts / 'bt_contracts').is_dir():
            raise MissingCapability('packaged_contracts')
        source = ROOT / 'services/auction'
        paths = [source, source / 'runtime', contracts]
        paths += [ROOT / 'packages' / name / 'src'
                  for name in ('runtime', 'contracts-core', 'bulkheads', 'events')]
        self.env = {k: os.environ[k] for k in ('PATH', 'LANG') if k in os.environ}
        self.env.update({key: value for key, value in configured.items()
                         if not (key.endswith('_URL') and 'DATABASE' in key)
                         or key == 'BT_DATABASE_URL'})
        self.env.update(PYTHONPATH=os.pathsep.join(map(str, paths)),
                        PYTHONDONTWRITEBYTECODE='1', BT_SERVICE_NAME='auction',
                        BT_MODULES_PATH=str(source / 'modules'))
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.port = sock.getsockname()[1]
        self.process = None

    async def start(self):
        self.process = subprocess.Popen(
            [sys.executable, '-m', 'uvicorn', 'service_app.main:create_app', '--factory',
             '--host', '127.0.0.1', '--port', str(self.port), '--no-access-log'],
            cwd=ROOT, env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            async with httpx.AsyncClient(timeout=1, trust_env=False) as client:
                for _ in range(100):
                    if self.process.poll() is not None:
                        raise MissingCapability('replica_start')
                    try:
                        response = await client.get(f'http://127.0.0.1:{self.port}/health/ready')
                        if response.status_code == 200:
                            return
                    except httpx.TransportError:
                        pass
                    await asyncio.sleep(.1)
            raise MissingCapability('replica_readiness')
        except BaseException:
            await self.stop()
            raise

    async def stop(self):
        if self.process is not None:
            process, self.process = self.process, None
            if process.poll() is None:
                process.kill()
            for _ in range(100):
                if process.poll() is not None:
                    process.wait(timeout=0)
                    return
                await asyncio.sleep(.05)
            raise MissingCapability('owned_replica_cleanup')

    async def restart(self):
        await self.stop()
        await self.start()


class NativeProvider:
    def __init__(self, run_dir, inputs, replica, client):
        self.run_dir, self.inputs = run_dir, inputs
        self.replica, self.client = replica, client
        self.tokens = {}
        self.subjects = {}
        self.notice_tasks = []
        self.notice_samples = []
        self.notice_failure = None
        self.operations = []
        self.failures = {}
        self.lots = {}
        self.acknowledged = []
        self.refresh_cookies = {}
        self.session_deadlines = {}
        self.session_locks = {}
        self.replica_writes = asyncio.Lock()
        self.notice_reads = asyncio.Semaphore(8)
        self.owned_acknowledged = []
        self.mid_load_restarted = False
        self.gateway = 'http://127.0.0.1:3000/api/web/v1'

    async def request(self, service, method, path, *, actor=None, body=None,
                      key=None, replica=None, expected=(200, 201, 202), cookie=None,
                      session_actor=None):
        if actor is not None:
            await self.renew_session(actor)
        base = self.gateway + '/' + service
        if replica is not None:
            if service != 'auction':
                raise ValueError('Replica reads are auction only')
            base = f'http://127.0.0.1:{8103 if replica == 0 else self.replica.port}'
        headers = {'Origin': 'http://127.0.0.1:3000', 'Cookie': ''}
        if cookie is not None:
            headers['Cookie'] = 'bt_refresh=' + cookie
        if actor is not None:
            headers['Authorization'] = 'Bearer ' + self.tokens[actor]
        if method != 'GET':
            key = key or str(uuid4())
            headers['Idempotency-Key'] = key
        attempts = 1 if path == '/v1/accounts/refresh' else 3
        for attempt in range(attempts):
            try:
                response = await self.client.request(method, base + path, json=body,
                                                     headers=headers, timeout=5)
                if len(response.content) > 2_000_000:
                    raise MissingCapability('bounded_response')
                if response.status_code not in expected:
                    raise MissingCapability(f'{service}_http_{response.status_code}')
                result = response.json()
                if session_actor is not None:
                    successor = response.cookies.get('bt_refresh')
                    if not successor:
                        raise MissingCapability('refresh_session_cookie')
                    self.refresh_cookies[session_actor] = successor
                    self.tokens[session_actor] = result['access_token']
                    self.session_deadlines[session_actor] = time.monotonic() + min(
                        result.get('expires_in', 300), 300) - 30
                    self.client.cookies.clear()
                return result
            except httpx.TransportError:
                if attempt == attempts - 1:
                    raise MissingCapability('request_transport') from None
        raise AssertionError('Request attempts exhausted')

    async def renew_session(self, actor, force=False):
        lock = self.session_locks.setdefault(actor, asyncio.Lock())
        async with lock:
            if not force and time.monotonic() < self.session_deadlines.get(actor, float('inf')):
                return
            cookie = self.refresh_cookies.pop(actor, None)
            if not cookie:
                raise MissingCapability('refresh_session_cookie')
            # Rotation is single use. An ambiguous response must never be retried.
            await self.request('identity', 'POST', '/v1/accounts/refresh',
                               cookie=cookie, session_actor=actor)

    async def prepare(self):
        actors = self.inputs.get('actors', [])
        if len(actors) != 200 or len({a['email'] for a in actors}) != 200:
            raise MissingCapability('200_distinct_authorized_sample_buyers')
        subjects = set()
        for index, credentials in enumerate([self.inputs['seller'], *actors]):
            if index and index % 50 == 0:
                await asyncio.sleep(901)
            actor = 'seller' if index == 0 else index - 1
            result = await self.request('identity', 'POST', '/v1/accounts/login',
                                        body=credentials, session_actor=actor)
            self.tokens[actor] = result['access_token']
            subject = result['account']['id']
            if subject in subjects:
                raise MissingCapability('distinct_current_accounts')
            subjects.add(subject)
            self.subjects[actor] = subject
            if actor != 'seller':
                contacts = await self.request('identity', 'GET', '/v1/contacts', actor=actor)
                if not (contacts.get('email_verified') or contacts.get('phone_verified')):
                    raise MissingCapability('verified_buyer_contacts')

        # Earlier access tokens may expire while respecting the source login limit.
        for actor in self.tokens:
            await self.renew_session(actor, force=True)

    async def lot(self, name):
        if name in self.lots:
            return self.lots[name]
        listing = self.inputs.get('listings', {}).get(name)
        if not listing:
            raise MissingCapability('fresh_listing:' + name)
        UUID(listing)
        if listing in [row['listing_id'] for row in self.lots.values()]:
            raise MissingCapability('fresh_distinct_listing:' + name)
        # Use the authoritative server clock, never a client countdown.
        from datetime import datetime, timedelta
        current = await self.request('auction', 'GET', '/v1/auctions?limit=1')
        now = datetime.fromisoformat(current['server_time'])
        result = await self.request('auction', 'POST', '/v1/auctions', actor='seller', body={
            'listing_id': listing, 'currency': 'USD', 'opening_minor': 400000,
            'increment_bands': [{'from_minor': 0, 'step_minor': 10000}],
            'starts_at': (now + timedelta(seconds=1)).isoformat(),
            'ends_at': (now + timedelta(minutes=10)).isoformat()})
        if result.get('status') != 'succeeded':
            raise MissingCapability('auction_creation:' + name)
        identifier = result.get('auction_id') or result.get('resource_id') or result['auction']['id']
        for _ in range(30):
            lot = await self.snapshot(identifier)
            if lot['status'] == 'live':
                if lot['accepted_sequence'] != 0:
                    raise MissingCapability('unused_auction:' + name)
                self.lots[name] = lot
                return lot
            await asyncio.sleep(.1)
        raise MissingCapability('live_auction:' + name)

    async def snapshot(self, identifier, replica=None):
        return await self.request('auction', 'GET', '/v1/auctions/' + identifier, replica=replica)

    async def command(self, lot, actor, amount=None):
        amount = amount or lot['next_minimum_minor']
        body = {'subject_id': lot['id'], 'subject_revision': lot['revision'],
                'purpose': 'bid', 'source': 'sample', 'schedule_id': 'usd-v2',
                'currency': 'USD', 'price_minor': amount}
        quote = await self.request('pricing', 'POST', '/v1/quotes', actor=actor, body=body)
        reviewed = await self.request('pricing', 'POST', '/v1/quotes/' + quote['id'] + '/review',
                                      actor=actor, body={**body, 'quote_revision': quote['revision'],
                                                         'payable_minor': quote['payable_minor']})
        if not reviewed.get('reviewed_at'):
            raise MissingCapability('retained_fee_review')
        return {'amount_minor': amount, 'fee_quote_id': quote['id'],
                'expected_revision': lot['revision']}

    async def submit(self, lot, actor, body, key, replica=None):
        result = await self.request('auction', 'POST', f"/v1/auctions/{lot['id']}/bids",
                                    actor=actor, body=body, key=key, replica=replica, expected=(200, 201, 202, 409))
        if 'error' in result:
            return {'status': 'denied', 'code': result['error']['code']}
        if 'operation_id' in result:
            self.operations.append(str(UUID(result['operation_id'])))
        return result

    async def history(self, identifier, replica):
        rows, cursor = [], 0
        for _ in range(100):
            page = await self.request('auction', 'GET',
                f'/v1/auctions/{identifier}/history?after_sequence={cursor}&limit=100', replica=replica)
            items = page['items']
            if any(row['sequence'] != cursor + i + 1 for i, row in enumerate(items)):
                raise AssertionError('History is not gap free')
            rows.extend(items)
            if not page['has_more']:
                return rows
            if not items or page['next_sequence'] <= cursor:
                raise AssertionError('History cursor did not advance')
            cursor = page['next_sequence']
        raise MissingCapability('bounded_history_pages')

    async def run_load(self, kind, dataset):
        if kind == 'notices':
            if self.notice_failure:
                raise MissingCapability(self.notice_failure)
            if len(self.notice_samples) != dataset.bidders:
                raise MissingCapability('complete_bid_notice_observations')
            return self.notice_samples
        lot = await self.lot(kind)
        if kind == 'viewers':
            body = await self.command(lot, 0)
            started = time.monotonic()
            accepted = await self.submit(lot, 0, body, str(uuid4()))
            if accepted.get('status') != 'succeeded':
                raise MissingCapability('viewer_trigger_admission')
            sequence = accepted['accepted_sequence']
            async def view(person, replica):
                for _ in range(20):
                    current = await self.request('auction', 'GET',
                        '/v1/auctions/' + lot['id'], actor=person)
                    if current['accepted_sequence'] >= sequence:
                        direct = await self.snapshot(lot['id'], replica)
                        if direct['accepted_sequence'] < sequence:
                            await asyncio.sleep(.05)
                            continue
                    if current['accepted_sequence'] >= sequence:
                        return Sample(person, replica, sequence, (time.monotonic() - started) * 1000)
                    await asyncio.sleep(.05)
                return Sample(person, replica, sequence, (time.monotonic() - started) * 1000, True)
            return await asyncio.gather(*(view(p, r) for p in range(dataset.viewers) for r in range(2)))
        if kind != 'bidders':
            raise ValueError('Unknown load kind')
        slots = asyncio.Semaphore(8)
        async def bid(person):
            started = time.monotonic()
            async with slots:
                for _ in range(dataset.bidders + 1):
                    current = await self.snapshot(lot['id'])
                    body = await self.command(current, person)
                    key = str(uuid4())
                    submitted = time.monotonic()
                    result = await self.submit(current, person, body, key)
                    if result.get('status') == 'succeeded':
                        self.notice_tasks.append(asyncio.create_task(
                            self.observe_notice(current, person, result, submitted)))
                        async with self.replica_writes:
                            own = await self.request('auction', 'GET',
                                '/v1/auction-operations/by-key/' + key, actor=person, replica=1)
                            assert own == result
                            self.owned_acknowledged.append((person, key, result))
                            if (len(self.owned_acknowledged) >= max(1, dataset.bidders // 2)
                                    and not self.mid_load_restarted):
                                await self.replica.restart()
                                self.mid_load_restarted = True
                    if result.get('code') != 'stale_revision':
                        break
                    # A durable denial completes this command. Rebind a new command.
                    await asyncio.sleep(.01)
            succeeded = result.get('status') == 'succeeded'
            if succeeded:
                self.acknowledged.append((person, key, result))
            else:
                code = result.get('code', 'unexplained_denial')
                self.failures[code] = self.failures.get(code, 0) + 1
            return Sample(person, 0, result.get('accepted_sequence') or 1,
                          (time.monotonic() - started) * 1000, not succeeded)
        rows = await asyncio.gather(*(bid(p) for p in range(dataset.bidders)))
        observations = await asyncio.gather(*self.notice_tasks, return_exceptions=True)
        for observation in observations:
            if isinstance(observation, BaseException):
                self.notice_failure = (str(observation) if isinstance(observation, MissingCapability)
                                       else 'notice_durable_correlation')
            else:
                self.notice_samples.append(observation)
        return rows

    async def notice_binding(self, lot, actor, sequence):
        """Read committed source intent and its durable recipient projection."""
        import asyncpg
        config = private_json(self.run_dir / 'native-v1.json')
        connections = []
        try:
            for service in ('auction', 'communications'):
                url = config['services'][service]['env']['BT_DATABASE_URL']
                local_url(url, database=True)
                connections.append(await asyncpg.connect(url, timeout=5, command_timeout=5))
            events = await connections[0].fetch(
                """SELECT DISTINCT event_id FROM outbox
                WHERE envelope->>'type'='auction.bid-accepted.v1'
                AND envelope->>'subject'=$1
                AND envelope->'data'->>'sequence'=$2
                AND envelope->'data'->>'bidder_id'=$3""", lot['id'], str(sequence),
                self.subjects[actor])
            if len(events) != 1:
                raise MissingCapability('notice_source_event_binding')
            event_id = events[0]['event_id']
            identifier = uuid5(NAMESPACE_URL,
                f"bid-notice:{event_id}:{self.subjects[actor]}:bid_accepted")
            row = await connections[1].fetchrow(
                """SELECT id FROM bid_notices WHERE id=$1 AND event_id=$2
                AND recipient_id=$3 AND auction_id=$4 AND sequence=$5
                AND kind='bid_accepted'""", identifier, event_id,
                UUID(self.subjects[actor]), UUID(lot['id']), sequence)
            if not row:
                return None
            inbox = await connections[1].fetch(
                """SELECT id FROM l07_notices WHERE recipient_id=$1
                AND source='communications' AND occurrence_id=$2
                AND kind='bid_accepted' AND resource_id=$3""",
                UUID(self.subjects[actor]), str(identifier), UUID(lot['id']))
            if len(inbox) > 1:
                raise MissingCapability('notice_unique_recipient_event')
            return (str(identifier), str(inbox[0]['id'])) if inbox else None
        except (OSError, TimeoutError, asyncpg.PostgresError):
            raise MissingCapability('notice_database_binding_unavailable') from None
        finally:
            for connection in connections:
                await connection.close()

    async def observe_notice(self, lot, actor, receipt, started):
        sequence = receipt['accepted_sequence']
        deadline = started + 35
        while time.monotonic() < deadline:
            page = await self.request('communications', 'GET', '/v1/bid-notices?limit=100',
                                      actor=actor)
            matches = [row for row in page['items'] if row['auction_id'] == lot['id']
                       and row['sequence'] == sequence and row['kind'] == 'bid_accepted']
            if matches:
                assert len(matches) == 1
                async with self.notice_reads:
                    binding = await self.notice_binding(lot, actor, sequence)
                if binding and binding[0] == matches[0]['id']:
                    identifier, inbox_id = binding
                    opened = await self.request('communications', 'GET',
                        '/v1/bid-notices/' + identifier, actor=actor)
                    assert opened['notice']['id'] == identifier
                    inbox = await self.request('communications', 'GET', '/v1/inbox?limit=50',
                                               actor=actor)
                    if not any(row['id'] == inbox_id for row in inbox['items']):
                        await asyncio.sleep(.1)
                        continue
                    return Sample(actor, 0, sequence, (time.monotonic() - started) * 1000)
            await asyncio.sleep(.1)
        raise MissingCapability('notice_recipient_event_visibility_timeout')

    async def exercise(self, case, dataset):
        supported = {'duplicate_command', 'stale_revision', 'cross_account_lookup',
                     'replica_loss_poll_resync', 'worker_restart_acknowledged_bids', 'before_end'}
        if case not in supported:
            raise MissingCapability({
                'equal_end': 'exact_server_time_boundary_control',
                'after_end': 'fixed_end_scenario_stock',
                'denied_scope': 'scope_denial_scenario_actor',
                'revoked_identity': 'revocation_scenario_control',
                'timeout_pending': 'transaction_pending_fault_control',
                'lost_response_same_operation': 'post_commit_response_loss_control',
                'outbox_replay_duplicate_notice': 'post_inbox_commit_relay_crash_control',
                'one_winner_allocation_restart': 'post_allocation_commit_crash_control',
                'private_maximum_redaction': 'full_step_v2_public_history_contract',
            }.get(case, 'scenario:' + case))
        if case == 'worker_restart_acknowledged_bids':
            return await self.recover_load(dataset)
        lot = await self.lot(case)
        body = await self.command(lot, 0)
        key = str(uuid4())
        accepted = await self.submit(lot, 0, body, key)
        assert accepted['status'] == 'succeeded'
        before = await self.history(lot['id'], 0)
        snapshot = await self.snapshot(lot['id'], 0)
        if case == 'stale_revision':
            stale = await self.submit(lot, 0, body, str(uuid4()))
            assert stale['status'] == 'denied' and stale['code'] == 'stale_revision'
            assert await self.history(lot['id'], 0) == before
            return CaseResult('denied', ())
        if case == 'cross_account_lookup':
            await self.request('auction', 'GET', '/v1/auction-operations/by-key/' + key,
                               actor=1, expected=(404,))
            return CaseResult('denied', ())
        if case == 'duplicate_command':
            duplicate = await self.submit(lot, 0, body, key)
            assert duplicate == accepted
            assert await self.history(lot['id'], 0) == before
            return CaseResult('succeeded', ('same_operation', 'one_public_change'))
        if case == 'before_end':
            assert accepted['server_time'] < accepted['ends_at']
            assert snapshot['ends_at'] == lot['ends_at']
            return CaseResult('succeeded', ('accepted_before_end', 'unchanged_scheduled_end'))
        # Acknowledge through the owned child before killing it.
        own = await self.request('auction', 'GET', '/v1/auction-operations/by-key/' + key,
                                 actor=0, replica=1)
        assert own == accepted
        await self.replica.stop()
        assert await self.history(lot['id'], 0) == before
        await self.replica.start()
        assert await self.history(lot['id'], 1) == before
        after = await self.snapshot(lot['id'], 1)
        assert {k: v for k, v in after.items() if k != 'server_time'} == {
            k: v for k, v in snapshot.items() if k != 'server_time'}
        assert after['accepted_sequence'] == accepted['accepted_sequence']
        return CaseResult('succeeded', ('bounded_resync', 'ordered_gap_free', 'same_snapshot'))


    async def recover_load(self, dataset):
        lot = self.lots.get('bidders')
        if not lot or len(self.acknowledged) != dataset.bidders:
            raise MissingCapability('complete_acknowledged_bidder_load')
        if not self.mid_load_restarted or not self.owned_acknowledged:
            raise MissingCapability('owned_replica_acknowledged_load_restart')
        identifier = lot['id']
        before = await self.history(identifier, 0)
        sequences = sorted(result['accepted_sequence'] for _, _, result in self.acknowledged)
        assert sequences == list(range(1, dataset.bidders + 1))
        assert [row['sequence'] for row in before] == sequences
        assert await self.history(identifier, 1) == before
        for actor, key, result in self.acknowledged:
            for replica in range(2):
                recovered = await self.request('auction', 'GET',
                    '/v1/auction-operations/by-key/' + key, actor=actor, replica=replica)
                assert recovered == result
        # Wait for the real fixed deadline and the running close worker.
        for _ in range(1500):
            result = await self.request('auction', 'GET',
                f'/v1/auctions/{identifier}/fixed-end-result', replica=0)
            if result.get('winner') and result.get('status') == 'closed':
                break
            await asyncio.sleep(1)
        else:
            raise MissingCapability('durable_load_winner_before_deadline')
        assert result['winner'] == before[-1]['bidder']
        assert result['closing_minor'] == before[-1]['amount_minor']
        await self.replica.restart()
        other = await self.request('auction', 'GET',
            f'/v1/auctions/{identifier}/fixed-end-result', replica=1)
        assert other == result
        assert await self.history(identifier, 0) == before
        assert await self.history(identifier, 1) == before
        return CaseResult('succeeded', ('all_acknowledged_retained', 'same_sequence'))
