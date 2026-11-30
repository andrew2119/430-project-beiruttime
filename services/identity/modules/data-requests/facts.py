"""Operation-bound live producer facts and bounded private byte representation."""
import base64
import json
from datetime import datetime, timedelta, timezone
from uuid import UUID

from bt_contracts_core.errors import PublicError

from .source import DETACHED_PHOTOS, LISTING_PHOTOS, LISTING_SOURCES, SOURCES, authority, source_scope
from .store import parse


PAGE_SIZE = 100
BYTE_LIMIT = 25 * 1024 * 1024

# Order tombstones first so a restore can apply removals before reading objects.
# The public source key stays stable when a listing photo moves to detached storage.
PAGE_KEYS = """
    SELECT * FROM (
        SELECT 0 AS kind, source, object_id, removed_at, source_revision
        FROM identity_data_tombstones
        WHERE subject_id=$1 AND organization_id IS NOT DISTINCT FROM $3::text
        UNION ALL
        SELECT 0, 'identity_l19_possession_photos', photo_id, removed_at, assignment_revision
        FROM identity_possession_tombstones WHERE subject_id=$1 AND $3::text IS NULL
        UNION ALL
        SELECT 1, 'identity_l19_possession_photos', id, NULL, NULL
        FROM identity_l19_possession_photos WHERE subject_id=$1 AND $3::text IS NULL
        UNION ALL
        SELECT 1, 'identity_private_evidence', id, NULL, NULL
        FROM identity_private_evidence WHERE subject_id=$1 AND $3::text IS NULL
        UNION ALL
        SELECT 1, 'l02_listing_reviews', photo_id, NULL, NULL FROM l02_listing_reviews
        WHERE binding->>'actor_id'=$2 AND binding->>'organization_id' IS NOT DISTINCT FROM $3::text
        AND photo IS NOT NULL
        UNION ALL
        SELECT 1, 'l02_listing_reviews', photo_id, NULL, NULL FROM identity_detached_listing_photos
        WHERE binding->>'actor_id'=$2 AND binding->>'organization_id' IS NOT DISTINCT FROM $3::text
    ) AS entries
    WHERE $4::int IS NULL OR (kind,source,object_id)>($4,$5::text,$6::uuid)
    ORDER BY kind,source,object_id LIMIT $7
"""

CONTEXT = {
    'identity_l19_possession_photos': 'listing_id,challenge_id,created_at',
    'identity_private_evidence': 'application_id,kind,created_at',
    LISTING_PHOTOS: 'listing_id,updated_at',
    DETACHED_PHOTOS: 'listing_id',
}


def page_position(after):
    if after is None:
        return None, None, None
    try:
        kind, source, object_id = after.split(':')
        if kind not in {'0', '1'} or source not in SOURCES or source == DETACHED_PHOTOS:
            raise ValueError
        return int(kind), source, UUID(object_id)
    except ValueError:
        raise PublicError('invalid', 'Invalid producer facts cursor.', status=422) from None


async def object_record(tx, source, object_id, subject, organization):
    key, content, owner = SOURCES[source]
    scope = source_scope(source, '$3')
    predicate = f'{key}=$1 AND {owner}=$2 AND {scope} AND {content} IS NOT NULL'
    owner_value = str(subject) if source in LISTING_SOURCES else subject
    return await tx.fetchrow(f"""SELECT {CONTEXT[source]},octet_length({content}) AS size,
        encode(sha256({content}),'hex') AS sha256 FROM {source} WHERE {predicate} FOR SHARE""",
        object_id, owner_value, organization)


