"""Durable personal subscriptions, immutable receipts and bounded match delivery."""
import asyncio
import hashlib
import json
from datetime import timedelta, timezone
from uuid import uuid4
from bt_contracts_core.errors import PublicError
from bt_contracts.comms.saved_searches.models import Criteria, Match, Validation


MATCH_BATCH_SIZE = 10
DELIVERY_TIMEOUT = 8
ELIGIBILITY_LOCK = 'saved-searches:publication-eligibility'


def fail(code, status=409):
    raise PublicError(code, code, status=status)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def decoded(value):
    return json.loads(value) if isinstance(value, str) else value


def project(row):
    return {key: str(row[key]) if key == 'id' else row[key].isoformat() if key == 'created_at'
            else decoded(row[key]) if key == 'criteria' else row[key]
            for key in ('id', 'revision', 'name', 'criteria', 'alerts_enabled', 'state', 'created_at')}


async def call(provider, method, *args):
    if provider is None:
        fail('unavailable', 503)
    try:
        return await asyncio.wait_for(getattr(provider, method)(*args), timeout=.6)
    except PublicError:
        raise
    except (TimeoutError, ValueError, TypeError, AttributeError, OSError):
        fail('unavailable', 503)


async def validate(provider, criteria):
    try:
        result = Validation.model_validate(await call(provider, 'validate', criteria))
    except ValueError:
        fail('unavailable', 503)
    if result.criteria != criteria:
        fail('unavailable', 503)
    return result.semantics_revision


async def command(tx, owner, body, provider):
    # Caller owns the personal advisory lock for the whole transaction.
    hashed = digest(body.model_dump(mode='json'))
    prior = await tx.fetchrow('SELECT * FROM l22_search_operations WHERE owner_id=$1 AND operation_id=$2', owner, body.operation_id)
    if prior:
        if prior['request_hash'] != hashed:
            fail('operation_conflict')
        return decoded(prior['result'])
    row = await tx.fetchrow('SELECT * FROM l22_saved_searches WHERE id=$1 AND owner_id=$2 FOR UPDATE', body.subject_id, owner)
    if not row and body.expected_revision != 0:
        fail('not_found', 404)
    if row and (row['revision'] != body.expected_revision or row['state'] == 'removed'):
        fail('stale_revision')
    if not row and body.kind == 'remove':
        fail('not_found', 404)
    semantics = await validate(provider, body.criteria) if body.kind == 'save' else row['semantics_revision']
    # Keep eligibility timestamps and their committing transactions on the same side of a scan.
    await tx.execute('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))', ELIGIBILITY_LOCK)
    if not row:
        count = await tx.fetchval("SELECT count(*) FROM l22_saved_searches WHERE owner_id=$1 AND state='saved'", owner)
        if count >= 100:
            fail('subscription_limit', 422)
        # The identifier is globally unique; a different owner's identifier never overwrites.
        inserted = await tx.fetchrow('''INSERT INTO l22_saved_searches
            (id,owner_id,name,criteria,semantics_revision,alerts_enabled,state,revision,created_at,eligible_at)
            VALUES($1,$2,$3,$4::jsonb,$5,$6,'saved',1,clock_timestamp(),clock_timestamp())
            ON CONFLICT(id) DO NOTHING RETURNING *''', body.subject_id, owner, body.name,
            body.criteria.model_dump_json(), semantics, body.alerts_enabled)
        if not inserted:
            fail('not_found', 404)
        row = inserted
    else:
        reset = (row['semantics_revision'] != semantics or decoded(row['criteria']) != body.criteria.model_dump(mode='json') or
                 (body.alerts_enabled and not row['alerts_enabled']))
        row = await tx.fetchrow('''UPDATE l22_saved_searches SET name=$3,criteria=$4::jsonb,
            semantics_revision=$5,alerts_enabled=$6,state=$7,revision=revision+1,
            eligible_at=CASE WHEN $8 THEN clock_timestamp() ELSE eligible_at END
            WHERE id=$1 AND owner_id=$2 RETURNING *''', body.subject_id, owner, body.name,
            body.criteria.model_dump_json(), semantics, body.alerts_enabled if body.kind == 'save' else False,
            'saved' if body.kind == 'save' else 'removed', reset)
    result = {'schema_version': 'saved-searches.v1', 'operation_id': str(body.operation_id),
              'subject_id': str(body.subject_id), 'actor_id': str(owner), 'organization_id': None,
              'expected_revision': body.expected_revision, 'state': row['state'], 'revision': row['revision'],
              'pending_reason': None, 'next_actor': None, 'next_review_at': None, 'result': project(row)}
    await tx.execute('INSERT INTO l22_search_operations VALUES($1,$2,$3,$4::jsonb)', owner, body.operation_id, hashed, json.dumps(result))
    return result


