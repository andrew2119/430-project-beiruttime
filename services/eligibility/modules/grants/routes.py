"""Operator-issued, quote-bound grants that Catalog's brand Approve and Reject spend exactly once.

An operator reviews a buyer-accepted brand quote and issues the grant. The reviewer must be someone other
than the buyer, the assessor and the approver. Catalog reads the current grant, prepares it with the exact
decision bindings and consumes it; any difference from the grant is denied, never approximated.

Switch: every route here answers 404 unless BT_ELIGIBILITY_GRANTS=1. Switching off is the way back; the
tables stay in place.
"""
import json
import os
import time
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import jwt
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from bt_bulkheads import Unavailable
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.app.auth import require_principal
from bt_runtime.app.db import unit_of_work
from bt_runtime.principal import current_principal

PURPOSE = 'brand_approval'
LIFETIME = timedelta(days=7)
OPERATOR_PERMISSION = 'identity.membership.manage'


def switched_on():
    if os.environ.get('BT_ELIGIBILITY_GRANTS') != '1':
        raise HTTPException(404)


router = APIRouter(prefix='/v1/brand-grants', dependencies=[Depends(switched_on)])
internal = APIRouter(prefix='/internal/v1/grants', dependencies=[Depends(switched_on)])


def unavailable():
    return PublicError('dependency_unavailable', 'A required service is unavailable. Retry the same operation.',
                       status=503)


