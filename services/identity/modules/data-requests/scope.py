"""Fence private operations against current account and membership authority."""
import json
from uuid import UUID

from fastapi import HTTPException


async def organization_scope(tx, subject, selected):
    if selected is None:
        return None
    try:
        organization = UUID(str(selected))
    except ValueError:
        raise HTTPException(403) from None
    current = await tx.fetchval("""SELECT m.id FROM l02_memberships m
        JOIN l02_businesses b ON b.id=m.business_id
        JOIN identity_access_grants g ON g.subject_id=m.subject_id AND g.organization_id=b.id
        WHERE m.subject_id=$1 AND b.id=$2 AND m.state='active' AND b.state='active'
        AND g.revoked_at IS NULL LIMIT 1 FOR SHARE OF m,b,g""", subject, organization)
    if not current:
        raise HTTPException(403)
    return str(organization)


async def require_requester_access(tx, body):
    subject = UUID(body['subject_id'])
    if await tx.fetchval('SELECT status FROM identity_accounts WHERE id=$1', subject) != 'active':
        raise HTTPException(403)
    await organization_scope(tx, subject, body['organization_id'])


async def locked_operation(tx, operation, *, source_work=False, retention_release=False):
    """Lock the original scope before continuing an accepted operation."""
    subject = await tx.fetchval("""SELECT body::jsonb->>'subject_id'
        FROM identity_data_requests WHERE id=$1""", operation)
    if subject is None:
        raise HTTPException(404)
    account = await tx.fetchval('SELECT status FROM identity_accounts WHERE id=$1 FOR UPDATE', UUID(subject))
    raw = await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1 FOR UPDATE', operation)
    body = json.loads(raw)
    if account is None:
        raise HTTPException(403)
    if not (retention_release or (source_work and body['kind'] == 'delete')):
        if account != 'active':
            raise HTTPException(403)
        await organization_scope(tx, UUID(subject), body['organization_id'])
    return body
