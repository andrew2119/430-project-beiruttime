"""Manage independent access to producer facts for a single request."""
import json
from uuid import UUID

from fastapi import Request
from pydantic import Field

from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from service_app.identity import live_actor, lock_accounts

from .scope import organization_scope


class RestoreAssignment(Contract):
    command_id: UUID
    reader_id: UUID
    expected_revision: int = Field(strict=True, ge=0, lt=2**53)
    reason: str = Field(min_length=10, max_length=500)
    revoke: bool = Field(default=False, strict=True)


async def assigned(tx, operation, subject, reader, organization):
    return await tx.fetchval("""SELECT 1
        FROM (
            SELECT grant_id FROM identity_data_restore_assignments
            WHERE operation_id=$1 AND subject_id=$2 AND reader_id=$3
            AND organization_id IS NOT DISTINCT FROM $4::text::uuid
            ORDER BY revision DESC LIMIT 1
        ) assignment JOIN identity_access_grants g ON g.id=assignment.grant_id
        WHERE g.subject_id=$3 AND g.organization_id IS NULL AND g.revoked_at IS NULL
        AND 'identity.data-requests.restore'=ANY(g.permissions) FOR SHARE OF g""",
        operation, subject, reader, organization)


async def change_assignment(operation_id: str, body: RestoreAssignment, request: Request):
    reason = body.reason
    if len(reason.strip()) < 10:
        raise PublicError('invalid', 'Enter a reason for the assignment change.', status=422)
    async with unit_of_work(request.app.state.pool, lock_key='restore-assignment:' + str(body.command_id)) as tx:
        account, _ = await live_actor(tx, request)
        administrator = account['id']
        subject_id = await tx.fetchval("""SELECT body::jsonb->>'subject_id'
            FROM identity_data_requests WHERE id=$1""", operation_id)
        if subject_id is None:
            raise PublicError('denied', 'Independent request oversight required.', status=403)
        subject = UUID(subject_id)
        if len({administrator, subject, body.reader_id}) != 3:
            raise PublicError('denied', 'Independent request oversight required.', status=403)
        await lock_accounts(tx, administrator, subject, body.reader_id)
        await live_actor(tx, request, lock=True)
        operation = json.loads(await tx.fetchval(
            'SELECT body FROM identity_data_requests WHERE id=$1 FOR UPDATE', operation_id))
        permitted = await tx.fetchval("""SELECT 1 FROM identity_access_grants
            WHERE subject_id=$1 AND organization_id IS NULL AND revoked_at IS NULL
            AND permissions && ARRAY['identity.membership.manage','identity.data-requests.oversight'] LIMIT 1 FOR SHARE""", administrator)
        if not permitted or operation['responsible_operator_id'] != str(administrator):
            raise PublicError('denied', 'Independent request oversight required.', status=403)

        revision = body.expected_revision + 1
        previous = await tx.fetchrow("""SELECT operation_id,reader_id,administrator_id,revision,reason,
            grant_id IS NULL AS revoked FROM identity_data_restore_assignments WHERE command_id=$1""",
            body.command_id)
        if previous:
            if tuple(previous.values()) != (operation_id, body.reader_id, administrator, revision, reason, body.revoke):
                raise PublicError('conflict', 'Assignment command already used.', status=409)
            return {'revision': revision}

        current = await tx.fetchval("""SELECT max(revision) FROM identity_data_restore_assignments
            WHERE operation_id=$1 AND reader_id=$2""", operation_id, body.reader_id)
        if (current or 0) != body.expected_revision or (body.revoke and current is None):
            raise PublicError('stale', 'Refresh the restore assignment.', status=409)

        organization = operation['organization_id']
        grant = None
        if not body.revoke:
            grant = await assignment_grant(tx, operation, subject, body.reader_id, organization)
        await tx.execute("""INSERT INTO identity_data_restore_assignments
            (command_id,operation_id,subject_id,organization_id,reader_id,administrator_id,grant_id,revision,reason)
            VALUES($1,$2,$3,$4::text::uuid,$5,$6,$7,$8,$9)""", body.command_id, operation_id, subject,
            organization, body.reader_id, administrator, grant, revision, reason)
        return {'revision': revision}


async def assignment_grant(tx, operation, subject, reader, organization):
    export = operation['kind'] == 'export'
    participants = [subject, reader] if export else [reader]
    active = await tx.fetchval("SELECT count(*) FROM identity_accounts WHERE id=ANY($1) AND status='active'",
                               participants)
    grant = await tx.fetchval("""SELECT id FROM identity_access_grants
        WHERE subject_id=$1 AND organization_id IS NULL AND revoked_at IS NULL
        AND 'identity.data-requests.restore'=ANY(permissions) ORDER BY id LIMIT 1 FOR SHARE""", reader)
    if active != len(participants) or grant is None:
        raise PublicError('denied', 'Current recipient authority required.', status=403)
    if export:
        await organization_scope(tx, subject, organization)
    await organization_scope(tx, reader, organization)
    return grant