async def current(tx, operation, subject, *, organization=None, include_bytes=False, after=None):
    position = page_position(after)
    row = await tx.fetchrow('SELECT scope,body FROM identity_data_requests WHERE id=$1 FOR SHARE', operation)
    if row is None or json.loads(row['scope']) != [str(subject), str(subject), organization]:
        raise PublicError('denied', 'Current request scope required.', status=403)
    body = json.loads(row['body'])
    account = await tx.fetchrow('SELECT id,status,access_revision FROM identity_accounts WHERE id=$1 FOR UPDATE', UUID(str(subject)))
    if not account or account['status'] != 'active' or body['kind'] != 'export':
        raise PublicError('denied', 'Current restore authority required.', status=403)
    byte_expiry = None
    if include_bytes:
        byte_expiry = min(
            parse(body['submitted_at']) + timedelta(hours=24),
            parse(body['export_expires_at'] or body['due_at']),
        )
        if datetime.now(timezone.utc) >= byte_expiry:
            raise PublicError('denied', 'Current producer byte authority required.', status=403)
    rows = await tx.fetch(PAGE_KEYS, account['id'], str(subject), organization, *position, PAGE_SIZE + 1)
    objects, tombstones = [], []
    total = 0
    consumed = 0
    for entry in rows[:PAGE_SIZE]:
        kind, source, object_id, removed_at, revision = entry.values()
        if kind == 0:
            tombstones.append(dict(source=source, object_id=str(object_id),
                                   removed_at=removed_at.isoformat(), source_revision=revision))
        else:
            storage = source
            record = await object_record(tx, storage, object_id, account['id'], organization)
            if record is None and source == LISTING_PHOTOS:
                storage = DETACHED_PHOTOS
                record = await object_record(tx, storage, object_id, account['id'], organization)
            if record is not None:
                item = {key: value.isoformat() if hasattr(value, 'isoformat') else str(value) if isinstance(value, UUID) else value
                        for key, value in record.items()}
                item.update(id=str(object_id), source=source, subject_id=str(subject))
                decision = await authority(tx, operation, storage, object_id, item['sha256'], body)
                item['retention'] = ({'authority': 'current', 'source_revision': decision['revision'],
                                      'expires_at': decision['expires_at'],
                                      'restore_allowed': (decision['decision'] == 'retain'
                                                          and decision.get('restore_allowed', True))}
                                     if decision else {'authority': 'unavailable', 'restore_allowed': False})
                if include_bytes and item['retention']['restore_allowed']:
                    if item['size'] > BYTE_LIMIT:
                        raise PublicError('limit', 'Producer object size exceeded.', status=409)
                    if total + item['size'] > BYTE_LIMIT:
                        break
                    key, column, _ = SOURCES[storage]
                    content = await tx.fetchval(f'SELECT {column} FROM {storage} WHERE {key}=$1', object_id)
                    item['content_base64'] = base64.b64encode(content).decode('ascii')
                    total += item['size']
                objects.append(item)
        consumed += 1
    next_cursor = None
    if consumed < len(rows):
        last = rows[consumed - 1]
        next_cursor = f"{last['kind']}:{last['source']}:{last['object_id']}"
    page = {'schema_version': 'data-request-producer.v1', 'operation_id': operation, 'subject_id': str(subject),
            'organization_id': organization, 'request_revision': body['revision'],
            'producer_bytes_expires_at': byte_expiry.isoformat() if byte_expiry is not None else None,
            'access_revision': account['access_revision'],
            'objects': objects,
            'tombstones': tombstones, 'next_cursor': next_cursor, 'domains': body['domains']}
    if organization is None:
        revocation = await tx.fetchrow('''SELECT count(*) FILTER (WHERE revoked_at IS NOT NULL) AS revoked,
            max(revoked_at) AS latest FROM identity_sessions WHERE subject_id=$1''', account['id'])
        page['revocation'] = {'revoked_sessions': revocation['revoked'],
                              'latest_at': revocation['latest'].isoformat() if revocation['latest'] else None}

    enforce_deadlines(page, datetime.now(timezone.utc))
    return page


def enforce_deadlines(page, now):
    """Deny expired pages and suppress objects whose source decision expired."""
    deadline = page['producer_bytes_expires_at']
    if deadline is not None and now >= datetime.fromisoformat(deadline):
        raise PublicError('denied', 'Current producer byte authority required.', status=403)
    for item in page['objects']:
        retention = item['retention']
        if retention['restore_allowed'] and now >= datetime.fromisoformat(retention['expires_at']):
            item.pop('content_base64', None)
            item['retention'] = {'authority': 'unavailable', 'restore_allowed': False}


async def deletion_facts(tx, operation, subject, organization, after):
    scope = json.dumps([str(subject), str(subject), organization])
    body = await tx.fetchval("""SELECT body FROM identity_data_requests
        WHERE id=$1 AND scope=$2 AND body::jsonb->>'kind'='delete' FOR SHARE""", operation, scope)
    if body is None:
        raise PublicError('denied', 'Current deletion request scope required.', status=403)
    body = json.loads(body)
    kind, source, object_id = page_position(after)
    if kind not in (None, 0):
        raise PublicError('invalid', 'Invalid deletion facts cursor.', status=422)
    rows = await tx.fetch("""SELECT source,object_id,removed_at,source_revision
        FROM identity_data_tombstones
        WHERE operation_id=$1 AND subject_id=$2 AND organization_id IS NOT DISTINCT FROM $3::text
          AND ($4::text IS NULL OR (source,object_id)>($4,$5::uuid))
        ORDER BY source,object_id LIMIT $6""", operation, subject, organization, source, object_id, PAGE_SIZE + 1)
    page = rows[:PAGE_SIZE]
    return {
        'schema_version': 'data-request-deletion-facts.v1',
        'operation_id': operation,
        'subject_id': str(subject),
        'organization_id': organization,
        'request_revision': body['revision'],
        'state': body['state'],
        'tombstones': [
            dict(source=row['source'], object_id=str(row['object_id']), removed_at=row['removed_at'].isoformat(),
                 source_revision=row['source_revision']) for row in page
        ],
        'next_cursor': f"0:{page[-1]['source']}:{page[-1]['object_id']}" if len(rows) > PAGE_SIZE else None,
    }


async def session_facts(tx, operation, subject, organization, session_ids):
    if organization is not None:
        raise PublicError('denied', 'Personal request scope required.', status=403)
    scope = json.dumps([str(subject), str(subject), None])
    revision = await tx.fetchval('''SELECT (body::jsonb->>'revision')::bigint
        FROM identity_data_requests WHERE id=$1 AND scope=$2 FOR SHARE''', operation, scope)
    if revision is None:
        raise PublicError('denied', 'Current request scope required.', status=403)
    rows = await tx.fetch("""SELECT id,revoked_at,expires_at<=clock_timestamp() AS expired
        FROM identity_sessions WHERE subject_id=$1 AND id=ANY($2::uuid[]) FOR SHARE""", subject, session_ids)
    sessions = {row['id']: row for row in rows}
    results = []
    for session_id in session_ids:
        row = sessions.get(session_id)
        revoked_at = row['revoked_at'] if row else None
        status = 'missing' if row is None else 'revoked' if revoked_at else 'expired' if row['expired'] else 'active'
        results.append({'session_id': str(session_id), 'status': status,
                        'revoked_at': revoked_at.isoformat() if revoked_at else None})
    return {'operation_id': operation, 'subject_id': str(subject), 'organization_id': organization,
            'request_revision': revision, 'sessions': results}
