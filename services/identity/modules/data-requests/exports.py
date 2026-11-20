"""Private bounded export parts, assembly and acknowledged byte cleanup."""
import base64
import hashlib
import json
from datetime import datetime, timezone

from fastapi import HTTPException

from .policy import DOMAINS, stamp
from .postgres import invoke
from .store import parse

LIMIT = 25 * 1024 * 1024
ENCODED_LIMIT = 4 * ((LIMIT + 2) // 3) + 4096


async def admit(tx, operation, domain, content, revision):
    if domain not in DOMAINS or not isinstance(content, bytes) or not 0 < len(content) <= LIMIT:
        raise HTTPException(409)
    if type(revision) is not int:
        raise HTTPException(409)
    request = await tx.fetchrow("""SELECT body::jsonb->>'kind' AS kind,
        body::jsonb->>'export_expires_at' AS expiry,
        (body::jsonb->>'due_at')::timestamptz AS deadline FROM identity_data_requests WHERE id=$1 FOR UPDATE""", operation)
    if not request or request['kind'] != 'export' or request['expiry'] is not None or datetime.now(timezone.utc) >= request['deadline']:
        raise HTTPException(409)
    await cleanup_parts(tx, operation)
    expired = await tx.fetchval('''SELECT 1 FROM identity_data_part_removals
        WHERE operation_id=$1 LIMIT 1''', operation)
    if expired:
        raise HTTPException(409)
    old = await tx.fetchrow('''SELECT sha256,command_revision FROM identity_data_export_parts
        WHERE operation_id=$1 AND domain=$2''', operation, domain)
    digest = hashlib.sha256(content).hexdigest()
    if old:
        if old['sha256'] != digest or old['command_revision'] != revision:
            raise HTTPException(409)
        return
    command = await tx.fetchval('''SELECT command_revision FROM identity_data_outbox
        WHERE operation=$1 AND domain=$2''', operation, domain)
    if command != revision:
        raise HTTPException(409)
    staged_size = await tx.fetchval('''SELECT coalesce(sum(octet_length(content)),0)
        FROM identity_data_export_parts WHERE operation_id=$1''', operation)
    if staged_size + len(content) > LIMIT:
        raise HTTPException(409)
    await tx.execute('''INSERT INTO identity_data_export_parts(operation_id,domain,content,sha256,command_revision,expires_at) VALUES($1,$2,$3,$4,$5,$6)''',
                     operation, domain, content, digest, revision, request['deadline'])


def encode(operation, parts):
    return json.dumps({'schema_version': 'data-request-export.v1', 'operation_id': operation, 'parts': parts}, separators=(',', ':')).encode()


IDENTITY_EXPORT_VERSION = 'identity-self-service-export.v2'
PROFILE_FIELDS = {'email', 'display_name', 'verified_email', 'verified_phone'}
MEMBERSHIP_FIELDS = {'id', 'organization_id', 'organization_name', 'organization_kind',
                     'state', 'revision', 'capabilities', 'qualifications'}


async def identity_export(tx, subject, organization):
    """Export allowlisted first-party fields in the original request scope."""
    profile = membership = None
    if organization is None:
        account = await tx.fetchrow("""SELECT email,display_name FROM identity_accounts
            WHERE id=$1::text::uuid FOR SHARE""", subject)
        if account is None:
            raise HTTPException(409, 'Private export data is unavailable.')
        contact = await tx.fetchrow("""SELECT
            CASE WHEN email_verified_at IS NOT NULL THEN email END AS verified_email,
            CASE WHEN phone_verified_at IS NOT NULL THEN phone END AS verified_phone
            FROM l02_contacts WHERE subject_id=$1::text::uuid FOR SHARE""", subject)
        profile = {**dict(account), 'verified_email': None, 'verified_phone': None}
        if contact:
            profile.update(dict(contact))
    else:
        row = await tx.fetchrow("""SELECT m.id::text,b.id::text AS organization_id,
            b.public_name AS organization_name,b.kind AS organization_kind,
            m.state,m.revision,m.capabilities,m.qualifications
            FROM l02_memberships m JOIN l02_businesses b ON b.id=m.business_id
            WHERE m.subject_id=$1::text::uuid AND b.id=$2::text::uuid
            AND m.state='active' AND b.state='active' FOR SHARE OF m,b""", subject, organization)
        if row is None:
            raise HTTPException(409, 'Private export data is unavailable.')
        membership = dict(row)
    return json.dumps({'schema_version': IDENTITY_EXPORT_VERSION, 'profile': profile,
                       'membership': membership, 'private_evidence': 'redacted'}, separators=(',', ':')).encode()


def redacted_identity_part(part, organization):
    if (not isinstance(part, dict)
            or set(part) != {'schema_version', 'profile', 'membership', 'private_evidence'}
            or part['schema_version'] != IDENTITY_EXPORT_VERSION
            or part['private_evidence'] != 'redacted'):
        return False
    profile, membership = part['profile'], part['membership']
    if organization is None:
        return (membership is None and isinstance(profile, dict) and set(profile) == PROFILE_FIELDS
                and all(isinstance(profile[key], str) for key in ('email', 'display_name'))
                and all(profile[key] is None or isinstance(profile[key], str)
                        for key in ('verified_email', 'verified_phone')))
    return (profile is None and isinstance(membership, dict) and set(membership) == MEMBERSHIP_FIELDS
            and membership['organization_id'] == organization and membership['state'] == 'active'
            and type(membership['revision']) is int
            and all(isinstance(membership[key], str) for key in ('id', 'organization_name', 'organization_kind'))
            and all(isinstance(membership[key], list) and all(isinstance(value, str) for value in membership[key])
                    for key in ('capabilities', 'qualifications')))


def verify_attachment(operation, content, expected_size, organization=None):
    try:
        if len(content) > ENCODED_LIMIT:
            raise ValueError
        attachment = json.loads(content)
        if attachment['operation_id'] != operation or attachment.get('schema_version') != 'data-request-export.v1':
            raise ValueError
        parts = attachment['parts']
        if len(parts) != len(DOMAINS) or {part['domain'] for part in parts} != set(DOMAINS):
            raise ValueError
        size = 0
        for part in parts:
            decoded = base64.b64decode(part['content_base64'], validate=True)
            if (hashlib.sha256(decoded).hexdigest() != part['sha256']
                    or (part['domain'] == 'identity' and not redacted_identity_part(json.loads(decoded), organization))):
                raise ValueError
            size += len(decoded)
        if not 0 < size <= LIMIT or size != expected_size:
            raise ValueError
    except (AttributeError, KeyError, TypeError, ValueError):
        raise HTTPException(409, 'Private export is unavailable. Submit a new export request.') from None


async def assemble(tx, body):
    operation = body['operation_id']
    await cleanup_parts(tx, operation)
    if body['kind'] != 'export' or body['export_expires_at'] is not None:
        return
    if len(body['domains']) != len(DOMAINS) or any(r['state'] != 'exported' for r in body['domains'].values()):
        return
    rows = await tx.fetch('''SELECT domain,content FROM identity_data_export_parts
        WHERE operation_id=$1 ORDER BY domain''', operation)
    if {r['domain'] for r in rows} != set(DOMAINS):
        return
    parts = []
    size = 0
    for row in rows:
        content = bytes(row['content'])
        if row['domain'] == 'identity':
            part = json.loads(content)
            if isinstance(part, dict) and part.get('schema_version') == 'identity-self-service-export.v1':
                content = await identity_export(tx, body['subject_id'], body['organization_id'])
                part = json.loads(content)
            if not redacted_identity_part(part, body['organization_id']):
                raise HTTPException(409, 'Private export data is unavailable.')
        size += len(content)
        parts.append({'domain': row['domain'], 'sha256': hashlib.sha256(content).hexdigest(),
                      'content_base64': base64.b64encode(content).decode('ascii')})
    content = encode(operation, parts)
    if size > LIMIT or len(content) > ENCODED_LIMIT:
        raise HTTPException(409)
    if datetime.now(timezone.utc) >= parse(body['due_at']):
        return
    await tx.execute('INSERT INTO identity_data_exports(operation_id,content) VALUES($1,$2)', operation, content)
    await invoke(tx, 'assemble', [operation, body['actor_id'], body['subject_id'], body['organization_id'],
                 body['revision'], [{'ref': 'assembled-export', 'size': size}], datetime.now(timezone.utc)],
                 operator=body['responsible_operator_id'])
    await tx.execute('DELETE FROM identity_data_export_parts WHERE operation_id=$1', operation)


async def cleanup(tx, body):
    now = datetime.now(timezone.utc)
    scope = [body['operation_id'], body['actor_id'], body['subject_id'], body['organization_id']]
    refs = await invoke(tx, 'expired_files', [*scope, now], operator=body['responsible_operator_id'])
    if not refs:
        return
    await tx.execute('UPDATE identity_data_exports SET content=NULL,removed_at=$2 WHERE operation_id=$1', scope[0], now)
    await tx.execute('DELETE FROM identity_data_export_parts WHERE operation_id=$1', scope[0])
    for ref in refs:
        await invoke(tx, 'remove_file_ack', [*scope, ref['ref'], True, now], operator=body['responsible_operator_id'])


async def cleanup_parts(tx, operation, *, invalidate=False):
    """Expire an incomplete assembly atomically, preserving byte-free receipts."""
    await tx.fetchrow('SELECT id FROM identity_data_requests WHERE id=$1 FOR UPDATE', operation)
    expired = await tx.fetchval("""SELECT 1 FROM identity_data_export_parts
        WHERE operation_id=$1 AND expires_at<=clock_timestamp() LIMIT 1""", operation)
    if not expired and not invalidate:
        return
    await tx.execute("""INSERT INTO identity_data_part_removals
        (operation_id,domain,sha256,command_revision,removed_at)
        SELECT operation_id,domain,sha256,command_revision,now()
        FROM identity_data_export_parts WHERE operation_id=$1
        ON CONFLICT(operation_id,domain) DO NOTHING""", operation)
    await tx.execute('DELETE FROM identity_data_export_parts WHERE operation_id=$1', operation)


async def invalidate_personal_exports(tx, subject):
    """Retire pre-redaction personal exports under the subject account lock."""
    now = datetime.now(timezone.utc)
    rows = await tx.fetch("""SELECT id,body FROM identity_data_requests
        WHERE scope=$1 AND body::jsonb->>'kind'='export'
        ORDER BY id FOR UPDATE""", json.dumps([str(subject), str(subject), None]))
    for row in rows:
        body = json.loads(row['body'])
        expiry = body['export_expires_at']
        if expiry is None or parse(expiry) > now:
            body['export_expires_at'] = stamp(now)
            body['revision'] += 1
            await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1',
                             row['id'], json.dumps(body))
        await cleanup(tx, body)
        await cleanup_parts(tx, row['id'], invalidate=True)
