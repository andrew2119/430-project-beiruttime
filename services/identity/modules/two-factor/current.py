"""Identity's current provider for the factor routes, and the one consumer it admits.

The person is always the live account and session behind the bearer token; the body never names an
actor or a session. Setting up a factor and every proof need the current password checked again in the
same request. A proof is issued only for a payout recipient the person may change, which is a private
seller's own or a business's when the person holds that business's owner permission, and only the orders
service, signed with its service key, may consume it, once, under the same person's session.
"""
import base64
import binascii
import os
import time
from typing import Literal

import jwt
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from bt_runtime.app.db import unit_of_work
from service_app.identity import live_actor

from .adapter import PrivateRoute, answer
from .core import Authority, Rejected
from .repository import Repository

# Tests move this clock; the repository reads it at every step.
clock = time.time
ACCOUNTS = 'L01.accounts'
CONSUMER = 'orders'
OWNER = 'business.staff.manage'


class Command(BaseModel):
    """packages/contracts-identity/two-factor/current.py, field for field.

    That contract is not packaged into the service image, so the module keeps its own copy;
    tests/lanes/L19/I09/test_current.py proves the two schemas stay equal.
    """
    model_config = ConfigDict(extra='forbid', frozen=True)
    schema_version: Literal[1] = 1
    operation_id: str = Field(pattern=r'^[a-zA-Z0-9_-]{16,80}$')
    actor_id: str = Field(min_length=1, max_length=80)
    organization_id: str | None = Field(default=None, max_length=80)
    subject_id: str = Field(min_length=1, max_length=80)
    expected_revision: int = Field(ge=0, strict=True)
    kind: Literal['enroll', 'confirm', 'prove', 'consume', 'recover', 'revoke_ack']
    action: Literal['seller_payout', 'business_payout', 'privileged_review', 'factor_change'] | None = None
    record_id: str | None = Field(default=None, max_length=80)
    record_revision: int | None = Field(default=None, ge=0, strict=True)
    proof: str | None = Field(default=None, max_length=64, repr=False)
    proof_id: str | None = Field(default=None, max_length=80)


class Consume(BaseModel):
    """What orders sends to spend a proof; identity supplies the actor, the session and the factor revision."""
    model_config = ConfigDict(extra='forbid')
    operation_id: str = Field(pattern=r'^[a-zA-Z0-9_-]{16,80}$')
    record_id: str = Field(min_length=1, max_length=80)
    record_revision: int = Field(ge=0, strict=True)
    proof_id: str = Field(min_length=1, max_length=80)
    # Present only for a business payout recipient; the proof was issued for that business.
    organization_id: str | None = Field(default=None, min_length=1, max_length=80)


def accounts(app, reference):
    module = next((item for item in app.state.modules if item.id == ACCOUNTS), None)
    if module is None:
        raise Rejected('unavailable')
    return module.load(reference)


async def session(request):
    try:
        async with unit_of_work(request.app.state.pool) as tx:
            account, current = await live_actor(tx, request)
    except HTTPException as error:
        raise Rejected('denied' if error.status_code == 401 else 'unavailable') from None
    return account, str(current)


async def password_checked(request, account, password):
    """The re-sign-in: the same admission budget and password check as accounts' reauthentication."""
    if not password:
        return False
    admission = accounts(request.app, 'routes.py:admission')
    await admission(request, 'reauth-ip:' + str(request.client.host), 60)
    await admission(request, 'reauth-subject:' + str(account['id']), 10)
    work = accounts(request.app, 'security.py:password_work')
    matches = accounts(request.app, 'security.py:password_matches')
    return bool(await work(matches, password, account['password_hash']))


