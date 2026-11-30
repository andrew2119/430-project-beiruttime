"""Private versioned payout destinations in the Orders database."""

import asyncio
import hashlib
import json
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from bt_contracts.orders.journal.v3 import PayoutTransferBinding, VerifiedPayoutRecipient
from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import JSONResponse
from pydantic import Field, StrictBool, StrictInt

from service_app.orders_dependencies import principal
from service_app.orders_kernel import audit, decoded, lock_order
from service_app.request_body import command_body

router = APIRouter()
PATH = '/internal/v1/payout-recipients'


class Change(Contract):
    schema_version: Literal[1] = 1
    operation_id: UUID
    subject_id: UUID
    organization_id: UUID | None = None
    expected_revision: StrictInt = Field(ge=0, lt=2**31 - 1)
    method: Literal['whish', 'omt']
    reference: str = Field(pattern=r'^synthetic_[a-zA-Z0-9_-]{1,64}$')
    proof_id: UUID


def recipient_key(subject, organization):
    return uuid5(NAMESPACE_URL, f'orders/payout-recipient/{subject}/{organization or "personal"}')


async def latest(tx, recipient_id):
    return await tx.fetchrow(
        '''SELECT recipient_id AS id,owner_id,organization_id,revision,route,reference
           FROM l24_payout_recipient_versions WHERE recipient_id=$1 ORDER BY revision DESC LIMIT 1''',
        recipient_id,
    )


class JournalRecipients:
    """Runs only inside the authorized journal transaction holding the order lock."""

    async def read(self, name, schema, tx, *args, **kwargs):
        return await getattr(self, name)(tx, *args)

    async def scope(self, tx, context, order_id):
        order = await lock_order(tx, order_id)
        org = order['organization_id']
        if org != context.organization_id:
            raise PermissionError('payout_recipient_scope_changed')
        return org or order['seller_id'], org

    async def payout_recipient_current(self, tx, context, order_id, subject_id):
        owner, org = await self.scope(tx, context, order_id)
        if owner != subject_id:
            raise PermissionError('payout_recipient_scope_changed')
        key = recipient_key(owner, org)
        await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'payout-recipient:' + str(key))
        row = await latest(tx, key)
        return VerifiedPayoutRecipient.model_validate(dict(row)) if row is not None else None

    async def reserved_transfer_current(self, tx, context, order_id, transfer):
        owner, org = await self.scope(tx, context, order_id)
        if (transfer.recipient.owner_id, transfer.recipient.organization_id) != (owner, org):
            return False
        row = await tx.fetchrow(
            '''SELECT v.recipient_id AS id,v.owner_id,v.organization_id,v.revision,v.route,v.reference
               FROM l24_payout_recipient_transfers t
               JOIN l24_payout_recipient_versions v
                 ON (v.recipient_id,v.revision)=(t.recipient_id,t.recipient_revision)
               JOIN l13_money_operations m ON m.id=t.transfer_id
               WHERE t.transfer_id=$1 AND m.order_id=$2 AND m.kind='release' ''',
            transfer.transfer_id, order_id,
        )
        return row is not None and VerifiedPayoutRecipient.model_validate(dict(row)) == transfer.recipient

    async def bind_transfer(self, tx, context, order_id, transfer):
        if await self.reserved_transfer_current(tx, context, order_id, transfer):
            return transfer
        current = await self.payout_recipient_current(tx, context, order_id, transfer.recipient.owner_id)
        if current != transfer.recipient:
            raise PermissionError('payout_recipient_version_changed')
        inserted = await tx.fetchval(
            '''INSERT INTO l24_payout_recipient_transfers(transfer_id,recipient_id,recipient_revision)
               SELECT id,$3,$4 FROM l13_money_operations WHERE id=$1 AND order_id=$2 AND kind='release'
                 AND request->'destination'=$5::jsonb
               ON CONFLICT DO NOTHING RETURNING transfer_id''',
            transfer.transfer_id, order_id, current.id, current.revision, current.model_dump_json(),
        )
        if inserted is None:
            raise PermissionError('payout_transfer_binding_conflict')
        return transfer


def response(context, *, state='succeeded', revision=0, operation_id=None, expected_revision=None, **fields):
    return {'schema_version': 1, 'operation_id': str(operation_id) if operation_id else None,
            'watch_id': None, 'subject_id': str(context['subject_id']), 'actor_id': str(context['actor_id']),
            'organization_id': str(context['organization_id']) if context['organization_id'] else None,
            'expected_revision': expected_revision, 'state': state, 'revision': revision,
            'pending_reason': None, 'next_actor': None, 'next_review_at': None, 'synthetic': True, **fields}


async def authorize(source, tx, name, binding):
    if source is None:
        raise ConnectionError('payout_recipient_authority_unavailable')
    if await source.read(name, StrictBool, tx, binding, binding=binding) is not True:
        raise PermissionError('payout_recipient_access_denied')


