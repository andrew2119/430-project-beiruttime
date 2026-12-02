"""The selected brand's principal, signed calls to Catalog and Identity, and the peers' current answers."""
import asyncio
import logging
import os
import time
from types import SimpleNamespace
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Request
from bt_bulkheads import DependencyClient, Unavailable
from bt_runtime.principal import CurrentPrincipal, require_scope
from bt_contracts_core.errors import PublicError

PERMISSION = 'business.jobs.write'
UNAVAILABLE = 'People and requests cannot be checked right now. Try again.'


def address(name):
    """A deployment names a peer BT_<NAME>_URL or <NAME>_API_URL; unset means the local network name."""
    key = name.upper().replace('-', '_')
    return os.getenv(f'BT_{key}_URL') or os.getenv(f'{key}_API_URL') or f'http://{name}:8000'


def clients(app):
    if not hasattr(app.state, 'l17_assignment_clients'):
        app.state.l17_assignment_clients = {name: DependencyClient(name, address(name), timeout=1.2, concurrency=4,
                                            queue_limit=32, queue_wait=0.5)
                                            for name in ('identity', 'catalog')}
    return app.state.l17_assignment_clients


log = logging.getLogger('request_assignments')


async def shared(app, key, call):
    """Identical reads in flight together share one call to the peer, so a page that opens many cards
    at once asks once for what is the same question. Nothing is kept after the answer and nothing is
    retried: a caller that arrives later asks again."""
    flights = getattr(app.state, 'l17_assignment_flights', None)
    if flights is None:
        flights = app.state.l17_assignment_flights = {}
    flight = flights.get(key)
    if flight is None:
        flight = flights[key] = asyncio.ensure_future(call())
        flight.add_done_callback(lambda _: flights.pop(key, None))
    return await asyncio.shield(flight)


def unavailable(response=None, peer=None):
    """The one 503, now saying which peer turned the call away and why (a closed word, never a body)."""
    if peer is None:
        return PublicError('unavailable', UNAVAILABLE, status=503)
    why = response.reason if isinstance(response, Unavailable) else f'status_{response.status_code}'
    log.warning('request-assignments read answered 503: peer=%s reason=%s', peer, why)
    return PublicError('unavailable', UNAVAILABLE, status=503, details={'dependency': peer, 'reason': why})


def bearer(request):
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    return token


async def staff(request: Request):
    """The caller inside the one brand chosen by organization_id, holding that brand's job permission."""
    token = bearer(request)
    selected = request.query_params.get('organization_id')
    if not selected:
        raise HTTPException(403)
    try:
        selected = UUID(selected)
    except ValueError:
        raise HTTPException(422) from None
    response = await shared(request.app, ('identity', token, selected), lambda: clients(request.app)['identity'].request(
        'GET', f'/internal/v1/principal?organization_id={selected}',
        headers={'Authorization': 'Bearer ' + token, 'X-Request-ID': request.state.request_id}))
    if isinstance(response, Unavailable) or response.status_code >= 500:
        raise unavailable(response, 'identity')
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code != 200:
        raise HTTPException(403)
    try:
        principal = CurrentPrincipal.model_validate(response.json())
    except ValueError:
        raise unavailable() from None
    if principal.actor.organization_id != selected:
        raise HTTPException(403)
    # Any member holding the brand's job permission may assign, not only its owner.
    require_scope(principal, PERMISSION, selected)
    return SimpleNamespace(actor_id=principal.actor.subject_id, organization_id=selected)


def service_headers(request, audience):
    key = os.getenv('BT_SERVICE_AUTH_PRIVATE_KEY', '')
    if not key:
        raise unavailable()
    now = int(time.time())
    token = jwt.encode({'iss': request.app.state.settings.auth_issuer, 'sub': 'service-operations', 'aud': audience,
                        'type': 'service', 'iat': now, 'exp': now + 60}, key, algorithm='RS256')
    return {'Authorization': 'Bearer ' + token, 'X-Request-ID': request.state.request_id}


async def read(request, peer, path):
    headers = service_headers(request, peer)
    response = await shared(request.app, (peer, path), lambda: clients(request.app)[peer].request('GET', path, headers=headers))
    if isinstance(response, Unavailable) or response.status_code >= 500 or response.status_code in (401, 403):
        # 401 or 403 here means this service's own credential is refused: an outage, not the caller's denial.
        raise unavailable(response, peer)
    if response.status_code == 404:
        raise PublicError('not_found', 'This request was not found.', status=404)
    if response.status_code != 200:
        raise unavailable()
    try:
        body = response.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise unavailable()
    return body


def optional(value):
    return str(UUID(str(value))) if value is not None else None


async def request_facts(request, identity, request_id):
    """Catalog's current request and binding, refused unless the request belongs to the selected brand."""
    current = await read(request, 'catalog', f'/internal/v2/customization-requests/{request_id}')
    binding = await read(request, 'catalog', f'/internal/v2/customization-requests/{request_id}/bindings')
    try:
        if (current['id'] != str(request_id) or binding['request_id'] != str(request_id)
                or type(current['revision']) is not int or type(binding['binding_revision']) is not int):
            raise ValueError()
        brand, buyer = UUID(str(current['brand_id'])), UUID(str(current['buyer_id']))
        facts = {name: optional(binding[name]) for name in (
            'watch_id', 'assessor_id', 'approver_id', 'quality_reviewer_id', 'recovery_operator_id')}
    except (KeyError, TypeError, ValueError):
        raise unavailable() from None
    if brand != identity.organization_id:
        raise PublicError('forbidden', 'This request belongs to another brand.', status=403)
    return {'request_id': str(request_id), 'organization_id': str(brand), 'buyer_id': str(buyer),
            'watch_context': current.get('watch_context'), 'request_revision': current['revision'],
            'binding_revision': binding['binding_revision'], **facts}


async def candidates(request, identity, buyer):
    """The brand's current job staff from Identity, never including the buyer of this request."""
    body = await read(request, 'identity', f'/internal/v1/businesses/{identity.organization_id}/job-staff')
    try:
        if body['business_id'] != str(identity.organization_id) or not isinstance(body['items'], list):
            raise ValueError()
        people = [{'subject_id': str(UUID(item['subject_id'])), 'display_name': str(item['display_name'])}
                  for item in body['items']]
    except (KeyError, TypeError, ValueError):
        raise unavailable() from None
    if body.get('active') is not True:
        raise PublicError('forbidden', 'This brand is not active.', status=403)
    return [person for person in people if person['subject_id'] != buyer]


current_staff = Depends(staff)
