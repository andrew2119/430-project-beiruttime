"""Removal requires exact current source authority, never cached review flags."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4
from unittest.mock import AsyncMock

import pytest
import service_app
from bt_runtime.modules import discover

RUNTIME = Path(service_app.__file__).resolve().parent.parent
MODULES = RUNTIME / 'modules'
if not MODULES.is_dir():
    MODULES = RUNTIME.parent / 'modules'


@pytest.mark.asyncio
@pytest.mark.parametrize('seconds,digest,live,revision', [
    (60, 'test-digest', 'retain', 2),
    (-1, 'test-digest', 'retain', 3),
    (60, 'test-other-digest', 'retain', 3),
    (60, 'test-digest', 'remove', None),
    (60, 'test-digest', None, None),
])
async def test_restore_requires_current_owning_review(seconds, digest, live, revision, monkeypatch):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    authority = module.load('source.py:authority')
    source = __import__(authority.__module__, fromlist=['authority'])

    monkeypatch.setattr(source, 'subject_has_hold', AsyncMock(return_value=False))
    now = datetime.now(timezone.utc)
    review = {'decision': live, 'revision': 3,
              'expires_at': (now + timedelta(seconds=5)).isoformat()} if live else None
    monkeypatch.setattr(source, 'live_decision', AsyncMock(return_value=review))
    decision = dict(sha256=digest, revision=2, decision='retain',
                    expires_at=(now + timedelta(seconds=seconds)).isoformat())

    class Transaction:
        async def fetchval(self, sql, *args):
            if 'identity_data_tombstones' in sql or 'SELECT max' in sql:
                return None
            assert args[:2] == ('test-operation', 'identity_private_evidence')
            return json.dumps(decision)

    result = await authority(Transaction(), 'test-operation', 'identity_private_evidence', uuid4(), 'test-digest', {'subject_id': str(uuid4()), 'kind': 'export', 'domains': {}, 'organization_id': None})
    assert (result['revision'] if result else None) == revision
    if result:
        assert result['decision'] == 'retain'
        assert result['expires_at'] == review['expires_at']


@pytest.mark.asyncio
@pytest.mark.parametrize(('source', 'active_case'), [
    ('identity_private_evidence', False),
    ('l02_listing_reviews', False),
    ('identity_detached_listing_photos', False),
    ('possession', False),
    ('historical_possession', False),
    ('possession', True),
])
@pytest.mark.parametrize('seconds_until_due', [5, 0, -1, 90])
async def test_final_review_restore_authority_respects_retention_deadline(
    source, active_case, seconds_until_due, monkeypatch,
):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    decision = module.load('live_retention.py:decision')
    retention = __import__(decision.__module__, fromlist=['datetime'])
    now = datetime.now(timezone.utc)
    deadline = now + timedelta(seconds=seconds_until_due)
    reviewed_at = deadline - timedelta(days=30)
    clock = AsyncMock()
    clock.now = lambda tz: now
    monkeypatch.setattr(retention, 'datetime', clock)
    tx = AsyncMock()
    tx.fetchval.return_value = None
    if source in {'possession', 'historical_possession'}:
        photo = {'created_at': reviewed_at - timedelta(days=1), 'submitted_at': reviewed_at}
        review = {'revision': 2, 'final_review_at': reviewed_at, 'active_case': active_case}
        history = {'revision': 2, 'needs_review': True, 'closed_review_at': reviewed_at,
                   'matches_content': True}
        tx.fetchrow.side_effect = [photo, review] if source == 'possession' else [photo, None, history]
        source = 'identity_l19_possession_photos'
    else:
        tx.fetchrow.return_value = {'state': 'approved', 'revision': 2, 'reviewed_at': reviewed_at}

    facts = await decision(tx, uuid4(), source, uuid4())
    may_restore = active_case or seconds_until_due > 0
    assert facts['decision'] == ('retain' if may_restore else 'remove')
    assert facts['revision'] == 2
    expected = now + timedelta(seconds=60)
    if may_restore and not active_case:
        expected = min(expected, deadline)
    assert datetime.fromisoformat(facts['expires_at']) == expected


@pytest.mark.asyncio
@pytest.mark.parametrize('object_source', [
    'identity_l19_possession_photos', 'identity_private_evidence',
    'l02_listing_reviews', 'identity_detached_listing_photos',
])
@pytest.mark.parametrize(('request_hold', 'hold_seconds', 'expected'), [
    (True, None, 'retain'),
    (False, 30, 'retain'),
    (False, -1, None),
    (False, None, 'remove'),
])
async def test_expired_evidence_holds_do_not_authorize_restore(object_source, request_hold, hold_seconds, expected, monkeypatch):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    authority = module.load('source.py:authority')
    source = __import__(authority.__module__, fromlist=['authority'])
    now = datetime.now(timezone.utc)
    review = {'decision': 'remove', 'revision': 3, 'expires_at': (now + timedelta(seconds=60)).isoformat()}
    monkeypatch.setattr(source, 'live_decision', AsyncMock(return_value=review))
    monkeypatch.setattr(source, 'subject_has_hold', AsyncMock(return_value=request_hold))
    transaction = AsyncMock()
    hold_expiry = None if hold_seconds is None else now + timedelta(seconds=hold_seconds)
    transaction.fetchval.side_effect = [None, None, hold_expiry]

    result = await authority(transaction, 'test-operation', object_source, uuid4(), 'test-digest',
                             {'subject_id': str(uuid4()), 'organization_id': None, 'kind': 'export', 'domains': {}})
    if expected == 'remove' and object_source != 'identity_l19_possession_photos':
        expected = None
    assert (result['decision'] if result else None) == expected
    if expected == 'retain':
        assert not result['restore_allowed']
    if result and hold_expiry:
        assert result['expires_at'] == hold_expiry.isoformat()


@pytest.mark.parametrize(('state', 'reasons', 'due'), [
    ('retained', ['audit'], True),
    ('retained', ['audit', 'custody'], False),
    ('failed', ['audit'], False),
    ('failed', [], False),
    (None, [], False),
])
def test_remote_audit_only_does_not_extend_evidence_retention(state, reasons, due):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    deletion_due = module.load('live_retention.py:deletion_due')
    domains = module.load('policy.py:DOMAINS')
    now = datetime.now(timezone.utc)
    receipts = {domain: {'state': 'deleted', 'reasons': []} for domain in domains}
    receipts['identity'] = {'state': 'retained', 'reasons': ['audit']}
    if state is None:
        receipts.pop('orders')
    else:
        receipts['orders'] = {'state': state, 'reasons': reasons}
    body = {'kind': 'delete', 'organization_id': str(uuid4()), 'domains': receipts,
            'due_at': module.load('policy.py:stamp')(now - timedelta(days=1))}
    assert deletion_due(body, now) is due
    assert not deletion_due(body, now - timedelta(days=2))


@pytest.mark.asyncio
@pytest.mark.parametrize(('age', 'restore_allowed', 'valid_for_seconds'), [
    (timedelta(days=6), True, 60),
    (timedelta(days=7, seconds=-1), True, 1),
    (timedelta(days=7), False, 60),
    (timedelta(days=8), False, 60),
])
async def test_hold_preserves_unsubmitted_upload_without_extending_restore_window(
    age, restore_allowed, valid_for_seconds, monkeypatch,
):
    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    authority = module.load('source.py:authority')
    subject, photo = uuid4(), uuid4()
    now = datetime.now(timezone.utc)
    retention = __import__(module.load('live_retention.py:decision').__module__, fromlist=['datetime'])
    clock = AsyncMock()
    clock.now = lambda tz: now
    monkeypatch.setattr(retention, 'datetime', clock)
    tx = AsyncMock()
    tx.fetchval.side_effect = [None, None, None, True]
    tx.fetchrow.side_effect = [
        {'created_at': now - age, 'submitted_at': None},
        None,
        {'needs_review': False},
    ]
    result = await authority(tx, 'test-upload-restore', 'identity_l19_possession_photos',
                             photo, 'test-digest', {'subject_id': str(subject), 'organization_id': None})
    assert result['decision'] == 'retain'
    assert result['restore_allowed'] is restore_allowed
    assert datetime.fromisoformat(result['expires_at']) == now + timedelta(seconds=valid_for_seconds)


@pytest.mark.asyncio
@pytest.mark.parametrize('existing_hold', [False, True])
async def test_decision_expiring_during_evidence_lookup_is_rejected(database_url, monkeypatch, existing_hold):
    from hashlib import sha256
    from types import SimpleNamespace

    from fastapi import HTTPException

    from bt_runtime.app.db import create_pool, unit_of_work

    module = next(m for m in discover(MODULES) if m.id == 'L19.data-requests')
    authorize = module.load('source.py:authorize')
    invoke = module.load('postgres.py:invoke')
    source_module = __import__(authorize.__module__, fromlist=['lock_object'])
    lock_object = source_module.lock_object
    subject, listing, object_id = uuid4(), uuid4(), uuid4()
    operation = 'test-source-admission-deadline'
    photo = b'test-admission-photo'
    pool = await create_pool(database_url)
    try:
        async with unit_of_work(pool) as tx:
            now = await tx.fetchval('SELECT clock_timestamp()')
            await invoke(tx, 'create', [operation, str(subject), str(subject), None, 'delete', 0, now],
                         operator='test-operator')
            await tx.execute("""INSERT INTO l02_listing_reviews(listing_id,binding,proof,photo)
                VALUES($1,$2::jsonb,$3::jsonb,$4)""", listing, json.dumps({'actor_id': str(subject)}),
                json.dumps({'evidence_ref': str(object_id), 'revision': 1}), photo)
            payload = dict(operation_id=operation, source='l02_listing_reviews', object_id=str(object_id),
                           subject_id=str(subject), sha256=sha256(photo).hexdigest(), revision=1,
                           decision='retain', expires_at=(now + timedelta(seconds=60)).isoformat())
            if existing_hold:
                await authorize(tx, SimpleNamespace(data=payload))
            before = await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation)
            expiry = await tx.fetchval("SELECT clock_timestamp() + interval '1 second'")

        async def delayed_lookup(tx, *args):
            content = await lock_object(tx, *args)
            await tx.execute('SELECT pg_sleep_until($1)', expiry)
            return content

        monkeypatch.setattr(source_module, 'lock_object', delayed_lookup)
        proposal = dict(payload, revision=2, expires_at=expiry.isoformat(),
                        decision='remove' if existing_hold else 'retain')
        with pytest.raises(HTTPException) as rejected:
            async with unit_of_work(pool) as tx:
                await authorize(tx, SimpleNamespace(data=proposal))
        assert rejected.value.status_code == 409
        async with unit_of_work(pool) as tx:
            raw = await tx.fetchval('SELECT body FROM identity_data_source_authority WHERE operation_id=$1', operation)
            assert (json.loads(raw) if raw else None) == (payload if existing_hold else None)
            assert await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation) == before
            assert await tx.fetchval('SELECT photo FROM l02_listing_reviews WHERE listing_id=$1', listing) == photo
    finally:
        await pool.close()