async def run(request, actor, *, operation_id=None, change=None):
    actor = actor.actor
    org = actor.organization_id
    context = {'actor_id': actor.subject_id, 'subject_id': org or actor.subject_id, 'organization_id': org}
    if change is not None and (change.subject_id, change.organization_id) != (context['subject_id'], org):
        raise PublicError('payout_recipient_denied', 'Current recipient scope is required.', status=403)
    key = recipient_key(context['subject_id'], org)
    source = getattr(request.app.state, 'payout_recipient_identity', None)
    try:
        async with asyncio.timeout(3), unit_of_work(request.app.state.pool, lock_key='payout-recipient:' + str(key)) as tx:
            purpose = 'change' if change is not None else 'lookup' if operation_id is not None else 'read'
            await authorize(source, tx, 'payout_recipient_access', context | {'purpose': purpose})
            if operation_id is None:
                row = await latest(tx, key)
                await audit(tx, key, 'user:' + str(actor.subject_id), 'recipient-read',
                            'Current recipient scope', row['revision'] if row else 0)
                if row is None:
                    return response(context)
                return response(context, revision=row['revision'], recipient_version=row['revision'],
                                method=row['route'], reference=row['reference'])
            prior = await tx.fetchrow(
                '''SELECT request_digest,outcome FROM l24_payout_recipient_operations
                   WHERE operation_id=$1 AND recipient_id=$2 AND actor_id=$3''',
                operation_id, key, actor.subject_id,
            )
            digest = hashlib.sha256(change.model_dump_json().encode()).hexdigest() if change else None
            if prior is not None:
                if change and prior['request_digest'] != digest:
                    raise PublicError('operation_conflict', 'Use the original recipient request.', status=409)
                outcome = decoded(prior['outcome'])
                await audit(tx, key, 'user:' + str(actor.subject_id), 'recipient-operation-read',
                            'Exact recipient operation', outcome['revision'])
                return outcome
            if change is None:
                raise PublicError('operation_unknown', 'Recipient operation not found.', status=404)
            # A global operation cannot be claimed under a different subject or actor.
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                             'payout-recipient-operation:' + str(operation_id))
            if await tx.fetchval('SELECT 1 FROM l24_payout_recipient_operations WHERE operation_id=$1', operation_id):
                raise PublicError('operation_unknown', 'Recipient operation not found.', status=404)
            row = await latest(tx, key)
            revision = row['revision'] if row is not None else 0
            if revision != change.expected_revision:
                raise PublicError('stale_revision', 'Reload the current recipient.', status=409)
            await authorize(source, tx, 'verify_payout_recipient_change', context | {'change': change})
            inserted = await tx.fetchval(
                '''INSERT INTO l24_payout_recipient_versions(recipient_id,owner_id,organization_id,revision,route,reference,proof_id)
                   VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(proof_id) DO NOTHING RETURNING revision''',
                key, change.subject_id, org, revision + 1, change.method, change.reference, change.proof_id,
            )
            if inserted is None:
                raise PublicError('verification_required', 'A fresh recipient proof is required.', status=403)
            result = response(context, operation_id=operation_id, expected_revision=revision,
                              revision=inserted, recipient_version=inserted, method=change.method, reference=change.reference)
            await tx.execute('INSERT INTO l24_payout_recipient_operations VALUES($1,$2,$3,$4,$5::jsonb)',
                             operation_id, key, actor.subject_id, digest, json.dumps(result))
            await tx.execute('INSERT INTO l24_payout_recipient_outbox(operation_id,recipient_revision) VALUES($1,$2)',
                             operation_id, inserted)
            await audit(tx, key, 'user:' + str(actor.subject_id), 'recipient-changed', 'Verified destination', inserted)
            return result
    except PermissionError:
        raise PublicError('payout_recipient_denied', 'Current recipient scope is required.', status=403) from None
    except (TimeoutError, ConnectionError):
        raise PublicError('payout_recipient_unavailable', 'Retry the same recipient operation.', status=503) from None


@router.get(PATH)
async def current(request: Request, actor=Depends(principal)):
    return JSONResponse(await run(request, actor), headers={'Cache-Control': 'no-store'})


@router.get(PATH + '/operations/{operation_id}')
async def lookup(operation_id: UUID, request: Request, actor=Depends(principal)):
    return JSONResponse(await run(request, actor, operation_id=operation_id), headers={'Cache-Control': 'no-store'})


@router.post(PATH)
async def change(request: Request, actor=Depends(principal), idempotency_key: str = Header(default='')):
    body = await command_body(request, Change, limit=2048)
    if idempotency_key != str(body.operation_id):
        raise PublicError('operation_key_mismatch', 'Use the original recipient operation.', status=422)
    return JSONResponse(await run(request, actor, operation_id=body.operation_id, change=body),
                        headers={'Cache-Control': 'no-store'})