def peer(request, allowed=('catalog',)):
    """Only Catalog spends brand approval grants; Orders may also read whether the spent grant still stands."""
    scheme, _, token = request.headers.get('authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise unavailable()
    try:
        claims = jwt.decode(token, settings.service_auth_public_key, algorithms=['RS256'], audience='eligibility',
                            issuer=settings.auth_issuer,
                            options={'require': ['sub', 'type', 'iss', 'aud', 'iat', 'exp']})
    except jwt.InvalidTokenError:
        raise HTTPException(401) from None
    if claims['type'] != 'service' or claims['sub'] not in allowed:
        raise AccessDenied('Wrong calling service')


async def operator(request):
    local = require_principal(request)
    token = request.headers['authorization'].split(' ', 1)[1]
    try:
        fresh = await current_principal(request.app.state.identity, token, request.state.request_id)
    except (ValidationError, ValueError):
        raise unavailable() from None
    if isinstance(fresh, Unavailable):
        raise unavailable()
    if str(fresh.actor.subject_id) != local.subject or fresh.actor.session_id != local.session_id:
        raise HTTPException(403)
    if 'operator' not in fresh.roles or OPERATOR_PERMISSION not in fresh.permissions:
        raise AccessDenied('Operator review access is required')
    return fresh


async def call(request, name, path, params=None):
    """A signed read from a peer; a missing record is None, any other refusal means the scope changed."""
    key = os.environ.get('BT_SERVICE_AUTH_PRIVATE_KEY', '').replace('\\n', '\n')
    if not key:
        raise unavailable()
    now = int(time.time())
    token = jwt.encode({'sub': 'eligibility', 'type': 'service', 'iss': request.app.state.settings.auth_issuer,
                        'aud': name, 'iat': now, 'exp': now + 60}, key, algorithm='RS256')
    response = await getattr(request.app.state, name).request(
        'GET', path, params=params, headers={'Authorization': 'Bearer ' + token, 'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable) or response.status_code >= 500 or response.status_code in (401, 403):
        raise unavailable()
    if response.status_code == 404:
        return None
    if response.status_code != 200:
        raise PublicError('scope_changed', 'The accepted quote or request changed. Reload the review list.', status=409)
    try:
        return response.json()
    except ValueError:
        raise unavailable() from None


def state(grant, now):
    if grant['revoked_at'] is not None:
        return 'revoked'
    if grant['consumed_by'] is not None:
        return 'consumed'
    if grant['expires_at'] <= now:
        return 'expired'
    return 'valid'


def summary(grant, now):
    """The issue receipt: what the operator just issued, or the one grant already held for the quote."""
    return {'id': str(grant['id']), 'revision': grant['revision'], 'status': state(grant, now),
            'quote_revision': grant['quote_revision'], 'expires_at': grant['expires_at'].isoformat()}


def reviewed(grant, consent, item, now):
    """What the review page shows for one accepted quote: the latest grant for the quote as it stands now.

    A grant for an older quote or request revision is not this quote's grant, so the step is offered again.
    A grant whose buyer consent is no longer the active one it was issued under shows as revoked, the same
    answer Catalog gets, so the page never presents it as usable.
    """
    if (not grant or grant['quote_revision'] != item['quote_revision']
            or grant['request_revision'] != item['request_revision']):
        return None
    status = state(grant, now)
    if status == 'valid' and not (consent and consent['status'] == 'active'
                                  and consent['revision'] == grant['consent_revision']):
        status = 'revoked'
    return {'status': status, 'expires_at': grant['expires_at'].isoformat()}


@router.get('')
async def review_list(request: Request, cursor: str | None = Query(default=None, max_length=120)):
    await operator(request)
    accepted = await call(request, 'pricing', '/internal/v1/brand-quotes/accepted',
                          {'cursor': cursor} if cursor else None)
    items = (accepted or {}).get('items', [])
    quotes = [UUID(item['quote_id']) for item in items]
    now = datetime.now(timezone.utc)
    async with request.app.state.pool.acquire() as tx:
        rows = await tx.fetch(
            'SELECT DISTINCT ON (g.quote_id) g.*, c.status AS consent_status, c.revision AS consent_current '
            'FROM eligibility_grants g LEFT JOIN eligibility_consents c ON c.id=g.consent_id '
            'WHERE g.quote_id = ANY($1::uuid[]) ORDER BY g.quote_id, g.created_at DESC', quotes)
    grants = {str(row['quote_id']): row for row in rows}
    shown = []
    for item in items:
        grant = grants.get(item['quote_id'])
        consent = None
        if grant is not None and grant['consent_status'] is not None:
            consent = {'status': grant['consent_status'], 'revision': grant['consent_current']}
        shown.append({'request_id': item['request_id'], 'quote_id': item['quote_id'],
                      'total_minor': item['total_minor'], 'currency': item['currency'],
                      'accepted_at': item['accepted_at'], 'grant': reviewed(grant, consent, item, now)})
    return {'items': shown, 'next_cursor': (accepted or {}).get('next_cursor')}


class Issue(BaseModel):
    model_config = ConfigDict(extra='forbid')
    quote_id: UUID


@router.post('', status_code=201)
async def issue(body: Issue, request: Request, response: Response):
    reviewer = (await operator(request)).actor.subject_id
    accepted = await call(request, 'pricing', '/internal/v1/brand-quotes/accepted', {'quote_id': str(body.quote_id)})
    items = [item for item in (accepted or {}).get('items', []) if item.get('quote_id') == str(body.quote_id)]
    if len(items) != 1:
        raise PublicError('quote_required', 'Choose a buyer-accepted brand quote.', status=409)
    item = items[0]
    quote = await call(request, 'pricing', f'/internal/v3/quotes/{body.quote_id}/validation',
                       {'buyer_id': item['buyer_id']})
    if (not quote or quote.get('kind') != 'brand' or quote.get('status') != 'valid'
            or quote.get('quote_revision') != item['quote_revision'] or quote.get('total_minor') != item['total_minor']
            or quote.get('currency') != 'USD' or quote.get('source_id') != item['request_id']
            or quote.get('source_revision') != item['request_revision'] or quote.get('buyer_id') != item['buyer_id']):
        raise PublicError('quote_required', 'The accepted brand quote is no longer current.', status=409)
    path = f"/internal/v2/customization-requests/{item['request_id']}"
    subject = await call(request, 'catalog', path, {'expected_revision': item['request_revision']})
    bound = await call(request, 'catalog', path + '/bindings')
    if (not subject or not bound or subject.get('revision') != item['request_revision']
            or subject.get('buyer_id') != item['buyer_id'] or subject.get('brand_id') != item['organization_id']
            or bound.get('request_revision') != item['request_revision']
            or not all(bound.get(key) for key in ('watch_id', 'assessor_id', 'approver_id'))):
        raise PublicError('scope_changed', 'The request needs a bound watch, assessor and approver first.', status=409)
    buyer, brand = UUID(item['buyer_id']), UUID(item['organization_id'])
    assessor, approver = UUID(bound['assessor_id']), UUID(bound['approver_id'])
    if reviewer in (buyer, assessor, approver):
        raise PublicError('reviewer_not_independent',
                          'The reviewer must be someone other than the buyer, assessor and approver.', status=403)
    request_id = UUID(item['request_id'])
    async with unit_of_work(request.app.state.pool, lock_key='grant-request:' + str(request_id)) as tx:
        # The buyer's brand-request consent is recorded on the draft the request was submitted from. Holding
        # its row until commit means a withdrawal either lands first and is seen here, or waits for this grant.
        consent = await tx.fetchrow(
            "SELECT * FROM eligibility_consents WHERE buyer_id=$1 AND brand_id=$2 AND request_id=$3 "
            "AND purpose='brand-request-identity' ORDER BY request_revision DESC, created_at DESC LIMIT 1 FOR SHARE",
            buyer, brand, UUID(subject['draft_id']))
        if not consent or consent['status'] != 'active':
            raise PublicError('consent_required', "The buyer's active consent is required.", status=409)
        now = datetime.now(timezone.utc)
        open_grant = await tx.fetchrow(
            'SELECT * FROM eligibility_grants WHERE request_id=$1 AND purpose=$2 AND revoked_at IS NULL '
            'AND consumed_by IS NULL AND expires_at>$3 ORDER BY created_at DESC LIMIT 1', request_id, PURPOSE, now)
        if (open_grant and open_grant['quote_id'] == body.quote_id
                and open_grant['quote_revision'] == item['quote_revision']
                and open_grant['request_revision'] == item['request_revision']
                and open_grant['amount_minor'] == item['total_minor'] and open_grant['consent_id'] == consent['id']
                and open_grant['consent_revision'] == consent['revision']
                and open_grant['watch_id'] == UUID(bound['watch_id'])
                and open_grant['assessor_id'] == assessor and open_grant['approver_id'] == approver):
            response.status_code = 200
            return summary(open_grant, now)
        # A grant Catalog already spent for this same quote and request revision closed that decision;
        # repeating the review returns it instead of authorizing a second decision.
        spent = await tx.fetchrow(
            'SELECT * FROM eligibility_grants WHERE request_id=$1 AND purpose=$2 AND consumed_by IS NOT NULL '
            'AND quote_id=$3 AND quote_revision=$4 AND request_revision=$5 ORDER BY created_at DESC LIMIT 1',
            request_id, PURPOSE, body.quote_id, item['quote_revision'], item['request_revision'])
        if spent:
            response.status_code = 200
            return summary(spent, now)
        # Any older open grant for this request stops authorizing anything.
        await tx.execute('UPDATE eligibility_grants SET revoked_at=$3 WHERE request_id=$1 AND purpose=$2 '
                         'AND revoked_at IS NULL AND consumed_by IS NULL', request_id, PURPOSE, now)
        grant = await tx.fetchrow(
            'INSERT INTO eligibility_grants(id,request_id,request_revision,brand_id,buyer_id,watch_id,purpose,quote_id,'
            'quote_revision,amount_minor,currency,consent_id,consent_revision,reviewer_id,assessor_id,approver_id,'
            'expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *',
            uuid4(), request_id, item['request_revision'], brand, buyer, UUID(bound['watch_id']), PURPOSE,
            body.quote_id, item['quote_revision'], item['total_minor'], 'USD', consent['id'], consent['revision'],
            reviewer, assessor, approver, now + LIFETIME)
    return summary(grant, now)


async def consent_of(tx, grant, hold=False):
    """The grant's consent row; held until commit when spending, so a withdrawal cannot slip in between."""
    return await tx.fetchrow('SELECT status, revision FROM eligibility_consents WHERE id=$1'
                             + (' FOR SHARE' if hold else ''), grant['consent_id'])


def is_current(grant, consent, latest_id, now):
    return (state(grant, now) == 'valid' and grant['id'] == latest_id and consent is not None
            and consent['status'] == 'active' and consent['revision'] == grant['consent_revision'])


async def latest(tx, request_id):
    return await tx.fetchval('SELECT id FROM eligibility_grants WHERE request_id=$1 AND purpose=$2 '
                             'ORDER BY created_at DESC LIMIT 1', request_id, PURPOSE)


@internal.get('/requests/{request_id}')
async def current(request_id: UUID, request: Request, purpose: str = ''):
    peer(request)
    if purpose != PURPOSE:
        raise PublicError('invalid_purpose', 'Only brand approval grants are served.', status=422)
    async with request.app.state.pool.acquire() as tx:
        grant = await tx.fetchrow('SELECT * FROM eligibility_grants WHERE request_id=$1 AND purpose=$2 '
                                  'ORDER BY created_at DESC LIMIT 1', request_id, PURPOSE)
        if not grant:
            raise PublicError('grant_required', 'An operator review grant is required.', status=409)
        consent = await consent_of(tx, grant)
    now = datetime.now(timezone.utc)
    return {'id': str(grant['id']), 'revision': grant['revision'], 'request_id': str(grant['request_id']),
            'request_revision': grant['request_revision'], 'brand_id': str(grant['brand_id']),
            'subject_id': str(grant['buyer_id']), 'watch_id': str(grant['watch_id']), 'purpose': grant['purpose'],
            'quote_id': str(grant['quote_id']), 'quote_revision': grant['quote_revision'],
            'amount_minor': grant['amount_minor'], 'currency': grant['currency'], 'status': state(grant, now),
            'current': is_current(grant, consent, grant['id'], now), 'reviewer_id': str(grant['reviewer_id']),
            'consent_status': consent['status'] if consent else 'missing',
            'consent_revision': grant['consent_revision'], 'expires_at': grant['expires_at'].isoformat(),
            'revoked_at': grant['revoked_at'].isoformat() if grant['revoked_at'] else None}


@internal.get('/requests/{request_id}/execution')
async def execution(request_id: UUID, request: Request, purpose: str = ''):
    """Whether the grant Catalog spent for this request still stands, for Orders to authorize the job it opened.

    Catalog's approval consumes the grant, so by this point it is no longer valid for a second approval. It
    still stands for execution while it was not revoked, has not expired, is the latest grant for the request
    and the buyer's consent it rests on is still the active one it was issued under. Read at every call.
    """
    peer(request, ('orders',))
    if purpose != PURPOSE:
        raise PublicError('invalid_purpose', 'Only brand approval grants are served.', status=422)
    async with request.app.state.pool.acquire() as tx:
        grant = await tx.fetchrow('SELECT * FROM eligibility_grants WHERE request_id=$1 AND purpose=$2 '
                                  'ORDER BY created_at DESC LIMIT 1', request_id, PURPOSE)
        if not grant:
            raise HTTPException(404)
        consent = await consent_of(tx, grant)
    now = datetime.now(timezone.utc)
    consenting = consent is not None and consent['status'] == 'active' and consent['revision'] == grant['consent_revision']
    return {'id': str(grant['id']), 'revision': grant['revision'], 'request_id': str(grant['request_id']),
            'request_revision': grant['request_revision'], 'brand_id': str(grant['brand_id']),
            'subject_id': str(grant['buyer_id']), 'watch_id': str(grant['watch_id']), 'purpose': grant['purpose'],
            'quote_id': str(grant['quote_id']), 'quote_revision': grant['quote_revision'],
            'amount_minor': grant['amount_minor'], 'currency': grant['currency'], 'status': state(grant, now),
            'executable': grant['consumed_by'] is not None and grant['revoked_at'] is None
            and grant['expires_at'] > now and consenting,
            'consumed_by': grant['consumed_by'], 'reviewer_id': str(grant['reviewer_id']),
            'consent_status': consent['status'] if consent else 'missing',
            'consent_revision': grant['consent_revision'], 'expires_at': grant['expires_at'].isoformat(),
            'revoked_at': grant['revoked_at'].isoformat() if grant['revoked_at'] else None}


class Spend(BaseModel):
    """The exact bindings Catalog's brand decision builds; extra or missing fields are refused."""
    model_config = ConfigDict(extra='forbid')
    operation_id: str = Field(min_length=8, max_length=100)
    request_id: UUID
    request_revision: int = Field(ge=1, strict=True)
    brand_id: UUID
    subject_id: UUID
    watch_id: UUID
    approver_id: UUID
    assessment_id: UUID
    assessment_revision: int = Field(ge=1, strict=True)
    quote_id: UUID
    quote_revision: int = Field(ge=1, strict=True)
    grant_id: UUID
    grant_revision: int = Field(ge=1, strict=True)
    amount_minor: int = Field(ge=1, strict=True)
    currency: str
    purpose: str
    consent_revision: int = Field(ge=1, strict=True)
    assignment_revision: int = Field(ge=1, strict=True)


async def command(request):
    peer(request)
    try:
        raw = await request.json()
        body = Spend.model_validate(raw)
    except (ValueError, ValidationError):
        raise PublicError('invalid_command', 'Send the exact decision bindings.', status=422) from None
    if request.headers.get('Idempotency-Key') != body.operation_id:
        raise PublicError('operation_key_required', 'The request key must be the operation id.', status=422)
    bindings = {key: value for key, value in raw.items() if key != 'operation_id'}
    return body, bindings


def answer(body, bindings, status, current=True):
    return {**bindings, 'operation_id': body.operation_id, 'status': status, 'current': current}


def matches(grant, body):
    return (grant['request_id'] == body.request_id and grant['request_revision'] == body.request_revision
            and grant['brand_id'] == body.brand_id and grant['buyer_id'] == body.subject_id
            and grant['watch_id'] == body.watch_id and grant['purpose'] == body.purpose
            and grant['quote_id'] == body.quote_id and grant['quote_revision'] == body.quote_revision
            and grant['revision'] == body.grant_revision and grant['amount_minor'] == body.amount_minor
            and grant['currency'] == body.currency and grant['consent_revision'] == body.consent_revision
            and grant['approver_id'] == body.approver_id)


@internal.post('/prepare')
async def prepare(request: Request):
    body, bindings = await command(request)
    async with unit_of_work(request.app.state.pool, lock_key='grant:' + str(body.grant_id)) as tx:
        receipt = await tx.fetchrow('SELECT * FROM eligibility_grant_receipts WHERE operation_id=$1', body.operation_id)
        if receipt:
            same = receipt['grant_id'] == body.grant_id and json.loads(receipt['bindings']) == bindings
            if not same:
                return answer(body, bindings, 'denied', False)
            if receipt['status'] == 'succeeded':
                return answer(body, bindings, 'succeeded')
        grant = await tx.fetchrow('SELECT * FROM eligibility_grants WHERE id=$1 FOR UPDATE', body.grant_id)
        now = datetime.now(timezone.utc)
        # A first prepare and a replay of an unspent one both answer from the grant and consent as they are now.
        if (not grant or not matches(grant, body) or not is_current(
                grant, await consent_of(tx, grant, hold=True), await latest(tx, grant['request_id']), now)):
            return answer(body, bindings, 'denied', False)
        if receipt:
            return answer(body, bindings, 'prepared')
        await tx.execute('INSERT INTO eligibility_grant_receipts(operation_id,grant_id,bindings,status) '
                         "VALUES($1,$2,$3::jsonb,'prepared')", body.operation_id, body.grant_id, json.dumps(bindings))
    return answer(body, bindings, 'prepared')


@internal.post('/consume')
async def consume(request: Request):
    body, bindings = await command(request)
    async with unit_of_work(request.app.state.pool, lock_key='grant:' + str(body.grant_id)) as tx:
        receipt = await tx.fetchrow('SELECT * FROM eligibility_grant_receipts WHERE operation_id=$1 FOR UPDATE',
                                    body.operation_id)
        if not receipt or receipt['grant_id'] != body.grant_id or json.loads(receipt['bindings']) != bindings:
            return answer(body, bindings, 'denied', False)
        if receipt['status'] == 'succeeded':
            return answer(body, bindings, 'succeeded')
        grant = await tx.fetchrow('SELECT * FROM eligibility_grants WHERE id=$1 FOR UPDATE', body.grant_id)
        now = datetime.now(timezone.utc)
        if (not matches(grant, body) or not is_current(
                grant, await consent_of(tx, grant, hold=True), await latest(tx, grant['request_id']), now)):
            return answer(body, bindings, 'denied', False)
        await tx.execute('UPDATE eligibility_grants SET consumed_by=$2, consumed_at=$3 WHERE id=$1',
                         body.grant_id, body.operation_id, now)
        await tx.execute("UPDATE eligibility_grant_receipts SET status='succeeded', consumed_at=$2 WHERE operation_id=$1",
                         body.operation_id, now)
    return answer(body, bindings, 'succeeded')