def consumer(request):
    """True only for a current orders service token in X-Service-Authorization."""
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise Rejected('unavailable')
    scheme, _, token = request.headers.get('X-Service-Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        return False
    try:
        claims = jwt.decode(token, settings.service_auth_public_key, algorithms=['RS256'],
                            issuer=settings.auth_issuer, audience='identity',
                            options={'require': ['exp', 'iat', 'iss', 'aud', 'sub', 'type']})
    except jwt.InvalidTokenError:
        return False
    return claims['type'] == 'service' and claims['sub'] == CONSUMER


class Provider:
    def __init__(self, key):
        self.key = key

    def repository(self, request, fresh, producer):
        async def authority(command):
            # Read again on every call: a revoked session or grant stops the operation inside its lock.
            try:
                account, current = await session(request)
            except Rejected as error:
                if error.code != 'denied':
                    raise
                return Authority()
            async with unit_of_work(request.app.state.pool) as tx:
                seller = await tx.fetchval('''SELECT 1 FROM identity_access_grants WHERE subject_id=$1
                    AND organization_id IS NULL AND role='private_seller' AND revoked_at IS NULL LIMIT 1''',
                                           account['id'])
                owner = await tx.fetchval('''SELECT 1 FROM identity_access_grants WHERE subject_id=$1
                    AND organization_id::text=$2 AND revoked_at IS NULL AND $3=ANY(permissions) LIMIT 1''',
                                          account['id'], command.organization_id, OWNER)
            allowed = command.actor_id == command.subject_id == str(account['id'])
            if command.kind in ('prove', 'consume'):
                private = (bool(seller) and command.action == 'seller_payout'
                           and command.organization_id is None)
                business = (bool(owner) and command.action == 'business_payout'
                            and command.organization_id is not None)
                allowed = allowed and (private or business)
            elif command.kind not in ('enroll', 'confirm'):
                allowed = False
            return Authority(allowed=allowed, session_id=current, password_fresh=fresh,
                             protected_producer=producer)
        return Repository(request.app.state.pool, self.key, authority, lambda: clock())

    async def status(self, request):
        account, _ = await session(request)
        repository = self.repository(request, False, False)
        async with request.app.state.pool.acquire() as tx:
            row = await tx.fetchrow('SELECT data FROM identity_l19_factors WHERE subject_id=$1', str(account['id']))
        state = repository.engine.open(str(account['id']), row['data']) if row else {'revision': 0, 'status': 'empty'}
        return {'schema_version': 1, 'revision': state['revision'], 'state': state['status']}

    async def command(self, request, body):
        account, _ = await session(request)
        subject = str(account['id'])
        fresh = False
        if body.kind in ('enroll', 'prove'):
            wanted = 'seller_payout' if body.organization_id is None else 'business_payout'
            if body.kind == 'prove' and body.action != wanted:
                raise Rejected('denied')
            fresh = await password_checked(request, account, body.current_password)
            if not fresh:
                raise Rejected('invalid_proof')
        command = Command(operation_id=body.operation_id, actor_id=subject, subject_id=subject,
                          organization_id=body.organization_id, expected_revision=body.expected_revision,
                          kind=body.kind, action=body.action, record_id=body.record_id,
                          record_revision=body.record_revision, proof=body.proof)
        return await self.repository(request, fresh, False).execute(command)

    async def consume(self, request, body):
        producer = consumer(request)
        account, _ = await session(request)
        subject = str(account['id'])
        repository = self.repository(request, False, producer)
        command = Command(operation_id=body.operation_id, actor_id=subject, subject_id=subject,
                          expected_revision=await self.revision(request, repository, subject, body.operation_id),
                          organization_id=body.organization_id, kind='consume',
                          action='seller_payout' if body.organization_id is None else 'business_payout',
                          record_id=body.record_id,
                          record_revision=body.record_revision, proof_id=body.proof_id)
        return await repository.execute(command)

    @staticmethod
    async def revision(request, repository, subject, operation_id):
        """The factor revision a consume runs against: its own receipt's on a retry, otherwise the current one."""
        async with request.app.state.pool.acquire() as tx:
            receipt = await tx.fetchval('''SELECT result FROM identity_l19_factor_operations
                WHERE subject_id=$1 AND operation_id=$2''', subject, operation_id)
            if receipt is not None:
                return repository.engine.open(subject, receipt)['result']['expected_revision']
            row = await tx.fetchval('SELECT data FROM identity_l19_factors WHERE subject_id=$1', subject)
        return repository.engine.open(subject, row)['revision'] if row is not None else 0


def provider(app):
    """The composed provider, once BT_TWO_FACTOR_KEY holds 32 random bytes in base64; otherwise none."""
    current = getattr(app.state, 'two_factor_composed', None)
    if current is None:
        try:
            key = base64.b64decode(os.environ.get('BT_TWO_FACTOR_KEY', ''), validate=True)
        except (binascii.Error, ValueError):
            return None
        if len(key) != 32:
            return None
        current = app.state.two_factor_composed = Provider(key)
    return current


router = APIRouter(route_class=PrivateRoute)


@router.post('/internal/v1/two-factor/consume')
async def consume(body: Consume, request: Request):
    current = provider(request.app)
    return await answer(None if current is None else lambda: current.consume(request, body))
