"""The signed-in seller's payout recipient: read it, change it, and look up a change.

A private seller reaches only their own recipient. A business has one recipient of its own, reached by a
member who selected that business and holds its owner permission.

A change is saved only after identity's two-factor module consumes a single-use proof for it. Identity
issues that proof after the current password and a fresh authenticator or recovery code, bound to the
person, their session, this exact change and the recipient revision it replaces; orders consumes it once,
signed with its service key, before the new version is written. A change without such a proof is refused.
Staff without the owner permission are refused, and a business recipient cannot be a bank account,
because the payment journal pays no bank route.
"""
import asyncio
import hashlib
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Literal
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt, ValidationError
from bt_bulkheads import Unavailable
from bt_contracts_core.errors import AccessDenied
from bt_runtime.principal import require_scope
from service_app.orders_dependencies import clients, delivery_headers, principal

from .adapter import envelope
from .service import Service

router = APIRouter(tags=['payout-recipients-v1'])
BUDGET_SECONDS = 2
MAX_BODY_BYTES = 2048
CONSUME = '/internal/v1/two-factor/consume'
OWNER = 'business.staff.manage'
STORE_ERRORS = (
    asyncpg.PostgresConnectionError, asyncpg.InterfaceError, asyncpg.LockNotAvailableError,
    asyncpg.QueryCanceledError, asyncpg.DeadlockDetectedError, asyncpg.SerializationError,
    asyncpg.TooManyConnectionsError, asyncpg.CannotConnectNowError, OSError,
)


class Change(BaseModel):
    """packages/contracts-orders/payout-recipients/v1.py Change, field for field.

    That contract is not packaged into the service image, so the module keeps its own copy;
    tests/lanes/L13/O09/test_recipient_change.py proves the two schemas stay equal.
    """
    model_config = ConfigDict(extra='forbid', frozen=True)
    schema_version: Literal[1] = 1
    operation_id: UUID
    subject_id: UUID
    organization_id: UUID | None = None
    expected_revision: StrictInt = Field(ge=0)
    method: Literal['bank', 'whish', 'omt']
    reference: str = Field(pattern=r'^synthetic_[a-zA-Z0-9_-]{1,64}$')
    proof_id: str = Field(pattern=r'^[A-Za-z0-9_-]{16,80}$')


def record_id(change):
    """The exact change a proof is bound to. The page computes the same value before asking for the code."""
    text = '\n'.join(('payout-recipient.v1', str(change.operation_id), str(change.subject_id),
                      str(change.organization_id) if change.organization_id else '-', change.method, change.reference))
    return hashlib.sha256(text.encode()).hexdigest()


def request_digest(change):
    # A retry of the same operation may come without its spent proof; everything else must match.
    return hashlib.sha256(change.model_dump_json(exclude={'proof_id'}).encode()).hexdigest()


def allowed(current, request):
    # A buyer role alone grants no access. Without a selected business only a private seller's own personal
    # recipient is served; with one, only that business's recipient and only to its owner.
    organization = current.actor.organization_id
    if organization is None:
        return 'private_seller' in current.roles and 'organization_id' not in request.query_params
    if request.query_params.get('organization_id', '').lower() != str(organization):
        return False
    try:
        require_scope(current, OWNER, organization)
    except AccessDenied:
        return False
    return True


def recipient_scope(service, subject, organization):
    # A business recipient belongs to the business, whichever owner saved it.
    return '-:' + str(organization) if organization else service.scope(subject, None)


async def read(pool, actor, scope, permitted):
    async with asyncio.timeout(BUDGET_SECONDS):
        async with pool.acquire() as connection, connection.transaction():
            await connection.execute(
                'INSERT INTO l13_payout_recipient_audit (actor, scope, decision) VALUES ($1, $2, $3)',
                actor, scope, 'read' if permitted else 'access_denied')
            if not permitted:
                return {'state': 'denied', 'code': 'access_denied'}
            row = await connection.fetchrow(
                'SELECT revision, body FROM l13_payout_recipient_versions WHERE scope = $1 '
                'ORDER BY revision DESC LIMIT 1', scope)
            if row is None:
                return {'revision': 0}
            body = json.loads(row['body'])
            # Only the recipient method and its reference leave the service; nothing else stored is shown.
            return {'revision': row['revision'], **{key: body[key] for key in ('method', 'reference') if key in body}}


