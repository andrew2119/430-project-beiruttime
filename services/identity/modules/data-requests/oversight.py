"""Transfer request oversight when independent oversight is needed."""
import json
from uuid import UUID

from fastapi import Request
from pydantic import Field

from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from service_app.identity import live_actor, lock_accounts

from .restore_assignments import assigned


class Takeover(Contract):
    command_id: UUID
    expected_revision: int = Field(strict=True, ge=1, lt=2**53)
    reason: str = Field(min_length=10, max_length=500)


async def current_operator(tx, subject):
    return await tx.fetchval("""SELECT 1 FROM identity_access_grants g
        JOIN identity_accounts a ON a.id=g.subject_id
        WHERE g.subject_id=$1 AND a.status='active' AND g.organization_id IS NULL
        AND g.revoked_at IS NULL
        AND g.permissions && ARRAY['identity.membership.manage','identity.data-requests.oversight']
        LIMIT 1 FOR SHARE OF g""", subject)


async def take_over(operation_id: str, body: Takeover, request: Request):
    if len(body.reason.strip()) < 10:
        raise PublicError('invalid', 'Enter a reason for the oversight change.', status=422)
    async with unit_of_work(request.app.state.pool, lock_key='request-oversight:' + str(body.command_id)) as tx:
        account, _ = await live_actor(tx, request, lock=False)
        actor = account['id']
        original = await tx.fetchval('SELECT body FROM identity_data_requests WHERE id=$1', operation_id)
        if original is None:
            raise PublicError('denied', 'Current request oversight required.', status=403)
        initial = json.loads(original)
        subject = UUID(initial['subject_id'])
        outgoing = UUID(initial['responsible_operator_id'])
        await lock_accounts(tx, actor, subject, outgoing)
        await live_actor(tx, request, lock=True)
        if not await current_operator(tx, actor):
            raise PublicError('denied', 'Current request oversight required.', status=403)

        operation = json.loads(await tx.fetchval(
            'SELECT body FROM identity_data_requests WHERE id=$1 FOR UPDATE', operation_id))
        revision = body.expected_revision + 1
        previous = await tx.fetchrow("""SELECT operation_id,operator_id,revision,reason
            FROM identity_data_oversight_transfers WHERE command_id=$1""", body.command_id)
        if previous:
            if tuple(previous.values()) != (operation_id, actor, revision, body.reason):
                raise PublicError('conflict', 'Oversight command already used.', status=409)
            return {'revision': revision}
        if operation['revision'] != body.expected_revision or operation['responsible_operator_id'] != str(outgoing):
            raise PublicError('stale', 'Refresh the current request.', status=409)
        self_overseen_deletion = operation['kind'] == 'delete' and outgoing == subject
        if not self_overseen_deletion and await current_operator(tx, outgoing):
            raise PublicError('conflict', 'The assigned operator still has oversight authority.', status=409)
        if ((actor == subject and (operation['kind'] == 'export' or self_overseen_deletion))
                or await assigned(tx, operation_id, subject, actor, operation['organization_id'])):
            raise PublicError('denied', 'Independent request oversight required.', status=403)

        operation.update(responsible_operator_id=str(actor), revision=revision)
        await tx.execute('UPDATE identity_data_requests SET body=$2 WHERE id=$1', operation_id, json.dumps(operation))
        await tx.execute("""INSERT INTO identity_data_oversight_transfers
            (command_id,operation_id,previous_operator_id,operator_id,revision,reason)
            VALUES($1,$2,$3,$4,$5,$6)""", body.command_id, operation_id, outgoing, actor, revision, body.reason)
        await tx.execute("""INSERT INTO identity_security_audit
            (id,actor_id,resource_id,action,outcome,request_id)
            VALUES(gen_random_uuid(),$1,$2,'data-request.oversight.transfer','accepted',$3)""",
            actor, subject, request.state.request_id)
        return {'revision': revision}
