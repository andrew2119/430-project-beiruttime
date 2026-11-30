"""A buyer saves one review of a released purchase and reads it back; anyone reads a seller's reviews.

Reply, report and decision commands are not offered here."""
import os
import time

import asyncpg
import jwt
from fastapi import APIRouter, Body, HTTPException, Query, Request, Response
from bt_bulkheads import DependencyClient, Unavailable
from bt_runtime.principal import current_principal

from . import store
from .model import REQUIRED, Refused, check_command

router = APIRouter(prefix='/v1/transaction-reviews', tags=['transaction reviews'])
FIELDS = set(REQUIRED) | {'rating', 'text'}
LAST_PAGE = 1_000_000
# Orders lists at most a hundred released purchases; the page may still hold some it stopped listing.
OWN_LIMIT = 200


def clients(app):
    if not hasattr(app.state, 'transaction_review_clients'):
        app.state.transaction_review_clients = {name: DependencyClient(
            name, os.getenv(f'BT_{name.upper()}_URL', f'http://{name}:8000'), timeout=1.2, concurrency=4)
            for name in ('identity', 'orders')}
    return app.state.transaction_review_clients


async def current(request):
    """The signed-in account as Identity states it now."""
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    try:
        principal = await current_principal(clients(request.app)['identity'], token, request.state.request_id)
    except (ValueError, TypeError, KeyError):
        raise Refused('unavailable') from None
    if isinstance(principal, Unavailable):
        raise Refused('unavailable')
    return principal


async def released_purchase(request, purchase_id):
    """The purchase as Orders states it now."""
    settings, now = request.app.state.settings, int(time.time())
    try:
        token = jwt.encode({'iss': settings.auth_issuer, 'sub': 'trust', 'aud': 'orders', 'type': 'service',
                            'iat': now, 'exp': now + 60}, os.getenv('BT_TRUST_SERVICE_PRIVATE_KEY', ''),
                           algorithm='RS256')
    except (jwt.PyJWTError, ValueError, TypeError):
        raise Refused('unavailable') from None
    response = await clients(request.app)['orders'].request(
        'GET', f'/internal/v1/orders/{purchase_id}/released-purchase',
        headers={'Authorization': 'Bearer ' + token, 'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable):
        raise Refused('unavailable')
    # Orders knows no purchase by this reference.
    if response.status_code in (404, 422):
        raise Refused('scope_denied')
    if response.status_code != 200:
        raise Refused('unavailable')
    try:
        return response.json()
    except ValueError:
        raise Refused('unavailable') from None


def access(principal, command, source):
    """The actor acts as the person who bought; a member of the selling side has the seller's standing."""
    if command['actor_id'] != str(principal.actor.subject_id):
        raise Refused('scope_denied')
    businesses = {str(organization) for organization in principal.organizations}
    selling = {source.get('organization_id'), source.get('seller_id')} if isinstance(source, dict) else set()
    return {'seller_id': source.get('seller_id')} if businesses & selling else {}


def refusal(command, actor, code, state=None):
    state = state or {'stale_revision': 'stale', 'unavailable': 'unavailable'}.get(code, 'denied')
    return {**{key: command.get(key) for key in ('operation_id', 'subject_id', 'watch_id', 'actor_id',
                                                  'organization_id', 'expected_revision')},
            'schema_version': 'transaction-reviews.v1', 'state': state, 'code': code, 'revision': None,
            'pending_reason': code if state == 'pending' else None, 'next_actor': actor, 'next_review_at': None}


def echo(command):
    """Only the values a refusal may safely repeat, each in the type the result states for it."""
    def safe(key, value):
        if key == 'expected_revision':
            return type(value) is int and 0 <= value <= 2147483647
        return isinstance(value, str) and len(value) <= 128 and value.isascii() and value.isprintable()
    return {key: value for key, value in command.items() if safe(key, value)}


@router.post('/purchases/{subject_id}')
async def create(subject_id: str, request: Request, response: Response, body: dict = Body(...)):
    if body.get('kind') != 'create' or body.get('subject_id') != subject_id:
        raise HTTPException(422, detail='invalid_binding')
    response.headers['Cache-Control'] = 'no-store'
    actor = None
    try:
        principal = await current(request)
        actor = str(principal.actor.subject_id)
        if set(body) - FIELDS:
            raise Refused('invalid_command')
        check_command(body)
        source = await released_purchase(request, subject_id)
        standing = access(principal, body, source)
        try:
            return await store.create(request.app.state.pool, body, standing, source)
        except (asyncpg.PostgresError, asyncpg.InterfaceError, OSError, TimeoutError):
            # The write may or may not have landed: the same operation is sent again.
            return refusal(echo(body), actor, 'result_unknown', 'pending')
    except Refused as error:
        return refusal(echo(body), actor, str(error))


def reference(value):
    if not 1 <= len(value) <= 128 or not value.isascii() or not value.isprintable():
        raise HTTPException(422, detail='invalid_reference')


@router.get('/mine')
async def own_reviews(request: Request, response: Response, purchase: list[str] = Query(...)):
    if len(purchase) > OWN_LIMIT:
        raise HTTPException(422, detail='too_many_references')
    for value in purchase:
        reference(value)
    response.headers['Cache-Control'] = 'no-store'
    try:
        principal = await current(request)
    except Refused:
        raise HTTPException(503, detail='unavailable') from None
    return {'items': await store.own(request.app.state.pool, purchase, str(principal.actor.subject_id))}


@router.get('/sellers/{seller_id}')
async def seller_reviews(seller_id: str, request: Request, page: int = Query(1, ge=1, le=LAST_PAGE)):
    reference(seller_id)
    return await store.public(request.app.state.pool, seller_id, page)


async def run(app, stop):
    upstream = clients(app)
    try:
        await stop.wait()
    finally:
        for client in upstream.values():
            await client.aclose()