def saved(row):
    """The receipt of a saved change, rebuilt from its immutable version."""
    body = json.loads(row['body'])
    return {'state': 'succeeded', 'expected_revision': body['expected_revision'], 'revision': row['revision'],
            'recipient_version': row['revision'], 'method': body['method'], 'reference': body['reference']}


async def decide(pool, actor, scope, decision):
    async with asyncio.timeout(BUDGET_SECONDS):
        await pool.execute('INSERT INTO l13_payout_recipient_audit (actor, scope, decision) VALUES ($1, $2, $3)',
                           actor, scope, decision)


async def prior(pool, scope, operation_id):
    """The saved version for this operation, if any, and the current revision."""
    async with asyncio.timeout(BUDGET_SECONDS):
        async with pool.acquire() as connection:
            # One statement, so a save that lands in between cannot show its revision without its version.
            found = await connection.fetchrow(
                'SELECT head.current, saved.revision, saved.body '
                'FROM (SELECT coalesce(max(revision), 0) AS current FROM l13_payout_recipient_versions WHERE scope = $1) head '
                'LEFT JOIN l13_payout_recipient_versions saved '
                "ON saved.scope = $1 AND saved.body->>'operation_id' = $2", scope, str(operation_id))
    return (found if found['revision'] is not None else None), found['current']


async def consumed(request, change):
    """Spend the change's proof at identity once; None when it was accepted, otherwise the refusal or wait."""
    try:
        signed = delivery_headers('identity')['Authorization']
    except RuntimeError:
        return 'authority_unavailable'
    spent = {'operation_id': 'recipient-' + str(change.operation_id), 'record_id': record_id(change),
             'record_revision': change.expected_revision, 'proof_id': change.proof_id}
    if change.organization_id:
        spent['organization_id'] = str(change.organization_id)
    response = await clients(request.app)['identity'].request('POST', CONSUME, headers={
        'Authorization': request.headers['Authorization'], 'X-Service-Authorization': signed,
        'X-Request-ID': request.state.request_id,
    }, json=spent)
    if isinstance(response, Unavailable):
        return 'try_later' if response.status_code == 429 else 'authority_unavailable'
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code != 200:
        return 'verification_required'
    try:
        accepted = response.json().get('state') == 'consumed'
    except (ValueError, AttributeError):
        accepted = False
    return None if accepted else 'authority_unavailable'


async def save(pool, actor, scope, change, revision):
    body = json.dumps({'method': change.method, 'reference': change.reference, 'synthetic': True,
                       'operation_id': str(change.operation_id), 'expected_revision': change.expected_revision,
                       'request': request_digest(change)})
    async with asyncio.timeout(BUDGET_SECONDS):
        async with pool.acquire() as connection, connection.transaction():
            row = await connection.fetchrow(
                'INSERT INTO l13_payout_recipient_versions (scope, revision, body) VALUES ($1, $2, $3) '
                'RETURNING revision, body', scope, revision + 1, body)
            await connection.execute(
                'INSERT INTO l13_payout_recipient_audit (actor, scope, decision) VALUES ($1, $2, $3)',
                actor, scope, 'changed')
    return saved(row)


async def changed(request, actor, scope, change):
    pool = request.app.state.pool
    row, revision = await prior(pool, scope, change.operation_id)
    if row is not None:
        if json.loads(row['body']).get('request') != request_digest(change):
            await decide(pool, actor, scope, 'operation_conflict')
            return {'state': 'denied', 'code': 'operation_conflict', 'revision': revision}
        await decide(pool, actor, scope, 'duplicate')
        return saved(row)
    if revision != change.expected_revision:
        # Checked before the proof is spent, so a stale page keeps its code for the next attempt.
        await decide(pool, actor, scope, 'stale_revision')
        return {'state': 'denied', 'code': 'stale_revision', 'revision': revision}
    refused = await consumed(request, change)
    if refused == 'authority_unavailable':
        return {'state': 'pending', 'pending_reason': 'authority_unavailable', 'revision': revision}
    if refused:
        await decide(pool, actor, scope, refused)
        return {'state': 'denied', 'code': refused, 'revision': revision}
    try:
        return await save(pool, actor, scope, change, revision)
    except asyncpg.UniqueViolationError:
        pass
    # Another save took this revision first; it may be this same operation sent twice at once.
    row, revision = await prior(pool, scope, change.operation_id)
    if row is not None and json.loads(row['body']).get('request') == request_digest(change):
        await decide(pool, actor, scope, 'duplicate')
        return saved(row)
    await decide(pool, actor, scope, 'stale_revision')
    return {'state': 'denied', 'code': 'stale_revision', 'revision': revision}


