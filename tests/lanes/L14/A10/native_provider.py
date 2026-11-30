"""Bounded native auction requests and owned replica recovery."""
import asyncio
from collections import Counter
from contextvars import ContextVar
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import re
import socket
import signal
import subprocess
import sys
from tempfile import NamedTemporaryFile
import time
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import httpx
import jwt

from contract import CaseResult, Sample
from diagnostics import FailedExchange, MissingCapability, call_evidence, http_failure
from fault_transport import ResponseBarrier
from worker_fence import exclusive_workers

ROOT = Path(__file__).resolve().parents[4]


def positive_generation(value):
    return type(value) is int and value >= 1


def valid_receipt_generations(receipt):
    return all(positive_generation(receipt.get(field)) for field in ('sequence', 'revision'))


def bid_notice_matches(row, binding):
    if not positive_generation(row['sequence']):
        raise TypeError('Bid notice sequence must be a positive integer')
    return (row['auction_id'], row['sequence'], row['kind']) == (
        binding['auction_id'], binding['sequence'], binding['kind'])


def private_json(path):
    if path.stat().st_mode & 0o077:
        raise MissingCapability('private_configuration_mode')
    return json.loads(path.read_text())


def local_url(value, *, database=False):
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except (TypeError, ValueError):
        raise MissingCapability('loopback_provider_configuration') from None
    if (parsed.hostname != '127.0.0.1' or parsed.query or parsed.fragment or
            parsed.scheme not in (('postgresql', 'postgres') if database else ('http',)) or
            (database and port != 54329) or
            (not database and (parsed.username is not None or parsed.password is not None))):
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
        configured = {key: value for key, value in configured.items()
                      if key == 'BT_DATABASE_URL' or not (key.endswith('_URL') and
                          (key.startswith('TEST_') or 'DATABASE' in key or 'OWNER' in key))}
        local_url(configured['BT_DATABASE_URL'], database=True)
        for key, value in configured.items():
            if key.endswith('_URL') and key != 'BT_DATABASE_URL':
                local_url(value)
        contracts = run_dir / 'domain-contracts'
        if not (contracts / 'bt_contracts').is_dir():
            raise MissingCapability('packaged_contracts')
        source = ROOT / 'services/auction'
        paths = [source, source / 'runtime', contracts]
        paths += [ROOT / 'packages' / name / 'src'
                  for name in ('runtime', 'contracts-core', 'bulkheads', 'events')]
        self.env = {k: os.environ[k] for k in ('PATH', 'LANG') if k in os.environ}
        self.env.update(configured)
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
            process = self.process
            if process.poll() is None:
                process.kill()
            for _ in range(100):
                if process.poll() is not None:
                    process.wait(timeout=0)
                    self.process = None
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
        self.notice_samples = {}
        self.operations = []
        self.failures = Counter()
        self.denials = Counter()
        self.viewer_failures = Counter()
        self.notice_failures = Counter()
        self.load_errors = {name: {} for name in ('bidders', 'viewers', 'notices')}
        self.exchange = ContextVar('a10_exchange', default=None)
        self.accepted_operations = {}
        self.bound_notices = {}
        self.lots = {}
        self.acknowledged = []
        self.session_emails = {}
        self.session_deadlines = {}
        self.session_locks = {}
        self.replica_writes = asyncio.Condition()
        self.owned_inflight = 0
        self.restarting = False
        self.notice_reads = asyncio.Semaphore(8)
        self.owned_acknowledged = []
        self.acknowledged_processes = {}
        self.writer_generation = 0
        self.mid_load_restarted = False
        self.gateway = 'http://127.0.0.1:3000/api/web/v1'

    async def request(self, service, method, path, *, actor=None, body=None,
                      key=None, replica=None, expected=(200, 201, 202), cookie=None,
                      session_actor=None, bearer=None, lose_response_once=False, owner_read=False,
                      pending_bid=False, session_subject=None):
        self.exchange.set(None)
        if actor is not None:
            await self.renew_session(actor)
        base = self.gateway + '/' + service
        if replica is not None:
            if service != 'auction':
                raise ValueError('Replica requests are auction only')
            base = f'http://127.0.0.1:{8103 if replica == 0 else self.replica.port}'
        if owner_read:
            if method != 'GET' or service not in ('auction', 'communications', 'identity'):
                raise ValueError('Owner reads require a supported read service')
            base = 'http://127.0.0.1:' + str({'auction': 8103, 'communications': 8108,
                                                'identity': 8101}[service])
        headers = {'Origin': 'http://127.0.0.1:3000', 'Cookie': ''}
        if cookie is not None:
            headers['Cookie'] = 'bt_refresh=' + cookie
        if actor is not None:
            bearer = self.tokens[actor]
        if bearer is not None:
            headers['Authorization'] = 'Bearer ' + bearer
        if method != 'GET':
            key = key or str(uuid4())
            headers['Idempotency-Key'] = key
        attempts = 1 if path in ('/v1/accounts/refresh', '/v1/accounts/logout', '/v1/accounts/login') else 3
        dropped = None
        for attempt in range(attempts):
            try:
                response = await self.client.request(method, base + path, json=body,
                                                     headers=headers, timeout=5)
                call = call_evidence(service, method, path, response)
                self.exchange.set(call)
                if session_actor is not None:
                    self.client.cookies.clear()
                if response.status_code not in expected:
                    raise http_failure(service, response, call)
                if len(response.content) > 2_000_000:
                    raise FailedExchange('bounded_response', call, assertion=True)
                try:
                    result = response.json()
                except (ValueError, UnicodeError):
                    raise FailedExchange('invalid_response_json', call, assertion=True) from None
                if (pending_bid and response.status_code == 503 and
                        (not isinstance(result, dict) or not isinstance(result.get('error'), dict)
                         or result['error'].get('code') != 'sale_mode_pending')):
                    raise http_failure(service, response, call)
                if not isinstance(result, dict):
                    raise FailedExchange('invalid_response_object', call, assertion=True)
                if session_actor is not None:
                    successor = response.cookies.get('bt_refresh')
                    if not successor or successor == cookie:
                        raise FailedExchange('refresh_session_cookie', call, assertion=True)
                    if session_subject is not None and (not isinstance(result.get('account'), dict)
                            or result['account'].get('id') != session_subject
                            or result['account'].get('email') != self.session_emails[session_actor]):
                        raise FailedExchange('prepared_session_identity_mismatch', call, assertion=True)
                    self.checkpoint_session(session_actor, successor)
                if lose_response_once and dropped is None:
                    if result.get('status') != 'succeeded' or not result.get('operation_id'):
                        raise FailedExchange('no_committed_response_to_discard', call)
                    dropped = result
                    raise httpx.ReadError('Response discarded after commit')
                if dropped is not None and result != dropped:
                    raise FailedExchange('response_loss_operation_changed', call, assertion=True)
                return result
            except httpx.TransportError:
                if attempt == attempts - 1:
                    raise FailedExchange('request_transport', call_evidence(service, method, path)) from None
        raise AssertionError('Request attempts exhausted')

    def session(self, actor):
        return self.inputs['sessions'][self.session_emails[actor]]

    def checkpoint_session(self, actor, cookie):
        entry = self.session(actor)
        path = self.run_dir / 'a10-input.json'
        previous = entry['refresh_cookie']
        entry['refresh_cookie'] = cookie
        try:
            with NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as stream:
                temporary = Path(stream.name)
                try:
                    json.dump(self.inputs, stream)
                    stream.flush()
                    os.fsync(stream.fileno())
                    temporary.replace(path)
                finally:
                    temporary.unlink(missing_ok=True)
            directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        except OSError:
            entry['refresh_cookie'] = previous
            raise MissingCapability('private_session_checkpoint') from None

    async def authenticate_session(self, actor, entry):
        cookie = entry['refresh_cookie']
        if not cookie:
            raise MissingCapability('refresh_session_cookie')
        # A lost response may have consumed this cookie. Invalidate it on disk
        # before sending the request so a resumed run cannot replay it.
        self.checkpoint_session(actor, None)
        return await self.request('identity', 'POST', '/v1/accounts/refresh',
                                  cookie=cookie, session_actor=actor)

    async def renew_session(self, actor):
        lock = self.session_locks.setdefault(actor, asyncio.Lock())
        async with lock:
            if time.monotonic() < self.session_deadlines.get(actor, 0):
                return
            entry = self.session(actor)
            result = await self.authenticate_session(actor, entry)
            bearer = result['access_token']
            deadline = time.monotonic() + min(result.get('expires_in', 300), 300) - 30
            account = await self.request('identity', 'GET', '/v1/accounts/me',
                                         bearer=bearer, owner_read=True)
            subject = str(UUID(entry['subject_id']))
            if account.get('id') != subject or account.get('email') != self.session_emails[actor]:
                raise FailedExchange('prepared_session_identity_mismatch', self.exchange.get(), assertion=True)
            if actor != 'seller':
                contacts = await self.request('identity', 'GET', '/v1/contacts',
                                              bearer=bearer, owner_read=True)
                if not (contacts.get('email_verified') or contacts.get('phone_verified')):
                    raise FailedExchange('verified_buyer_contacts', self.exchange.get())
            self.subjects[actor] = subject
            self.tokens[actor] = bearer
            self.session_deadlines[actor] = deadline

    async def prepare(self):
        actors = self.inputs.get('actors', [])
        if len(actors) != 200:
            raise MissingCapability('200_distinct_authorized_sample_buyers')
        try:
            emails = [credentials['email'].strip().lower()
                      for credentials in [self.inputs['seller'], *actors]]
            sessions = self.inputs['sessions']
            subjects = {UUID(sessions[email]['subject_id']) for email in emails}
            cookies = [sessions[email]['refresh_cookie'] for email in emails]
        except (KeyError, ValueError, TypeError, AttributeError):
            raise MissingCapability('prepared_session_input') from None
        if len(set(emails)) != 201 or len(subjects) != 201:
            raise MissingCapability('distinct_current_accounts')
        if any(not isinstance(cookie, str) or not cookie for cookie in cookies):
            raise MissingCapability('refresh_session_cookie')
        if len(set(cookies)) != 201:
            raise MissingCapability('distinct_refresh_sessions')

        self.session_emails = dict(zip(['seller', *range(200)], emails))
        for actor in self.session_emails:
            await self.renew_session(actor)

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
        current = await self.request('auction', 'GET', '/v1/auctions?limit=1')
        now = datetime.fromisoformat(current['server_time'])
        result = await self.request('auction', 'POST', '/v1/auctions', actor='seller', body={
            'listing_id': listing, 'currency': 'USD', 'opening_minor': 400000,
            'increment_bands': [{'from_minor': 0, 'step_minor': 10000}],
            'starts_at': (now + timedelta(seconds=1)).isoformat(),
            'ends_at': (now + (timedelta(seconds=15) if name in ('equal_end', 'after_end', 'one_winner_allocation_restart')
                               else timedelta(minutes=10))).isoformat()})
        if result.get('status') != 'succeeded' or result.get('code') != 'auction_opened':
            raise MissingCapability('fresh_auction_creation:' + name)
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
            raise FailedExchange('retained_fee_review', self.exchange.get())
        return {'amount_minor': amount, 'fee_quote_id': quote['id'],
                'expected_revision': lot['revision']}

    async def submit(self, lot, actor, body, key, replica=None, *, lose_response_once=False):
        result = await self.request('auction', 'POST', f"/v1/auctions/{lot['id']}/bids",
                                    actor=actor, body=body, key=key, replica=replica,
                                    expected=(200, 201, 202, 409, 503), lose_response_once=lose_response_once,
                                    pending_bid=True)
        if 'error' in result:
            code = result['error']['code']
            return {'status': 'pending' if code == 'sale_mode_pending' else 'denied', 'code': code}
        if 'operation_id' in result:
            self.operations.append(str(UUID(result['operation_id'])))
        if result.get('status') == 'succeeded':
            self.retain_operation(actor, lot['id'], key, 'bid', result)
        return result

    def retain_operation(self, actor, auction_id, key, kind, outcome):
        binding = (actor, auction_id, key, kind, outcome)
        self.accepted_operations.setdefault((kind, key), binding)
        assert self.accepted_operations[(kind, key)] == binding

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
            if not items or page['next_sequence'] != items[-1]['sequence']:
                raise AssertionError('History cursor did not advance to the last row')
            cursor = page['next_sequence']
        raise MissingCapability('bounded_history_pages')

    @staticmethod
    def failure_code(error):
        if isinstance(error, MissingCapability):
            return str(error)
        return 'participant_timeout' if isinstance(error, TimeoutError) else 'participant_request_failed'

    async def viewer_load(self, lot, dataset):
        started = time.monotonic()
        sequence = 0
        try:
            body = await self.command(lot, 0)
            started = time.monotonic()
            accepted = await self.submit(lot, 0, body, str(uuid4()))
            if accepted.get('status') != 'succeeded':
                raise self.unconfirmed_bid('viewer_trigger_admission', accepted)
            sequence = accepted['accepted_sequence']
        except Exception as error:
            self.viewer_failures[self.failure_code(error)] += dataset.viewers * dataset.replicas
            self.load_errors['viewers'][(0, 0)] = error

        async def view(person, replica):
            if sequence:
                try:
                    async with asyncio.timeout(8):
                        while True:
                            current = await self.request('auction', 'GET', '/v1/auctions/' + lot['id'],
                                                         actor=person)
                            direct = await self.snapshot(lot['id'], replica)
                            if min(current['accepted_sequence'], direct['accepted_sequence']) >= sequence:
                                return Sample(person, replica, sequence, (time.monotonic() - started) * 1000)
                            await asyncio.sleep(.05)
                except Exception as error:
                    self.viewer_failures[self.failure_code(error)] += 1
                    self.load_errors['viewers'][(person, replica)] = error
            return Sample(person, replica, sequence, (time.monotonic() - started) * 1000, True)

        return await asyncio.gather(*(view(p, r) for p in range(dataset.viewers) for r in range(dataset.replicas)))

    @staticmethod
    def bid_reason(result, fallback):
        code = result.get('code')
        return code if isinstance(code, str) and re.fullmatch(r'[a-z0-9_]{1,100}', code) else fallback

    def unconfirmed_bid(self, reason, result):
        return FailedExchange(reason, self.exchange.get(), assertion=result.get('status') != 'pending')

    async def write_bid(self, lot, actor, body, key):
        writer = actor % 2
        if writer:
            async with self.replica_writes:
                await self.replica_writes.wait_for(lambda: not self.restarting)
                self.owned_inflight += 1
        try:
            submitted = time.monotonic()
            for delay in (0, .1, .25, .5, 1, 1, 1):
                if delay:
                    await asyncio.sleep(delay)
                result = await self.submit(lot, actor, body, key, replica=1 if writer else None)
                if result.get('status') != 'pending':
                    break
            if result.get('status') == 'succeeded':
                acknowledgment = (actor, key, result)
                self.acknowledged.append(acknowledgment)
                self.acknowledged_processes[key] = (writer, self.writer_generation if writer else 0)
                if writer:
                    self.owned_acknowledged.append(acknowledgment)
                self.notice_tasks.append(asyncio.create_task(self.observe_notice(lot, actor, result, submitted)))
            return result
        finally:
            if writer:
                async with self.replica_writes:
                    self.owned_inflight -= 1
                    self.replica_writes.notify_all()

    async def maybe_restart_writer(self, minimum_acks):
        async with self.replica_writes:
            if len(self.owned_acknowledged) < minimum_acks or self.restarting or self.mid_load_restarted:
                return
            self.restarting = True
            try:
                await self.replica_writes.wait_for(lambda: self.owned_inflight == 0)
                await self.replica.restart()
                self.writer_generation += 1
                self.mid_load_restarted = True
            finally:
                self.restarting = False
                self.replica_writes.notify_all()

    async def run_load(self, kind, dataset):
        if kind == 'notices':
            if len(self.notice_samples) != dataset.bidders:
                raise MissingCapability('complete_bid_notice_observations')
            return list(self.notice_samples.values())
        lot = await self.lot(kind)
        if kind == 'viewers':
            return await self.viewer_load(lot, dataset)
        if kind != 'bidders':
            raise ValueError('Unknown load kind')
        slots = asyncio.Semaphore(8)

        async def place_bid(person):
            async with slots:
                for _ in range(dataset.bidders + 1):
                    current = await self.snapshot(lot['id'])
                    body = await self.command(current, person)
                    result = await self.write_bid(current, person, body, str(uuid4()))
                    failure = None if result.get('status') == 'succeeded' else self.unconfirmed_bid(
                        self.bid_reason(result, 'bid_not_confirmed'), result)
                    if result.get('status') == 'denied':
                        self.denials[self.bid_reason(result, 'unexplained_denial')] += 1
                    if person % 2:
                        await self.maybe_restart_writer(max(1, dataset.bidders // 4))
                    if result.get('code') != 'stale_revision':
                        break
                    # Only a definitive stale denial allows a new body and operation.
                    await asyncio.sleep(.01)
                return result, failure

        async def bid(person):
            started = time.monotonic()
            try:
                result, failure = await asyncio.wait_for(place_bid(person), 240)
                succeeded = result.get('status') == 'succeeded'
                if failure is not None:
                    self.failures[str(failure)] += 1
                    self.load_errors['bidders'][(person, 0)] = failure
                return Sample(person, 0, result.get('accepted_sequence') or 0,
                              (time.monotonic() - started) * 1000, not succeeded)
            except Exception as error:
                self.failures[self.failure_code(error)] += 1
                self.load_errors['bidders'][(person, 0)] = error
                return Sample(person, 0, 0, (time.monotonic() - started) * 1000, True)

        try:
            rows = await asyncio.gather(*(bid(p) for p in range(dataset.bidders)))
            for observation in await asyncio.gather(*self.notice_tasks):
                assert observation.participant not in self.notice_samples
                self.notice_samples[observation.participant] = observation
        finally:
            for task in self.notice_tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*self.notice_tasks, return_exceptions=True)
            self.notice_tasks.clear()
        for row in rows:
            # A failed or unknown bid cannot certify notice timing for that participant.
            if row.participant not in self.notice_samples:
                self.notice_failures['bid_not_acknowledged'] += 1
                # Report a measured notice exchange before a missing notice caused by admission.
                self.load_errors['notices'][(1, row.participant)] = self.load_errors['bidders'].get(
                    (row.participant, 0), MissingCapability('bid_not_acknowledged'))
                self.notice_samples[row.participant] = Sample(row.participant, 0, 0, row.elapsed_ms, True)
        return rows

    async def notice_source(self, lot, actor, bid, kind):
        sequence = bid['accepted_sequence']
        source = await self.request('auction', 'GET',
            f"/v1/auctions/{lot['id']}/bid-receipts/{sequence}?kind={kind}",
            actor=actor, expected=(200,), owner_read=True)
        if (not valid_receipt_generations(source) or not isinstance(source.get('event_id'), str) or
                tuple(source.get(key) for key in ('auction_id', 'sequence', 'revision', 'kind')) != (
                    lot['id'], sequence, bid['revision'], kind)):
            raise FailedExchange('auction_source_receipt_mismatch', self.exchange.get(), assertion=True)
        return source

    async def notice_binding(self, source, actor):
        """Bind source admission to the recipient's committed Inbox through owner reads."""
        try:
            receipt = await self.request('communications', 'GET',
                f"/v1/bid-notice-receipts/{source['event_id']}?kind={source['kind']}",
                actor=actor, expected=(200,), owner_read=True)
        except FailedExchange as error:
            if error.call and error.call['service'] == 'communications' and error.call['status'] == 404:
                return None
            raise
        if ('error' in receipt or not valid_receipt_generations(receipt) or not all(receipt.get(key) == source[key]
                for key in ('event_id', 'auction_id', 'sequence', 'revision', 'kind'))
                or not isinstance(receipt.get('notice_id'), str) or not receipt['notice_id']
                or not {'inbox_id', 'available_at'} <= receipt.keys()
                or not (all(receipt[key] is None for key in ('inbox_id', 'available_at')) or
                        all(isinstance(receipt[key], str) and receipt[key] for key in ('inbox_id', 'available_at')))):
            raise FailedExchange('communications_receipt_mismatch', self.exchange.get(), assertion=True)
        if receipt['inbox_id'] is None:
            return None
        return receipt

    async def observe_notice(self, lot, actor, receipt, started, *, kind='bid_accepted'):
        try:
            await self.read_notice(lot, actor, receipt, started, kind=kind)
        except Exception as error:
            self.notice_failures[self.failure_code(error)] += 1
            self.load_errors['notices'][(0, actor)] = error
            return Sample(actor, 0, receipt['accepted_sequence'], (time.monotonic() - started) * 1000, True)
        return Sample(actor, 0, receipt['accepted_sequence'], (time.monotonic() - started) * 1000)

    async def read_notice(self, lot, actor, bid, started, *, kind='bid_accepted'):
        # Bound the entire observation, including queueing for the audit reads.
        last_pending = None
        try:
            async with asyncio.timeout(max(0, started + 35 - time.monotonic())):
                async with self.notice_reads:
                    source = await self.notice_source(lot, actor, bid, kind)
                while True:
                    async with self.notice_reads:
                        binding = await self.notice_binding(source, actor)
                        if binding:
                            last_pending = None
                            await self.assert_unique_notice(binding, actor)
                            self.bound_notices[(actor, source['event_id'], kind)] = binding
                            return binding
                        last_pending = self.exchange.get()
                    await asyncio.sleep(.25)
        except TimeoutError:
            if last_pending is not None:
                raise FailedExchange('participant_timeout', last_pending) from None
            raise

    async def assert_unique_notice(self, binding, actor, *, fresh_replay=False, scan_pages=False):
        await self.assert_unique_list_row(
            actor, '/v1/bid-notices?limit=100', 'before', 'bid_notice', binding['notice_id'], scan_pages,
            lambda row: bid_notice_matches(row, binding))
        await self.assert_unique_list_row(
            actor, '/v1/inbox?limit=50', 'cursor', 'inbox', binding['inbox_id'], fresh_replay or scan_pages,
            lambda row: (row['resource_id'] == binding['auction_id'] and row['kind'] == binding['kind']
                         and row['required'] is True and (fresh_replay or row['id'] == binding['inbox_id'])))

    async def assert_unique_list_row(self, actor, initial, cursor_parameter, label, bound_id, scan, matches):
        path, found, seen = initial, False, set()
        for _ in range(20):
            page = await self.request('communications', 'GET', path, actor=actor, expected=(200,))
            exchange = self.exchange.get()
            try:
                items = page['items']
                if not isinstance(items, list):
                    raise TypeError()
                matching = [row['id'] for row in items if matches(row)]
            except (KeyError, TypeError):
                raise FailedExchange(f'{label}_page_shape', exchange, assertion=True) from None
            if matching:
                # A different ID or a second match fails on the page that exhibits it.
                if found or matching != [bound_id]:
                    raise FailedExchange(f'{label}_binding_mismatch', exchange, assertion=True)
                found = True
            cursor = page.get('next_cursor')
            if not scan or cursor is None:
                if not found:
                    raise FailedExchange(f'{label}_binding_missing', exchange, assertion=True)
                return
            try:
                cursor = str(UUID(cursor))
            except (ValueError, TypeError, AttributeError):
                raise FailedExchange(f'{label}_cursor_shape', exchange, assertion=True) from None
            if cursor in seen:
                raise FailedExchange(f'{label}_pagination_stalled', exchange)
            seen.add(cursor)
            path = f'{initial}&{cursor_parameter}={cursor}'
        raise FailedExchange(f'bounded_{label}_pages', exchange)

    async def exercise(self, case, dataset):
        supported = {'duplicate_command', 'stale_revision', 'cross_account_lookup',
                     'replica_loss_poll_resync', 'worker_restart_acknowledged_bids', 'before_end',
                     'lost_response_same_operation', 'revoked_identity',
                     'equal_end', 'after_end', 'private_maximum_redaction', 'denied_scope',
                     'timeout_pending', 'outbox_replay_duplicate_notice',
                     'one_winner_allocation_restart'}
        if case not in supported:
            raise MissingCapability('scenario:' + case)
        if case == 'worker_restart_acknowledged_bids':
            return await self.recover_load(dataset)
        if case in ('outbox_replay_duplicate_notice', 'one_winner_allocation_restart'):
            async with exclusive_workers(self.run_dir):
                return await self.interrupted_journey(case, await self.lot(case))
        lot = await self.lot(case)
        if case == 'timeout_pending':
            return await self.interrupted_journey(case, lot)
        if case == 'denied_scope':
            organization = str(UUID(self.inputs['scope_organization_id']))
            actor = self.inputs['scope_actor_index']
            await self.renew_session(actor)
            principal = await self.request('identity', 'GET',
                '/internal/v1/principal?organization_id=' + organization,
                actor=actor, owner_read=True)
            assert 'buyer' in principal['roles']
            assert principal['actor']['organization_id'] == organization
            assert principal['actor']['subject_id'] == self.subjects[actor] != self.subjects['seller']
            body = await self.command(lot, actor)
            key = str(uuid4())
            path = f"/v1/auctions/{lot['id']}/bids"
            denied = await self.request('auction', 'POST', path + '?organization_id=' + organization,
                                        actor=actor, body=body, key=key, replica=1, expected=(403,))
            assert denied['error']['code'] == 'forbidden'
            lookup = await self.request('auction', 'GET', '/v1/auction-operations/by-key/' + key,
                                        actor=actor, replica=0, expected=(404,))
            assert lookup['error']['code'] == 'not_found'
            assert await self.history(lot['id'], 0) == await self.history(lot['id'], 1) == []
            accepted = await self.submit(lot, actor, body, key, replica=0)
            assert accepted['status'] == 'succeeded' and accepted['accepted_sequence'] == 1
            return CaseResult('denied', ())
        if case == 'private_maximum_redaction':
            return await self.maximum_journey(lot)
        if case == 'revoked_identity':
            actor = dataset.bidders - 1
            body = await self.command(lot, actor)
            before = await self.history(lot['id'], 0)
            await self.renew_session(actor)
            bearer = self.tokens[actor]
            cookie = self.session(actor)['refresh_cookie']
            self.checkpoint_session(actor, None)
            signed_out = await self.request('identity', 'POST', '/v1/accounts/logout',
                                            bearer=bearer, cookie=cookie)
            assert signed_out['signed_out'] is True
            self.tokens.pop(actor)
            self.session_deadlines.pop(actor)
            denied = await self.request('auction', 'POST', f"/v1/auctions/{lot['id']}/bids",
                                        bearer=bearer, body=body, replica=1, expected=(401, 403))
            assert denied['error']['code'] in ('unauthorized', 'forbidden')
            assert await self.history(lot['id'], 0) == before
            return CaseResult('denied', ())
        if case == 'equal_end':
            boundary = await self.request('auction', 'GET',
                f"/v1/auctions/{lot['id']}/deadline-boundary", actor='seller', owner_read=True)
            assert boundary['auction_id'] == lot['id']
            assert boundary['evaluated_at'] == boundary['ends_at'] == lot['ends_at']
            # A mode guard would not demonstrate the equality branch of the clock rule.
            assert boundary['code'] == 'auction_ended'
            assert boundary['accepted_sequence'] == 0 and boundary['revision'] == lot['revision']
        body = await self.command(lot, 0)
        key = str(uuid4())
        if case in ('equal_end', 'after_end'):
            while True:
                current = await self.snapshot(lot['id'])
                if datetime.fromisoformat(current['server_time']) > datetime.fromisoformat(lot['ends_at']):
                    break
                await asyncio.sleep(.5)
            before = await self.history(lot['id'], 0)
            denied = await self.submit(lot, 0, body, key)
            assert denied['status'] == 'denied' and denied['code'] in (
                'auction_ended', 'auction_window_or_fee_expired', 'auction_committed')
            assert await self.history(lot['id'], 0) == before == []
            for replica in range(2):
                unchanged = await self.snapshot(lot['id'], replica)
                assert unchanged['ends_at'] == lot['ends_at']
                assert datetime.fromisoformat(unchanged['server_time']) >= datetime.fromisoformat(lot['ends_at'])
                assert unchanged['accepted_sequence'] == 0
                assert unchanged['current_minor'] == lot['current_minor']
                assert await self.history(lot['id'], replica) == []
                if denied['code'] == 'auction_committed':
                    closed = await self.request('auction', 'GET',
                        f"/v2/auctions/{lot['id']}", replica=replica)
                    assert closed['mode'] == 'closed_no_sale'
                    assert closed['ends_at'] == lot['ends_at']
                    assert closed['accepted_sequence'] == 0
                    assert closed['current_minor'] == lot['current_minor']
            return CaseResult('denied', ())
        accepted = await self.submit(lot, 0, body, key,
                                     replica=1 if case in ('replica_loss_poll_resync',
                                                           'lost_response_same_operation') else None,
                                     lose_response_once=case == 'lost_response_same_operation')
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
        if case in ('duplicate_command', 'lost_response_same_operation'):
            assert len(before) == 1 and accepted['accepted_sequence'] == 1
            original = await self.request('auction', 'GET', '/v1/auction-operations/by-key/' + key,
                                          actor=0, replica=0)
            assert original == accepted
            duplicate = await self.submit(lot, 0, body, key, replica=0)
            assert duplicate == accepted
            assert await self.history(lot['id'], 0) == before
            return CaseResult('succeeded', ('same_operation', 'one_public_change'))
        if case == 'before_end':
            assert datetime.fromisoformat(accepted['server_time']) < datetime.fromisoformat(accepted['ends_at'])
            assert snapshot['ends_at'] == lot['ends_at']
            return CaseResult('succeeded', ('accepted_before_end', 'unchanged_scheduled_end'))
        # Admission was acknowledged by the owned writer, not just read there.
        own = await self.request('auction', 'GET', '/v1/auction-operations/by-key/' + key,
                                 actor=0, replica=0)
        assert own == accepted
        await self.replica.stop()
        assert await self.history(lot['id'], 0) == before
        await self.replica.start()
        assert await self.history(lot['id'], 1) == before
        after = await self.snapshot(lot['id'], 1)
        assert {k: v for k, v in after.items() if k != 'server_time'} == {
            k: v for k, v in snapshot.items() if k != 'server_time'}
        assert after['accepted_sequence'] == accepted['accepted_sequence']
        assert await self.request('auction', 'GET', '/v1/auction-operations/by-key/' + key,
                                  actor=0, replica=1) == accepted
        return CaseResult('succeeded', ('bounded_resync', 'ordered_gap_free', 'same_snapshot'))

    async def interrupted_journey(self, case, lot):
        notice_case = case == 'outbox_replay_duplicate_notice'
        dependency = 'COMMUNICATIONS' if notice_case else 'ORDERS'
        keys = [dependency + suffix for suffix in ('_URL', '_API_URL')]
        if not notice_case:
            keys.append('BT_ORDERS_URL')
        upstream = next((self.replica.env[key] for key in reversed(keys)
                         if key in self.replica.env), None)
        if upstream is None:
            raise MissingCapability('native_dependency_url:' + dependency.lower())
        local_url(upstream)
        path = ('/internal/v1/events' if notice_case else '/internal/v2/commitments'
                if case == 'timeout_pending' else '/internal/v2/allocations')

        def matches(method, target, body):
            if method != 'POST' or target != path:
                return False
            return (body.get('subject') == lot['id'] and
                    body.get('type') == 'auction.bid-accepted.v1') if notice_case else (
                        body.get('source_id') == lot['id'])

        saved = {key: self.replica.env.get(key) for key in keys}
        submission = None
        def pause():
            # Suspend only our child before its dependency timeout can write an
            # acknowledgement. The original process remains available for reads.
            self.replica.process.send_signal(signal.SIGSTOP)

        def committed(result):
            return result.get('accepted') is True if notice_case else result.get('status') == 'succeeded'

        async with ResponseBarrier(upstream, matches, committed_result=committed,
                on_commit=None if case == 'timeout_pending' else pause) as barrier:
            try:
                self.replica.env.update(dict.fromkeys(keys, barrier.url))
                await self.replica.restart()
                body = await self.command(lot, 0)
                key = str(uuid4())
                if case == 'timeout_pending':
                    submission = asyncio.create_task(self.request('auction', 'POST',
                        f"/v1/auctions/{lot['id']}/bids", actor=0, body=body, key=key,
                        replica=1, expected=(200, 201, 202, 503)))
                    await asyncio.wait_for(barrier.committed.wait(), 10)
                    uncertain = await submission
                    assert uncertain.get('error', {}).get('code') == 'sale_mode_pending'
                    pending = await self.request('auction', 'GET',
                        '/v1/auction-operations/by-key/' + key, actor=0, replica=0)
                    assert pending['status'] == 'pending'
                    assert pending['accepted_sequence'] == 0
                    assert await self.history(lot['id'], 0) == []
                    barrier.release.set()
                    recovered = await self.submit(lot, 0, body, key, replica=1)
                    assert recovered['status'] == 'succeeded'
                    assert recovered['operation_id'] == pending['operation_id']
                    assert recovered['accepted_sequence'] == 1
                    assert await self.submit(lot, 0, body, key, replica=0) == recovered
                    assert len(await self.history(lot['id'], 0)) == 1
                    return CaseResult('pending', ())
                if notice_case:
                    submission = asyncio.create_task(self.submit(lot, 0, body, key, replica=1))
                    await asyncio.wait_for(barrier.committed.wait(), 40)
                    accepted = await self.request('auction', 'GET',
                        '/v1/auction-operations/by-key/' + key, actor=0, replica=0)
                    self.operations.append(str(UUID(accepted['operation_id'])))
                    self.retain_operation(0, lot['id'], key, 'bid', accepted)
                else:
                    accepted = await self.submit(lot, 0, body, key, replica=1)
                assert accepted['status'] == 'succeeded'
                # A successful upstream response is held before the child can
                # mark delivery or allocation complete. No durable row is edited.
                await asyncio.wait_for(barrier.committed.wait(), 40)
                if notice_case:
                    binding = await self.read_notice(lot, 0, accepted, time.monotonic())
                    source = await self.notice_source(lot, 0, accepted, 'bid_accepted')
                    assert json.loads(barrier.captured[3])['id'] == binding['event_id']
                else:
                    close = await self.request('auction', 'GET',
                        f"/v1/auctions/{lot['id']}/fixed-end-result", replica=0)
                    assert close['status'] == 'allocation_pending' and close['winner']
                    history = await self.history(lot['id'], 0)
                    assert len(history) == 1
                    assert close['winner'] == history[0]['bidder']
                    assert close['closing_minor'] == history[0]['amount_minor']
                    original_order = barrier.initial_result['order']
                    held = await self.current_commitment(original_order['id'])
                    assert held['current'] is True and held['buyer_id'] == self.subjects[0]
                    assert held['watch_id'] == original_order['watch_id']
                await self.replica.stop()
                barrier.release.set()
                await self.replica.start()
                # The restarted worker must redeliver after its real lease expires.
                await asyncio.wait_for(barrier.redelivered.wait(), 70)
                if notice_case:
                    assert barrier.repeated_result == {'accepted': False}
                    assert await self.notice_binding(source, 0) == binding
                    # The fresh replay lot produced exactly one accepted command
                    # for this recipient; a second Inbox row is a duplicate even
                    # if the original binding remains unchanged.
                    await self.assert_unique_notice(binding, 0, fresh_replay=True)
                    return CaseResult('succeeded', ('one_notice_per_recipient_event', 'durable_inbox'))
                assert barrier.repeated_result['status'] == 'succeeded'
                assert barrier.repeated_result['order']['id'] == original_order['id']
                for _ in range(20):
                    current = await self.request('auction', 'GET',
                        f"/v1/auctions/{lot['id']}/fixed-end-result", replica=0)
                    if current['status'] == 'closed':
                        break
                    await asyncio.sleep(.5)
                else:
                    raise MissingCapability('allocation_recovery_deadline')
                assert current['winner'] == close['winner']
                assert current['closing_minor'] == close['closing_minor']
                allocation = await self.load_allocation(lot['id'], 0, lot=lot)
                assert allocation[1:3] == (original_order['id'], original_order['watch_id'])
                assert await self.request('auction', 'GET',
                    f"/v1/auctions/{lot['id']}/fixed-end-result", replica=1) == current
                assert await self.submit(lot, 0, body, key, replica=1) == accepted
                assert len(await self.history(lot['id'], 0)) == 1
                return CaseResult('succeeded', ('one_winner', 'one_order', 'same_watch_commitment'))
            finally:
                barrier.release.set()
                if submission is not None:
                    if not submission.done():
                        submission.cancel()
                    await asyncio.gather(submission, return_exceptions=True)
                for key, value in saved.items():
                    if value is None:
                        self.replica.env.pop(key, None)
                    else:
                        self.replica.env[key] = value
                await self.replica.restart()

    async def maximum_journey(self, lot):
        path = f"/v2/auctions/{lot['id']}"

        async def ceiling(actor, amount):
            current = await self.snapshot(lot['id'])
            body = await self.command(current, actor, amount)
            key = str(uuid4())
            result = await self.request('auction', 'POST', path + '/maximum',
                                        actor=actor, body=body, key=key, replica=1)
            assert result['state'] == 'accepted' and result['operation_id'] == key
            assert result['actor_id'] == self.subjects[actor] and result['organization_id'] is None
            assert result['subject_id'] == lot['id'] and result['quote_id'] == body['fee_quote_id']
            assert result['expected_revision'] == current['revision']
            self.operations.append(key)
            recovered = await self.request('auction', 'GET', path + '/maximum/operations/' + key,
                                           actor=actor, replica=0)
            assert recovered == result
            self.retain_operation(actor, lot['id'], key, 'maximum', recovered)

        async def maximum(actor, amount, active):
            value = await self.request('auction', 'GET', path + '/maximum', actor=actor, replica=0)
            assert value['schema_version'] == 2 and value['auction_id'] == lot['id']
            assert value['actor_id'] == self.subjects[actor]
            assert value['amount_minor'] == amount and value['active'] is active

        await ceiling(0, 450000)
        await maximum(0, 450000, True)
        await maximum(2, None, False)
        current = await self.snapshot(lot['id'])
        assert current['current_minor'] == 400000
        body = await self.command(current, 1, 420000)
        submitted = time.monotonic()
        accepted = await self.submit(current, 1, body, str(uuid4()), replica=1)
        assert accepted['status'] == 'succeeded' and accepted['current_minor'] == 430000
        notice = await self.observe_notice(current, 1, accepted, submitted, kind='outbid')
        if notice.error:
            raise self.load_errors['notices'].get((0, 1), AssertionError('Outbid notice not observed'))
        assert notice.elapsed_ms <= 30000
        current = await self.snapshot(lot['id'])
        body = await self.command(current, 1, 445000)
        submitted = time.monotonic()
        accepted = await self.submit(current, 1, body, str(uuid4()), replica=0)
        assert accepted['status'] == 'succeeded' and accepted['current_minor'] == 445000
        displaced = await self.observe_notice(current, 0, accepted, submitted, kind='outbid')
        if displaced.error:
            raise self.load_errors['notices'].get((0, 0), AssertionError('Outbid notice not observed'))
        assert displaced.elapsed_ms <= 30000
        await maximum(0, 450000, False)
        # A later equal ceiling wins because a full response step cannot fit.
        await ceiling(0, 470000)
        await ceiling(1, 470000)
        await maximum(0, 470000, False)
        await maximum(1, 470000, True)
        history_path = path + '/history?after_sequence=0&limit=100'
        before_raise = await self.request('auction', 'GET', history_path, replica=0)
        await ceiling(1, 493333)
        await maximum(1, 493333, True)
        snapshot = await self.request('auction', 'GET', path, replica=0)
        history = await self.request('auction', 'GET', history_path, replica=1)
        assert snapshot['current_minor'] == 470000
        assert history['items'] == before_raise['items']
        assert snapshot['bidding_version'] == 'full-step.v2'
        assert history['version'] == 2 and not history['has_more']
        rows = history['items']
        assert all(row['rules_version'] == 'full-step.v2' for row in rows)
        assert [row['sequence'] for row in rows] == list(range(1, len(rows) + 1))
        assert [row['amount_minor'] for row in rows] == [400000, 420000, 430000, 445000, 455000, 470000]
        assert [row['automatic'] for row in rows] == [True, False, True, False, True, True]
        assert rows[0]['bidder'] == rows[2]['bidder'] == rows[4]['bidder']
        assert rows[1]['bidder'] == rows[3]['bidder'] == rows[5]['bidder'] != rows[0]['bidder']
        assert snapshot['leader'] == rows[5]['bidder']
        def redacted(value):
            if isinstance(value, dict):
                assert not ({'maxima', 'maximum_minor', 'maximum', 'bidder_id', 'leader_id',
                             'actor_id', 'fee_quote_id', 'active', 'private_state'} & value.keys())
                for item in value.values():
                    redacted(item)
            elif isinstance(value, list):
                for item in value:
                    redacted(item)
        redacted(snapshot)
        redacted(history)
        assert all(set(row) == {'sequence', 'bidder', 'amount_minor', 'automatic',
                                'received_at', 'rules_version'} for row in rows)
        assert set(snapshot) == {
            'id', 'listing_id', 'currency', 'opening_minor', 'current_minor',
            'next_minimum_minor', 'increment_bands', 'starts_at', 'ends_at', 'server_time',
            'revision', 'accepted_sequence', 'rules_version', 'extension_policy',
            'high_value_minor', 'reserve_set', 'leader', 'status', 'end_version',
            'close_version', 'mode', 'bidding_version', 'first_bid_committed',
            'listing_revision', 'scheduled_ends_at'}
        return CaseResult('succeeded', ('no_private_fields', 'full_step_v2'))

    async def current_commitment(self, order_id):
        path = f'/internal/v3/orders/{UUID(order_id)}/commitment'
        upstream = self.replica.env.get('ORDERS_API_URL',
            self.replica.env.get('ORDERS_URL', 'http://127.0.0.1:8105'))
        local_url(upstream)
        service_key = self.replica.env.get('BT_SERVICE_AUTH_PRIVATE_KEY')
        if not service_key:
            raise MissingCapability('commitment_service_authorization')
        now = int(time.time())
        token = jwt.encode({'sub': 'auction', 'type': 'service',
            'iss': self.replica.env.get('BT_AUTH_ISSUER', 'beirut-time-identity'),
            'aud': 'orders', 'iat': now, 'exp': now + 60}, service_key, algorithm='RS256')
        try:
            response = await self.client.get(upstream.rstrip('/') + path,
                headers={'Authorization': 'Bearer ' + token}, timeout=5)
        except httpx.TransportError:
            raise FailedExchange('request_transport', call_evidence('orders', 'GET', path)) from None
        call = call_evidence('orders', 'GET', path, response)
        if response.status_code != 200:
            raise http_failure('orders', response, call)
        if len(response.content) > 2_000_000:
            raise FailedExchange('bounded_response', call, assertion=True)
        try:
            return response.json()
        except ValueError:
            raise FailedExchange('invalid_response_json', call, assertion=True) from None

    async def load_allocation(self, identifier, winner, *, lot=None):
        receipts = [await self.request('auction', 'GET',
            f'/v1/auctions/{identifier}/my-fixed-end-result', actor=winner, replica=replica)
            for replica in range(2)]
        assert receipts[0] == receipts[1]
        receipt = receipts[0]
        assert receipt['won'] and receipt['order_id']
        order = (await self.request('orders', 'GET', '/v1/orders/' + receipt['order_id'],
                                    actor=winner))['order']
        assert order['buyer_id'] == self.subjects[winner]
        assert order['state'] in ('awaiting_notification', 'awaiting_payment')
        amount = receipt['closing_minor']
        assert order['currency'] == 'USD' and order['total_minor'] == amount + (amount * 3 + 50) // 100
        assert order['listing_id'] == (lot or self.lots['bidders'])['listing_id']
        orders = await self.request('orders', 'GET', '/v1/orders', actor=winner)
        matches = [row for row in orders['items'] if row['watch_id'] == order['watch_id']]
        assert len(matches) == 1 and matches[0]['id'] == order['id'] == receipt['order_id']
        watch = await self.request('orders', 'GET',
                                   f"/v1/watches/{order['watch_id']}/availability", actor=winner)
        assert watch['watch_id'] == order['watch_id'] and watch['listing_id'] == order['listing_id']
        assert watch['status'] == 'reserved'
        commitment = await self.current_commitment(order['id'])
        assert commitment['order_id'] == order['id'] == receipt['order_id']
        assert commitment['watch_id'] == order['watch_id']
        assert commitment['buyer_id'] == order['buyer_id'] == self.subjects[winner]
        assert commitment['current'] is True
        assert commitment['quote_id'] == order['quote_id']
        assert commitment['state'] in ('awaiting_notification', 'awaiting_payment')
        # Notice delivery may advance payment readiness between owner reads.
        binding = {key: commitment[key] for key in ('order_id', 'watch_id', 'buyer_id', 'quote_id', 'current')}
        return receipt, order['id'], order['watch_id'], watch, binding

    async def recover_load(self, dataset):
        lot = self.lots.get('bidders')
        if not lot or len(self.acknowledged) != dataset.bidders:
            raise MissingCapability('complete_acknowledged_bidder_load')
        if not self.mid_load_restarted or not self.owned_acknowledged:
            raise MissingCapability('owned_replica_acknowledged_load_restart')
        if dataset.bidders > 1:
            assert {writer for writer, _ in self.acknowledged_processes.values()} == {0, 1}
            assert any(process == (1, 0) for process in self.acknowledged_processes.values())
        if dataset.bidders >= 8:
            assert any(process == (1, 1) for process in self.acknowledged_processes.values())
        identifier = lot['id']
        before = await self.history(identifier, 0)
        sequences = sorted(result['accepted_sequence'] for _, _, result in self.acknowledged)
        assert sequences == list(range(1, dataset.bidders + 1))
        assert [row['sequence'] for row in before] == sequences
        assert await self.history(identifier, 1) == before
        assert all(left['amount_minor'] < right['amount_minor'] for left, right in zip(before, before[1:]))
        snapshots = [await self.snapshot(identifier, replica) for replica in range(2)]
        assert {k: v for k, v in snapshots[0].items() if k != 'server_time'} == {
            k: v for k, v in snapshots[1].items() if k != 'server_time'}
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
        winner = max(self.acknowledged, key=lambda row: row[2]['accepted_sequence'])[0]
        allocation = await self.load_allocation(identifier, winner)
        await self.replica.restart()
        assert await self.load_allocation(identifier, winner) == allocation
        other = await self.request('auction', 'GET',
            f'/v1/auctions/{identifier}/fixed-end-result', replica=1)
        assert other == result
        after = [await self.snapshot(identifier, replica) for replica in range(2)]
        assert {k: v for k, v in after[0].items() if k != 'server_time'} == {
            k: v for k, v in after[1].items() if k != 'server_time'}
        assert after[0]['accepted_sequence'] == dataset.bidders
        assert after[0]['ends_at'] == lot['ends_at']
        assert await self.history(identifier, 0) == before
        assert await self.history(identifier, 1) == before
        return CaseResult('succeeded', ('all_acknowledged_retained', 'same_sequence'))
