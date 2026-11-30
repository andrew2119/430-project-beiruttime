"""Source-authorized, operation-bound private byte removal."""
import hashlib
import json
from datetime import datetime, timezone
from uuid import UUID

from fastapi import HTTPException

from .live_retention import decision as live_decision, deletion_due, subject_has_hold, subject_has_source_hold
from .scope import require_requester_access

LISTING_PHOTOS = 'l02_listing_reviews'
DETACHED_PHOTOS = 'identity_detached_listing_photos'
LISTING_SOURCES = {LISTING_PHOTOS, DETACHED_PHOTOS}

SOURCES = {
    'identity_l19_possession_photos': ('id', 'content', 'subject_id'),
    'identity_private_evidence': ('id', 'content', 'subject_id'),
    LISTING_PHOTOS: ('photo_id', 'photo', "binding->>'actor_id'"),
    DETACHED_PHOTOS: ('photo_id', 'photo', "binding->>'actor_id'"),
}


def producer_source(source):
    return LISTING_PHOTOS if source in LISTING_SOURCES else source


async def authorize(tx, event):
    """Only the authenticated owning service can admit a bounded source decision."""
    data = event.data
    required = {'operation_id', 'source', 'object_id', 'subject_id', 'revision',
                'sha256', 'decision', 'expires_at'}
    if (set(data) != required or not isinstance(data['source'], str) or data['source'] not in SOURCES or data['source'] == DETACHED_PHOTOS
            or type(data['revision']) is not int or not 1 <= data['revision'] < 2**53
            or data['decision'] not in ('remove', 'retain')):
        raise HTTPException(409)
    try:
        expiry = datetime.fromisoformat(data['expires_at'].replace('Z', '+00:00'))
        now = datetime.now(timezone.utc)
        if not 0 < (expiry - now).total_seconds() <= 120:
            raise ValueError
        subject, object_id = UUID(data['subject_id']), UUID(data['object_id'])
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(409) from None
    record = await tx.fetchrow('SELECT scope,body FROM identity_data_requests WHERE id=$1 FOR UPDATE', data['operation_id'])
    body = json.loads(record['body']) if record else None
    if body is None or body['subject_id'] != str(subject):
        raise HTTPException(403)
    old = await tx.fetchrow('''SELECT body FROM identity_data_source_authority
        WHERE operation_id=$1 AND source=$2 AND object_id=$3 FOR UPDATE''',
        data['operation_id'], data['source'], object_id)
    previous = json.loads(old['body']) if old else None
    if previous:
        if previous == data:
            return
        if previous['revision'] >= data['revision']:
            raise HTTPException(409)
    closes_hold = (data['decision'] == 'remove' and previous
                   and previous['decision'] == 'retain' and previous['sha256'] == data['sha256'])
    # A source may release its own durable hold after the requester loses access.
    if body['kind'] == 'export' and data['decision'] == 'remove' and not closes_hold:
        await require_requester_access(tx, body)
    content = await lock_object(tx, data['source'], object_id, subject, body['organization_id'])
    if content is None and data['source'] == LISTING_PHOTOS:
        content = await lock_object(tx, DETACHED_PHOTOS, object_id, subject, body['organization_id'])
    if content is None or hashlib.sha256(bytes(content)).hexdigest() != data['sha256']:
        raise HTTPException(409)
    admitted = await tx.fetchval('''INSERT INTO identity_data_source_authority(operation_id,source,object_id,body,settled_at)
        SELECT $1,$2,$3,$4,CASE WHEN $5 THEN clock_timestamp() END
        WHERE $6::timestamptz>clock_timestamp()
        ON CONFLICT(operation_id,source,object_id) DO UPDATE
        SET body=excluded.body,settled_at=excluded.settled_at
        WHERE $6::timestamptz>clock_timestamp() RETURNING 1''',
        data['operation_id'], data['source'], object_id, json.dumps(data), data['decision'] == 'remove', expiry)
    if admitted is None:
        raise HTTPException(409)
    if closes_hold:
        # Include the originating request if it is itself a pending deletion.
        await tx.execute("""SELECT identity_extend_scoped_deletions(
            $1,'',clock_timestamp()+interval '720 hours')""", record['scope'])