def answer(service, subject, organization, value, operation_id=None, expected_revision=None):
    if value.get('state') == 'pending':
        result = service.envelope(value, str(subject), subject, organization, operation_id=operation_id)
        result['expected_revision'] = expected_revision
        return result
    return envelope({'expected_revision': expected_revision, **value},
                    SimpleNamespace(actor_id=subject, subject_id=subject, organization_id=organization),
                    operation_id)


@router.get('/v1/payout-recipients')
async def current(request: Request, actor=Depends(principal)):
    subject, organization = actor.actor.subject_id, actor.actor.organization_id
    service = Service(None, None, lambda: datetime.now(timezone.utc))
    scope = recipient_scope(service, subject, organization)
    try:
        value = await read(request.app.state.pool, str(subject), scope, allowed(actor, request))
    except (TimeoutError, *STORE_ERRORS):
        value = {'state': 'pending', 'pending_reason': 'store_unavailable'}
    return answer(service, subject, organization, value)


@router.post('/v1/payout-recipients')
async def change(request: Request, actor=Depends(principal)):
    subject, organization = actor.actor.subject_id, actor.actor.organization_id
    service = Service(None, None, lambda: datetime.now(timezone.utc))
    scope = recipient_scope(service, subject, organization)
    pool = request.app.state.pool
    command = None
    try:
        if not allowed(actor, request):
            await decide(pool, str(subject), scope, 'access_denied')
            return answer(service, subject, organization, {'state': 'denied', 'code': 'access_denied'})
        # Bound the bytes before parsing; no recipient or proof value enters a log or the audit.
        body = bytearray()
        async for part in request.stream():
            body.extend(part)
            if len(body) > MAX_BODY_BYTES:
                await decide(pool, str(subject), scope, 'request_too_large')
                return answer(service, subject, organization, {'state': 'denied', 'code': 'request_too_large'})
        try:
            command = Change.model_validate_json(bytes(body))
        except ValidationError:
            await decide(pool, str(subject), scope, 'invalid_request')
            return answer(service, subject, organization, {'state': 'denied', 'code': 'invalid_request'})
        if command.subject_id != subject or command.organization_id != organization:
            await decide(pool, str(subject), scope, 'scope_mismatch')
            return answer(service, subject, organization, {'state': 'denied', 'code': 'scope_mismatch'},
                          command.operation_id, command.expected_revision)
        if organization and command.method == 'bank':
            await decide(pool, str(subject), scope, 'invalid_request')
            return answer(service, subject, organization, {'state': 'denied', 'code': 'invalid_request'},
                          command.operation_id, command.expected_revision)
        value = await changed(request, str(subject), scope, command)
    except (TimeoutError, *STORE_ERRORS):
        value = {'state': 'pending', 'pending_reason': 'store_unavailable'}
    if command is None:
        return answer(service, subject, organization, value)
    return answer(service, subject, organization, value, command.operation_id, command.expected_revision)


@router.get('/v1/payout-recipients/operations/{operation_id}')
async def lookup(operation_id: UUID, request: Request, actor=Depends(principal)):
    subject, organization = actor.actor.subject_id, actor.actor.organization_id
    service = Service(None, None, lambda: datetime.now(timezone.utc))
    scope = recipient_scope(service, subject, organization)
    pool = request.app.state.pool
    try:
        if not allowed(actor, request):
            await decide(pool, str(subject), scope, 'access_denied')
            return answer(service, subject, organization, {'state': 'denied', 'code': 'access_denied'},
                          operation_id)
        row, revision = await prior(pool, scope, operation_id)
        await decide(pool, str(subject), scope, 'lookup')
    except (TimeoutError, *STORE_ERRORS):
        return answer(service, subject, organization,
                      {'state': 'pending', 'pending_reason': 'store_unavailable'}, operation_id)
    if row is None:
        # Nothing was saved under this operation: the same change may be sent again.
        return answer(service, subject, organization,
                      {'state': 'pending', 'pending_reason': 'operation_unknown', 'revision': revision}, operation_id)
    value = saved(row)
    return answer(service, subject, organization, value, operation_id, value['expected_revision'])
