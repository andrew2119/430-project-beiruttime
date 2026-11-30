"""Read current, same-series owner bindings without dispatching auction commands."""
import asyncio
from datetime import datetime, timezone
import fcntl
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
import time
from uuid import UUID

import httpx

from contract import Dataset, VERSION
from diagnostics import FailedExchange, MissingCapability, failure_fields
from native_provider import NativeProvider, private_json

REVALIDATION_VERSION = 'auction-owner-revalidation.v1'
SOURCE_FIELDS = ('auction_id', 'event_id', 'sequence', 'revision', 'kind')
NOTICE_FIELDS = (*SOURCE_FIELDS, 'notice_id', 'inbox_id', 'available_at')
ROW_KINDS = ('owner', 'receipt', 'notice')
WINDOW_SECONDS = 901


def utc(instant=None):
    return datetime.fromtimestamp(time.time() if instant is None else instant, timezone.utc).isoformat()


def canonical_json(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()


def digest(value):
    return sha256(canonical_json(value)).hexdigest()


def private_write(path, value):
    with NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            json.dump(value, file, separators=(',', ':'))
            file.flush()
            os.fsync(file.fileno())
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
    sync_directory(path.parent)


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def private_read(path, limit):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise MissingCapability('bounded_private_revalidation_input')
    return private_json(path)


def require_walkthrough_lease(run_dir):
    try:
        inherited = int(os.environ['BT_WALKTHROUGH_LEASE_FD'])
        fd = os.open(run_dir / 'walkthrough.local.lock', os.O_RDWR | os.O_NOFOLLOW)
        with os.fdopen(fd, 'r+') as probe:
            expected, actual = os.fstat(probe.fileno()), os.fstat(inherited)
            if (expected.st_dev, expected.st_ino) != (actual.st_dev, actual.st_ino) or expected.st_mode & 0o077:
                raise ValueError()
            try:
                fcntl.flock(probe, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                # Only the open description that already owns the exclusive lease can do this.
                fcntl.flock(inherited, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return
    except (KeyError, ValueError, OSError):
        pass
    raise MissingCapability('a10_walkthrough_lease_required')


def uuid(value):
    if UUID(value).int == 0 or str(UUID(value)) != value:
        raise ValueError('Expected a bound UUID')
    return value


def positive(value):
    if type(value) is not int or value < 1:
        raise ValueError('Expected a positive revision or sequence')
    return value


def bindings_path(run_dir, series):
    return run_dir / 'a10-stock-claims' / series / 'revalidation-bindings.json'


def retain_bindings(run_dir, provider, owner_revision):
    """Seal the actual admitted operations and observed recipient evidence with the initial report."""
    groups = {}
    for actor, auction, key, kind, outcome in provider.accepted_operations.values():
        if actor not in groups:
            groups[actor] = {'participant': actor, 'subject_id': uuid(provider.subjects[actor]),
                             'owner': [], 'notices': []}
        groups[actor]['owner'].append({'auction_id': uuid(auction), 'key': uuid(key), 'kind': kind,
                                       'operation_id': uuid(outcome['operation_id']),
                                       'revision': positive(outcome['revision']), 'outcome_digest': digest(outcome)})
    replay = provider.lots.get('outbox_replay_duplicate_notice', {}).get('id')
    for (actor, event, kind), data in provider.bound_notices.items():
        if event != data['event_id'] or kind != data['kind']:
            raise ValueError('Notice binding does not match its occurrence')
        for field in ('auction_id', 'event_id', 'notice_id', 'inbox_id'):
            uuid(data[field])
        for field in ('sequence', 'revision'):
            positive(data[field])
        if datetime.fromisoformat(data['available_at']).utcoffset() != timezone.utc.utcoffset(None):
            raise ValueError('Expected the durable Inbox UTC timestamp')
        groups[actor]['notices'].append({**{key: data[key] for key in NOTICE_FIELDS},
                                         'fresh_replay': data['auction_id'] == replay})
    bidders = Dataset().bidders
    load = provider.lots['bidders']['id']
    if (set(groups) != set(range(bidders)) or len(provider.acknowledged) != bidders
            or {actor for actor, _, _ in provider.acknowledged} != set(groups)):
        raise ValueError('Incomplete current bidder bindings')
    for actor, key, outcome in provider.acknowledged:
        if provider.accepted_operations[('bid', key)] != (actor, load, key, 'bid', outcome):
            raise ValueError('Bid load operation binding changed')
        notices = [row for row in groups[actor]['notices'] if row['auction_id'] == load]
        if (len(notices) != 1 or notices[0]['kind'] != 'bid_accepted'
                or notices[0]['sequence'] != outcome['accepted_sequence']
                or notices[0]['revision'] != outcome['revision']):
            raise ValueError('Incomplete bid load notice bindings')
    series = provider.inputs['stock_series']
    value = {'schema_version': 1, 'stock_series': series, 'owner_revision': owner_revision,
             'groups': [groups[actor] for actor in sorted(groups)]}
    private_write(bindings_path(run_dir, series), value)
    return digest(value)


def retained_groups(run_dir, binding):
    series = binding['stock_series']
    claim = run_dir / 'a10-stock-claims' / series
    if claim.is_symlink() or not claim.is_dir():
        raise MissingCapability('a10_permanent_claim_required')
    initial_dir = run_dir / 'scenarios/a10'
    initial = private_read(initial_dir / 'summary.json', 2_000_000)
    handoff = private_read(initial_dir / 'owner-binding.json', 16_000)
    retained = private_read(bindings_path(run_dir, series), 2_000_000)
    if (initial['schema_version'] != VERSION or initial['source'] != 'connected' or initial['status'] != 'passed'
            or initial['source_revision'] != binding['owner_revision']
            or digest(initial) != binding['initial_report_digest'] or handoff['schema_version'] != 1
            or handoff['dispatch_status'] != 0 or handoff['report_digest'] != binding['initial_report_digest']
            or any(handoff[field] != binding[field] for field in ('stock_series', 'source_revision', 'owner_revision'))
            or retained['schema_version'] != 1 or retained['stock_series'] != series
            or retained['owner_revision'] != binding['owner_revision']
            or digest(retained) != initial['revalidation_bindings_digest']):
        raise MissingCapability('a10_same_series_initial_binding_required')
    groups = retained['groups']
    if [group['participant'] for group in groups] != list(range(Dataset().bidders)):
        raise MissingCapability('a10_complete_participant_bindings_required')
    return groups


def mark_sessions_in_use(run_dir):
    fd = os.open(run_dir / 'a10-sessions-in-use', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    sync_directory(run_dir)


def same_series_input(run_dir, series):
    inputs = private_read(run_dir / 'a10-input.json', 2_000_000)
    if inputs['schema_version'] != 1 or inputs['stock_series'] != series:
        raise MissingCapability('a10_current_same_series_input_required')
    return inputs


def sessions_from_journal(run_dir, series, groups):
    inputs = same_series_input(run_dir, series)
    journal = private_read(run_dir / 'walkthrough.local.json', 64 * 1024 * 1024)
    accounts = {}
    for record in journal['accounts'].values():
        email = record['account']['email'].strip().lower()
        if email in accounts:
            raise MissingCapability('a10_unique_journal_subjects_required')
        accounts[email] = record
    emails = [entry['email'].strip().lower() for entry in [inputs['seller'], *inputs['actors']]]
    if (len(emails) != Dataset().bidders + 1 or len(set(emails)) != len(emails)
            or set(emails) != inputs['sessions'].keys()):
        raise MissingCapability('a10_complete_journal_session_handoff_required')
    cookies, subjects = set(), set()
    for email in emails:
        current = accounts[email]
        session = inputs['sessions'][email]
        if session['subject_id'] != uuid(current['account']['id']):
            raise MissingCapability('a10_journal_subject_mismatch')
        cookie = current.get('refresh_cookie')
        if cookie is not None:
            if not isinstance(cookie, str) or not cookie or cookie in cookies:
                raise MissingCapability('a10_invalid_journal_cookie')
            cookies.add(cookie)
        if session['subject_id'] in subjects:
            raise MissingCapability('a10_unique_journal_subjects_required')
        subjects.add(session['subject_id'])
        session['refresh_cookie'] = cookie
    for group in groups:
        if inputs['sessions'][emails[group['participant'] + 1]]['subject_id'] != group['subject_id']:
            raise MissingCapability('a10_retained_recipient_mismatch')
    private_write(run_dir / 'a10-input.json', inputs)
    mark_sessions_in_use(run_dir)
    return inputs, dict(enumerate(emails[1:]))


class WindowDeferred(MissingCapability):
    def __init__(self, retry_at, error=None):
        super().__init__('a10_identity_login_window')
        self.retry_at = retry_at
        self.error = error or self


def login_slot(run_dir):
    path = run_dir / 'a10-login-checkpoint.json'
    now = time.time()
    window = private_read(path, 4_000) if path.exists() else {'window_start': now, 'last_at': now, 'used': 20}
    last = window.get('last_at', window['window_start'])
    if (type(last) not in (int, float) or not math.isfinite(last) or last > now + 1 or
            type(window['used']) is not int or not 0 <= window['used'] <= 50):
        raise MissingCapability('a10_identity_admission_checkpoint')
    if now >= last + WINDOW_SECONDS:
        window = {'window_start': now, 'used': 0}
    if window['used'] >= 50:
        raise WindowDeferred(last + WINDOW_SECONDS)
    window['used'] += 1
    window['last_at'] = now
    private_write(path, window)


class CurrentOwner(NativeProvider):
    async def authenticate_session(self, actor, entry):
        cookie, subject = entry['refresh_cookie'], entry['subject_id']
        if cookie:
            self.checkpoint_session(actor, None)
            try:
                return await self.request('identity', 'POST', '/v1/accounts/refresh', cookie=cookie,
                                          session_actor=actor, session_subject=subject)
            except FailedExchange as error:
                if not error.call or error.call['status'] != 401:
                    raise
        password = self.inputs['actors'][actor].get('password')
        if not isinstance(password, str) or not password:
            raise MissingCapability('a10_current_buyer_sign_in_required')
        login_slot(self.run_dir)
        try:
            return await self.request('identity', 'POST', '/v1/accounts/login',
                                      body={'email': self.session_emails[actor], 'password': password},
                                      session_actor=actor, session_subject=subject)
        except FailedExchange as error:
            if error.call and error.call['status'] == 429:
                raise WindowDeferred(time.time() + WINDOW_SECONDS, error) from None
            raise

    async def request(self, service, method, path, **kwargs):
        if method == 'GET':
            return await super().request(service, method, path, **{**kwargs, 'owner_read': True})
        if (service, method, path) not in {('identity', 'POST', '/v1/accounts/refresh'),
                                          ('identity', 'POST', '/v1/accounts/login')}:
            raise AssertionError('Revalidation cannot dispatch commands')
        return await super().request(service, method, path, **kwargs)

    def require_binding(self, condition, name):
        if not condition:
            raise FailedExchange(name, self.exchange.get(), assertion=True)

    async def check_group(self, group, rows, phase):
        actor = group['participant']
        phase['check'] = 'identity'
        await self.renew_session(actor)
        self.require_binding(self.subjects[actor] == group['subject_id'], 'a10_current_subject_changed')
        for operation in group['owner']:
            phase['check'] = 'owner'
            kind = operation['kind']
            auction, key = operation['auction_id'], operation['key']
            path = (f'/v1/auction-operations/by-key/{key}' if kind == 'bid'
                    else f'/v2/auctions/{auction}/maximum/operations/{key}')
            result = await self.request('auction', 'GET', path, actor=actor)
            self.require_binding(digest(result) == operation['outcome_digest'], 'a10_owner_operation_changed')
            append(rows, 'owner', actor, owner_evidence(operation))
        for binding in group['notices']:
            phase['check'] = 'receipt'
            notice = {key: binding[key] for key in NOTICE_FIELDS}
            original = {key: notice[key] for key in SOURCE_FIELDS}
            source = await self.notice_source({'id': notice['auction_id']}, actor,
                                              {'accepted_sequence': notice['sequence'], 'revision': notice['revision']},
                                              notice['kind'])
            self.require_binding(canonical_json(source) == canonical_json(original), 'a10_source_receipt_changed')
            append(rows, 'receipt', actor, source)
            phase['check'] = 'notice'
            current = await self.notice_binding(source, actor)
            if current is None:
                raise FailedExchange('a10_committed_notice_unavailable', self.exchange.get())
            self.require_binding(canonical_json(current) == canonical_json(notice), 'a10_recipient_notice_changed')
            await self.assert_unique_notice(current, actor, scan_pages=True, fresh_replay=binding['fresh_replay'])
            append(rows, 'notice', actor, current)


def owner_evidence(operation):
    return {key: operation[key] for key in ('auction_id', 'operation_id', 'kind', 'revision')}


def append(rows, category, actor, binding):
    rows[category].append({'state': 'passed', 'participant': actor, 'checked_at': utc(), **binding})


def empty_rows():
    return {kind: [] for kind in ROW_KINDS}


def valid_cursor_rows(rows, groups):
    expected = empty_rows()
    for group in groups:
        actor = group['participant']
        expected['owner'].extend((actor, owner_evidence(operation)) for operation in group['owner'])
        for binding in group['notices']:
            expected['receipt'].append((actor, {key: binding[key] for key in SOURCE_FIELDS}))
            expected['notice'].append((actor, {key: binding[key] for key in NOTICE_FIELDS}))
    if set(rows) != set(expected):
        return False
    for kind in expected:
        if len(rows[kind]) != len(expected[kind]):
            return False
        for row, (actor, binding) in zip(rows[kind], expected[kind]):
            checked_at = row['checked_at']
            observed = datetime.fromisoformat(checked_at)
            exact = {'state': 'passed', 'participant': actor, 'checked_at': checked_at, **binding}
            if observed.utcoffset() != timezone.utc.utcoffset(None) or canonical_json(row) != canonical_json(exact):
                return False
    return True


async def check_retained(run_dir, binding, result):
    claim = bindings_path(run_dir, binding['stock_series']).parent
    groups = retained_groups(run_dir, binding)
    if (run_dir / 'a10-sessions-in-use').exists():
        raise MissingCapability('a10_session_checkpoint_handoff_required')
    cursor_path = claim / ('revalidation-' + binding['revalidation_id'] + '.json')
    cursor = (private_read(cursor_path, 2_000_000) if cursor_path.exists()
              else {'binding': binding, 'next': 0, 'rows': empty_rows(), 'retry_at': None})
    start, total = cursor['next'], len(groups)
    terminal = start == total
    if (cursor['binding'] != binding or type(start) is not int or not 0 <= start <= total
            or not valid_cursor_rows(cursor['rows'], groups[:start])
            or (terminal and (cursor['retry_at'] is not None or 'failure' in cursor))):
        raise MissingCapability('a10_revalidation_cursor_unavailable')
    if terminal:
        # The last recipient may have been checkpointed before the attempt was published.
        same_series_input(run_dir, binding['stock_series'])
        result.update(status='passed', cursor={'next': start, 'total': total}, rows=cursor['rows'])
        return 0
    result['cursor'] = {'next': start, 'total': total}
    result['rows'] = cursor['rows']
    if cursor['retry_at'] and time.time() < datetime.fromisoformat(cursor['retry_at']).timestamp():
        result.update(status='deferred', retry_at=cursor['retry_at'], failure=cursor['failure'])
        return 75
    inputs, emails = sessions_from_journal(run_dir, binding['stock_series'], groups)
    deadline = time.monotonic() + 900
    async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
        owner = CurrentOwner(run_dir, inputs, None, client)
        owner.session_emails = emails
        for group in groups[start:]:
            partial = empty_rows()
            phase = {'participant': group['participant'], 'check': 'identity'}
            try:
                async with asyncio.timeout_at(deadline):
                    await owner.check_group(group, partial, phase)
            except WindowDeferred as error:
                failure = {'reason': str(error), **phase, **failure_fields(error.error)}
                cursor.update(retry_at=utc(error.retry_at), failure=failure)
                private_write(cursor_path, cursor)
                result.update(status='deferred', retry_at=cursor['retry_at'], failure=failure)
                result['rows'] = merge_rows(cursor['rows'], partial)
                return 75
            except TimeoutError as error:
                result.update(status='deferred', retry_at=utc(), failure={
                    'reason': 'a10_revalidation_slice_deadline', **phase, **failure_fields(error)})
                result['rows'] = merge_rows(cursor['rows'], partial)
                return 75
            except Exception as error:
                result['failure'] = {'reason': error_reason(error), **phase, **failure_fields(error)}
                result['rows'] = merge_rows(cursor['rows'], partial)
                return 1
            cursor.update(next=cursor['next'] + 1, rows=merge_rows(cursor['rows'], partial), retry_at=None)
            cursor.pop('failure', None)
            private_write(cursor_path, cursor)
            result['cursor']['next'] = cursor['next']
            result['rows'] = cursor['rows']
    result['status'] = 'passed'
    return 0


def merge_rows(earlier, later):
    return {kind: earlier[kind] + later[kind] for kind in ROW_KINDS}


def error_reason(error):
    # Untrusted response contents and arbitrary exception messages are not evidence.
    reason = str(error) if isinstance(error, MissingCapability) else ''
    return reason if re.fullmatch(r'[a-z0-9_]{1,100}', reason) else 'a10_revalidation_assertion'