def matches_legacy_receipt(publication, request_hash):
    # Older receipts kept only a digest of the original timestamp offset.
    # Try the minute offsets accepted by the original publication serializer.
    payload = publication.model_dump(mode='json')
    for minutes in range(-1439, 1440):
        if minutes == 0:
            continue
        offset = timezone(timedelta(minutes=minutes))
        try:
            payload['published_at'] = publication.published_at.astimezone(offset).isoformat()
        except OverflowError:
            continue
        if digest(payload) == request_hash:
            return True
    return False


async def deliver(tx, owner, publication, provider, *, handoff=False):
    hashed = digest(publication.model_dump(mode='json'))
    prior = await tx.fetchrow('SELECT * FROM l22_match_deliveries WHERE owner_id=$1 AND occurrence_id=$2', owner, publication.occurrence_id)
    if prior:
        if prior['request_hash'] != hashed:
            if not matches_legacy_receipt(publication, prior['request_hash']):
                fail('occurrence_conflict')
            await tx.execute(
                'UPDATE l22_match_deliveries SET request_hash=$3 WHERE owner_id=$1 AND occurrence_id=$2',
                owner, publication.occurrence_id, hashed,
            )
        return
    now = await tx.fetchval('SELECT clock_timestamp()')
    if publication.published_at > now:
        fail('invalid_publication', 422)
    rows = await tx.fetch("SELECT * FROM l22_saved_searches WHERE owner_id=$1 AND state='saved' AND alerts_enabled ORDER BY id LIMIT 101", owner)
    if len(rows) > 100:
        fail('subscription_limit', 422)
    eligible = [row for row in rows if publication.published_at >= row['eligible_at']]
    matches = []
    for start in range(0, len(eligible), MATCH_BATCH_SIZE):
        batch = eligible[start:start + MATCH_BATCH_SIZE]
        matches.extend(await match_batch(provider, publication, batch, handoff))
    matched = [row for row, match in zip(eligible, matches) if match.matches and match.currently_public]
    if matched:
        permitted = await call(provider, 'buyer_access', owner)
        if type(permitted) is not bool:
            fail('unavailable', 503)
        if not permitted:
            matched = []
    for row in matched:
        # This inbox row and delivery receipt share the event transaction.
        await tx.execute('''INSERT INTO l22_match_notices
            (id,owner_id,subscription_id,occurrence_id,listing_id,watch_id,source_revision,event_time,sample)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(subscription_id,occurrence_id) DO NOTHING''',
            uuid4(), owner, row['id'], publication.occurrence_id, publication.listing_id,
            publication.watch_id, publication.revision, publication.published_at, publication.sample)
    await tx.execute('INSERT INTO l22_match_deliveries VALUES($1,$2,$3)', owner, publication.occurrence_id, hashed)


async def match_batch(provider, publication, rows, handoff):
    try:
        searches = [(Criteria.model_validate(decoded(row['criteria'])), row['semantics_revision']) for row in rows]
        if callable(getattr(provider, 'match_batch', None)):
            results = await call(provider, 'match_batch', publication, searches, handoff)
        else:
            method = 'match_handoff' if handoff else 'match'
            results = await asyncio.gather(
                *(call(provider, method, publication, *search) for search in searches), return_exceptions=True,
            )
        if not isinstance(results, list) or len(results) != len(searches):
            fail('unavailable', 503)
        matches = []
        for result, (_, semantics) in zip(results, searches):
            if isinstance(result, BaseException):
                raise result
            match = Match.model_validate(result)
            if (match.semantics_revision != semantics or
                    any(getattr(match, key) != getattr(publication, key)
                        for key in ('occurrence_id', 'listing_id', 'watch_id', 'revision'))):
                fail('unavailable', 503)
            matches.append(match)
        return matches
    except ValueError:
        fail('unavailable', 503)