async def authority(tx, operation, source, object_id, digest, body):
    removed = await tx.fetchval('''SELECT EXISTS (
        SELECT 1 FROM identity_data_tombstones WHERE source=$1 AND object_id=$2
        UNION ALL
        SELECT 1 FROM identity_possession_tombstones
        WHERE $1='identity_l19_possession_photos' AND photo_id=$2
    )''', producer_source(source), object_id)
    if removed:
        return None
    raw = await tx.fetchval('''SELECT body FROM identity_data_source_authority
        WHERE operation_id=$1 AND source=$2 AND object_id=$3''', operation, producer_source(source), object_id)
    live = await live_decision(tx, body['subject_id'], source, object_id)
    if live and live['decision'] == 'remove':
        hold_check = subject_has_source_hold if body.get('kind') == 'delete' else subject_has_hold
        if await hold_check(tx, body['subject_id'], body['organization_id']):
            return {**live, 'decision': 'retain', 'restore_allowed': False}
        hold_expiry = await tx.fetchval("""SELECT max((body::jsonb->>'expires_at')::timestamptz)
            FROM identity_data_source_authority WHERE source=$1 AND object_id=$2
            AND body::jsonb->>'sha256'=$3 AND body::jsonb->>'decision'='retain'""",
            producer_source(source), object_id, digest)
        if hold_expiry is not None:
            if hold_expiry <= datetime.now(timezone.utc):
                return None
            return {**live, 'decision': 'retain', 'restore_allowed': False, 'expires_at': min(
                hold_expiry, datetime.fromisoformat(live['expires_at'])).isoformat()}
    if source == 'identity_l19_possession_photos':
        return live
    if raw:
        facts = json.loads(raw)
        if (facts['sha256'] == digest and
                datetime.now(timezone.utc) < datetime.fromisoformat(facts['expires_at'].replace('Z', '+00:00'))):
            if facts['decision'] == 'retain' and live and live['decision'] == 'retain':
                return {**facts, 'expires_at': min(
                    datetime.fromisoformat(facts['expires_at']),
                    datetime.fromisoformat(live['expires_at'])).isoformat()}
            if (facts['decision'] == 'remove' and live and live['decision'] == 'remove'
                    and deletion_due(body, datetime.now(timezone.utc))):
                return facts
    if live and live['decision'] == 'remove' and not deletion_due(body, datetime.now(timezone.utc)):
        return None
    return live


def source_scope(source, parameter):
    return (f"binding->>'organization_id' IS NOT DISTINCT FROM {parameter}::text"
            if source in LISTING_SOURCES else f'{parameter}::text IS NULL')


async def lock_object(tx, source, object_id, subject, organization):
    key, column, owner = SOURCES[source]
    owner_value = str(subject) if source in LISTING_SOURCES else UUID(str(subject))
    scope = source_scope(source, '$3')
    return await tx.fetchval(f'SELECT {column} FROM {source} WHERE {key}=$1 AND {owner}=$2 AND {scope} FOR UPDATE',
                             object_id, owner_value, organization)


async def has_object_hold(tx, source, object_id, digest):
    return await tx.fetchval('SELECT identity_data_object_has_hold($1,$2,$3)',
                             producer_source(source), object_id, digest)


async def remove_object(tx, source, object_id, subject, organization, revision, operation=None):
    key, column, _ = SOURCES[source]
    await tx.execute('''INSERT INTO identity_data_tombstones
        (source,object_id,subject_id,organization_id,operation_id,removed_at,source_revision)
        VALUES($1,$2,$3,$4,$5,now(),$6) ON CONFLICT(source,object_id) DO NOTHING''',
        producer_source(source), object_id, UUID(str(subject)), organization, operation, revision)
    if source == LISTING_PHOTOS:
        await tx.execute(f'UPDATE {source} SET {column}=NULL WHERE {key}=$1', object_id)
    else:
        await tx.execute(f'DELETE FROM {source} WHERE {key}=$1', object_id)


async def remove(tx, operation, subject):
    """Lock source bytes, check fresh decisions, then acknowledge removal atomically."""
    body = json.loads(await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1 FOR UPDATE', operation))
    organization = body['organization_id']
    if (body.get('_identity_removal') == 'settled'
            or not deletion_due(body, datetime.now(timezone.utc))
            or await subject_has_source_hold(tx, subject, organization)):
        return False
    pending = False
    for source, (key, column, owner) in SOURCES.items():
        owner_value = str(subject) if source in LISTING_SOURCES else UUID(str(subject))
        scope = source_scope(source, '$2')
        predicate = f'{owner}=$1 AND {scope} AND {column} IS NOT NULL'
        after = await tx.fetchval(
            'SELECT after_id FROM identity_data_removal_cursors WHERE operation_id=$1 AND source=$2',
            operation, source)
        rows = await tx.fetch(f'''SELECT {key} AS id,encode(sha256({column}),'hex') AS digest
            FROM {source} WHERE {predicate} AND ($3::uuid IS NULL OR {key}>$3)
            ORDER BY {key} LIMIT 20 FOR UPDATE''', owner_value, organization, after)
        for row in rows:
            facts = await authority(tx, operation, source, row['id'], row['digest'], body)
            if (facts and facts['decision'] == 'remove'
                    and not await has_object_hold(tx, source, row['id'], row['digest'])):
                await remove_object(tx, source, row['id'], subject, organization, facts['revision'], operation)
        remaining = await tx.fetchval(
            f'SELECT EXISTS(SELECT 1 FROM {source} WHERE {predicate})', owner_value, organization)
        if remaining and len(rows) == 20:
            await tx.execute('''INSERT INTO identity_data_removal_cursors(operation_id,source,after_id)
                VALUES($1,$2,$3) ON CONFLICT(operation_id,source) DO UPDATE SET after_id=excluded.after_id''',
                operation, source, rows[-1]['id'])
        else:
            await tx.execute('DELETE FROM identity_data_removal_cursors WHERE operation_id=$1 AND source=$2',
                             operation, source)
        pending = pending or remaining
    return not pending
