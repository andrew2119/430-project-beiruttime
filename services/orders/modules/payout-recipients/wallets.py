"""Simulated Whish and OMT inboxes with credentials separate from Beirut Time."""

import asyncio
from datetime import timedelta
from hashlib import sha256
from hmac import compare_digest
from secrets import token_hex, token_urlsafe
from typing import Literal
from uuid import UUID

from bt_contracts_core.errors import PublicError
from bt_contracts_core.models import Contract
from bt_runtime.app.db import unit_of_work
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, Field, StrictInt, ValidationError

from service_app.orders_dependencies import principal, service
from service_app.request_body import command_body

router = APIRouter()
Method = Literal['whish', 'omt']


class Enrollment(Contract):
    method: Method


class Dispatch(Enrollment):
    challenge_id: UUID
    operation_id: UUID
    actor_id: UUID
    subject_id: UUID
    organization_id: UUID | None
    expected_revision: StrictInt = Field(ge=0, lt=2**31 - 1)
    reference: str = Field(pattern=r'^synthetic_[a-zA-Z0-9_-]{1,64}$')
    expires_at: AwareDatetime
    code: str = Field(pattern=r'^[0-9]{6}$', repr=False)


def fail(code, status):
    return PublicError(code, 'The selected simulated wallet could not be reached.', status=status)


def private(value, status=200):
    return JSONResponse(value, status_code=status, headers={'Cache-Control': 'no-store'})


@router.post('/v1/simulated-wallets')
async def enroll(request: Request, actor=Depends(principal)):
    body = await command_body(request, Enrollment)
    if actor.actor.organization_id is not None:
        raise fail('wallet_personal_session_required', 403)
    reference = 'synthetic_' + token_hex(16)
    token = token_urlsafe(32)
    await request.app.state.pool.execute('INSERT INTO l24_simulated_wallets VALUES($1,$2,$3,$4)',
        body.method, reference, actor.actor.subject_id, sha256(token.encode()).digest())
    return private({'method': body.method, 'reference': reference, 'wallet_access_token': token}, 201)


@router.get('/v1/simulated-wallets/{method}/{reference}/confirmations')
async def inbox(method: Method, reference: str, request: Request):
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'wallet' or not token.isascii() or not 40 <= len(token) <= 64:
        raise fail('wallet_credential_required', 401)
    async with unit_of_work(request.app.state.pool) as tx:
        wallet = await tx.fetchval('SELECT token_digest FROM l24_simulated_wallets WHERE method=$1 AND reference=$2',
                                   method, reference)
        if wallet is None or not compare_digest(wallet, sha256(token.encode()).digest()):
            raise fail('wallet_credential_denied', 403)
        rows = await tx.fetch('''SELECT challenge_id,expires_at,code FROM l24_simulated_wallet_confirmations
            WHERE method=$1 AND reference=$2 AND expires_at>statement_timestamp() AND code IS NOT NULL
            ORDER BY expires_at DESC,challenge_id LIMIT 25''', method, reference)
    return private({'method': method, 'reference': reference, 'items': [
        {'challenge_id': str(row['challenge_id']), 'expires_at': row['expires_at'].isoformat(), 'code': row['code']}
        for row in rows]})


@router.post('/internal/v1/simulated-wallet-confirmations')
async def dispatch(request: Request):
    service(request, 'identity')
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 4096:
            raise fail('wallet_request_too_large', 413)
        raw.extend(chunk)
    try:
        body = Dispatch.model_validate_json(raw)
    except ValidationError:
        raise fail('wallet_request_invalid', 422) from None
    if body.subject_id != (body.organization_id or body.actor_id):
        raise fail('wallet_scope_denied', 403)
    fingerprint = sha256(raw).digest()
    try:
        async with asyncio.timeout(2), unit_of_work(request.app.state.pool,
            lock_key='wallet-confirmation:' + str(body.challenge_id)) as tx:
            previous = await tx.fetchrow('''SELECT method,reference,request_digest FROM l24_simulated_wallet_confirmations
                WHERE challenge_id=$1''', body.challenge_id)
            if previous:
                if not compare_digest(previous['request_digest'], fingerprint):
                    raise fail('wallet_challenge_conflict', 409)
            else:
                now = await tx.fetchval('SELECT clock_timestamp()')
                if not now < body.expires_at <= now + timedelta(minutes=10):
                    raise fail('wallet_challenge_expired', 409)
                wallet = await tx.fetchval('SELECT 1 FROM l24_simulated_wallets WHERE method=$1 AND reference=$2 FOR SHARE',
                                           body.method, body.reference)
                if not wallet:
                    raise fail('wallet_not_enrolled', 403)
                await tx.execute('INSERT INTO l24_simulated_wallet_confirmations VALUES($1,$2,$3,$4,$5,$6)',
                    body.challenge_id, body.method, body.reference, fingerprint, body.expires_at, body.code)
        return private({'challenge_id': str(body.challenge_id), 'method': body.method,
                        'reference': body.reference, 'state': 'delivered'})
    except (ConnectionError, TimeoutError):
        raise fail('wallet_dispatch_unavailable', 503) from None


async def erase_expired(app, stop):
    while not stop.is_set():
        await app.state.pool.execute('''WITH eligible AS (SELECT challenge_id FROM l24_simulated_wallet_confirmations
            WHERE code IS NOT NULL AND expires_at<=clock_timestamp() ORDER BY expires_at LIMIT 100
            FOR UPDATE SKIP LOCKED) UPDATE l24_simulated_wallet_confirmations SET code=NULL
            WHERE challenge_id IN (SELECT challenge_id FROM eligible)''')
        try:
            await asyncio.wait_for(stop.wait(), timeout=60)
        except TimeoutError:
            pass
