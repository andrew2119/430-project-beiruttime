"""Public passport reads. No route here issues a passport: no inspection provider is connected."""
import asyncio
from uuid import UUID

from bt_contracts.trust.passports.v1 import SAMPLE_ISSUER_ID, Signed
from fastapi import APIRouter, HTTPException, Request
from pydantic import ValidationError

from .signing import decode, key_id, public_bytes, signing_key, verified

router = APIRouter(tags=['passports'])
BODY_LIMIT = 4096
WATCH_LIMIT = 50


def refuse(status: int, code: str):
    return HTTPException(status, detail={'code': code})


def current_public() -> bytes:
    key = signing_key()
    if key is None:
        raise refuse(503, 'unavailable')
    return public_bytes(key)


def public_for(document: Signed, stored: str | None, current: bytes) -> bytes | None:
    """The key kept beside the passport; today's key only when it is the one named."""
    if stored:
        try:
            return decode(stored)
        except ValueError:
            return None
    return current if document.key_id == key_id(current) else None


def checked(row, current: bytes) -> Signed | None:
    try:
        document = Signed.model_validate_json(row['document'])
    except ValidationError:
        return None
    public = public_for(document, row['public_key'], current)
    return document if public and verified(document, public) else None


async def bounded(request: Request) -> Signed:
    data = bytearray()
    try:
        async with asyncio.timeout(2.0):
            async for chunk in request.stream():
                if len(data) + len(chunk) > BODY_LIMIT:
                    raise refuse(413, 'request_limit')
                data.extend(chunk)
    except TimeoutError:
        raise refuse(408, 'request_timeout') from None
    try:
        return Signed.model_validate_json(bytes(data))
    except ValidationError:
        raise refuse(422, 'invalid_request') from None


@router.get('/v1/passports/watches')
async def watches(request: Request, ids: str = ''):
    """The newest passport that checks, for each asked watch that has one."""
    current = current_public()
    parts = ids.split(',') if ids else []
    if not 1 <= len(parts) <= WATCH_LIMIT:
        raise refuse(422, 'invalid_request')
    try:
        wanted = sorted({str(UUID(part)) for part in parts})
    except ValueError:
        raise refuse(422, 'invalid_request') from None
    async with request.app.state.pool.acquire(timeout=2) as db:
        rows = await db.fetch(
            'SELECT watch_id,document,public_key FROM l20_passports WHERE watch_id=ANY($1::text[]) '
            "ORDER BY watch_id,(document::jsonb->'summary'->>'issued_at')::timestamptz DESC,passport_id",
            wanted)
    found = {}
    for row in rows:
        if row['watch_id'] in found:
            continue
        document = checked(row, current)
        if document:
            summary = document.summary.model_dump(mode='json')
            found[row['watch_id']] = {
                'watch_id': row['watch_id'], 'passport_id': summary['passport_id'],
                'inspected_at': summary['inspected_at'],
                'sample': document.summary.issuer_id == SAMPLE_ISSUER_ID}
    return {'items': list(found.values())}


@router.get('/public/v1/passports/{passport_id}')
async def public(passport_id: UUID, request: Request):
    if request.query_params:
        raise refuse(403, 'private_fields_denied')
    current = current_public()
    async with request.app.state.pool.acquire(timeout=2) as db:
        row = await db.fetchrow('SELECT document,public_key FROM l20_passports WHERE passport_id=$1',
                                str(passport_id))
    if row is None:
        raise refuse(404, 'not_found')
    document = checked(row, current)
    if document is None:
        raise refuse(422, 'invalid_signature')
    return document.model_dump(mode='json')


@router.post('/public/v1/passports/verify')
async def verify(request: Request):
    current = current_public()
    document = await bounded(request)
    public = current
    if document.key_id != key_id(current):
        async with request.app.state.pool.acquire(timeout=2) as db:
            stored = await db.fetchval(
                'SELECT public_key FROM l20_passports WHERE key_id=$1 AND public_key IS NOT NULL LIMIT 1',
                str(document.key_id))
        public = public_for(document, stored, current)
    if public is None or not verified(document, public):
        raise refuse(422, 'invalid_signature')
    return document.model_dump(mode='json')
