"""Live composition: the selected business's principal plus fresh Catalog and Identity facts."""
import asyncio
import os
import time
from types import SimpleNamespace
from uuid import UUID
import jwt
from fastapi import Depends, HTTPException, Request
from bt_bulkheads import DependencyClient, Unavailable
from bt_runtime.principal import CurrentPrincipal, require_scope
from bt_contracts_core.errors import AccessDenied, PublicError
from .service import Assessment

PERMISSION = 'business.jobs.write'
# The services that bind a recorded assessment: Catalog for brand approval, Pricing for the brand quote.
CURRENT_READERS = {'catalog', 'pricing'}
# Catalog selection names mapped onto the assessment contract's five dimensions.
DIMENSIONS = {'color': 'color_finish', 'material': 'material_grade', 'dial': 'dial_hands_markers',
              'sophistication': 'finishing_package', 'movement': 'movement'}
DENIED = {'active': False, 'technical': False, 'official_brand': False}


class Malformed(Exception):
    """A provider answered with a shape this module cannot trust: report unavailable, never guess."""


def address(name):
    """A deployment names a peer BT_<NAME>_URL or <NAME>_API_URL; unset means the local network name."""
    key = name.upper().replace('-', '_')
    return os.getenv(f'BT_{key}_URL') or os.getenv(f'{key}_API_URL') or f'http://{name}:8000'


def clients(app):
    if not hasattr(app.state, 'l17_clients'):
        app.state.l17_clients = {name: DependencyClient(name, address(name), timeout=1.2, concurrency=4)
                                 for name in ('identity', 'catalog', 'service-operations')}
        # Orders answers its work-authority list within its own two-second deadline, so the call is allowed exactly that long.
        app.state.l17_clients['orders'] = DependencyClient('orders', address('orders'), timeout=2, concurrency=4)
    return app.state.l17_clients


async def run(app, stop):
    # No worker loop: the Catalog correction outbox stays undelivered until Catalog accepts a service-only correction.
    try:
        await stop.wait()
    finally:
        for client in clients(app).values():
            await client.aclose()


def bearer(request):
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    return token


def selected_organization(request):
    selected = request.query_params.get('organization_id')
    if not selected:
        raise HTTPException(403)
    try:
        return UUID(selected)
    except ValueError:
        raise HTTPException(422) from None


async def scoped_principal(request: Request):
    """The caller's principal inside the one business chosen by organization_id, never across businesses."""
    token = bearer(request)
    selected = selected_organization(request)
    response = await clients(request.app)['identity'].request('GET', f'/internal/v1/principal?organization_id={selected}',
        headers={'Authorization': 'Bearer ' + token, 'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable):
        raise HTTPException(503)
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code == 403:
        raise HTTPException(403)
    if response.status_code != 200:
        raise HTTPException(503)
    try:
        result = CurrentPrincipal.model_validate(response.json())
    except ValueError:
        raise HTTPException(503) from None
    if result.actor.organization_id != selected:
        raise HTTPException(403)
    return result


async def scoped_identity(p=Depends(scoped_principal)):
    return SimpleNamespace(actor_id=str(p.actor.subject_id), organization_id=str(p.actor.organization_id), principal=p)


def service_headers(request):
    key = os.getenv('BT_SERVICE_AUTH_PRIVATE_KEY', '')
    if not key:
        return None
    now = int(time.time())
    token = jwt.encode({'iss': request.app.state.settings.auth_issuer, 'sub': 'service-operations', 'aud': 'catalog',
                        'type': 'service', 'iat': now, 'exp': now + 60}, key, algorithm='RS256')
    return {'Authorization': 'Bearer ' + token, 'X-Request-ID': request.state.request_id}


async def official_brand(request, organization):
    """Identity's public business record decides whether the business is an active onboarded customization brand."""
    response = await clients(request.app)['identity'].request('GET', f'/v1/businesses/{organization}',
                                                              headers={'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable):
        return None
    if response.status_code == 404:
        return False
    if response.status_code != 200:
        return None
    business = response.json()
    if not isinstance(business, dict) or business.get('id') != str(organization):
        raise Malformed()
    return (business.get('kind') == 'brand' and business.get('state') == 'active'
            and business.get('platform_onboarded') is True and business.get('authenticated_business') is True
            and 'customization' in (business.get('capabilities') or []))


async def catalog_read(request, path, headers):
    response = await clients(request.app)['catalog'].request('GET', path, headers=headers)
    if isinstance(response, Unavailable):
        return None
    if response.status_code == 404:
        return False
    if response.status_code != 200:
        # 401 or 403 here means this service's own credential is refused: an outage, not the caller's denial.
        return None
    body = response.json()
    if not isinstance(body, dict):
        raise Malformed()
    return body


def snapshots(configuration):
    chosen = configuration['selections']
    if not isinstance(chosen, dict) or set(chosen) != set(DIMENSIONS):
        return []
    return [{'dimension': dimension, 'option_id': str(chosen[name]['option_id']),
             'option_revision': chosen[name]['option_revision']} for name, dimension in DIMENSIONS.items()]


def optional_id(value):
    return str(UUID(str(value))) if value is not None else None


def facts_from(actor, organization, subject, principal, brand, current, binding):
    """Recorded product decision (open to review): the assessor Catalog assigns is the technical qualification, and the request revision is the capability revision."""
    if current['id'] != subject or binding['request_id'] != subject:
        raise Malformed()
    revision = current['revision']
    if type(revision) is not int or revision < 1 or binding['request_revision'] != revision:
        # Two reads raced a revision change; the caller retries rather than acting on mixed revisions.
        raise Malformed()
    assessor = optional_id(binding['assessor_id'])
    watch = optional_id(binding['watch_id'])
    try:
        require_scope(principal, PERMISSION, UUID(organization))
        active = True
    except AccessDenied:
        active = False
    configuration = current['configuration']
    return {'active': active, 'technical': assessor is not None and watch is not None and assessor == actor,
            'official_brand': brand, 'organization_id': organization, 'actor_id': actor, 'subject_id': subject,
            'brand_id': optional_id(current['brand_id']), 'approver_id': optional_id(binding['approver_id']),
            'quality_reviewer_id': optional_id(binding['quality_reviewer_id']), 'assessor_id': assessor,
            'request_state': current['status'], 'base_id': configuration['base_model'], 'caliber_id': configuration['caliber'],
            'option_snapshots': snapshots(configuration), 'request_revision': revision, 'watch_id': watch,
            'capability_revision': revision}


def resolver(request, identity):
    async def resolve(actor, organization, subject):
        # Only the signed-in member's own facts are ever resolved, so a reassignment to anyone else is denied.
        if actor != identity.actor_id or organization != identity.organization_id:
            return DENIED
        try:
            subject = str(UUID(subject))
        except ValueError:
            return DENIED
        headers = service_headers(request)
        if headers is None:
            return None
        try:
            brand, current, binding = await asyncio.gather(
                official_brand(request, organization),
                catalog_read(request, f'/internal/v2/customization-requests/{subject}', headers),
                catalog_read(request, f'/internal/v2/customization-requests/{subject}/bindings', headers))
            if None in (brand, current, binding):
                return None
            if current is False or binding is False:
                return DENIED
            return facts_from(actor, organization, subject, identity.principal, brand, current, binding)
        except (Malformed, KeyError, TypeError, ValueError):
            return None
    return resolve


def peer_service(request: Request):
    """Only a signed Catalog or Pricing service call reads a recorded assessment by its id."""
    token = bearer(request)
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise PublicError('unavailable', 'The assessment cannot be checked right now.', status=503)
    try:
        claims = jwt.decode(token, settings.service_auth_public_key, algorithms=['RS256'], audience='service-operations',
                            issuer=settings.auth_issuer, options={'require': ['sub', 'type', 'iss', 'aud', 'iat', 'exp']})
    except jwt.InvalidTokenError:
        raise HTTPException(401) from None
    if claims['type'] != 'service' or claims['sub'] not in CURRENT_READERS:
        raise AccessDenied('Wrong calling service')
    return claims['sub']


async def request_facts(request, subject):
    """Catalog's current request and its bindings, read fresh; None is an outage, False means no such request."""
    headers = service_headers(request)
    if headers is None:
        return None
    try:
        current, binding = await asyncio.gather(
            catalog_read(request, f'/internal/v2/customization-requests/{subject}', headers),
            catalog_read(request, f'/internal/v2/customization-requests/{subject}/bindings', headers))
    except Malformed:
        return None
    if None in (current, binding):
        return None
    if current is False or binding is False:
        return False
    return current, binding


async def assessment_store(request: Request, identity=Depends(scoped_identity)):
    # No follow-up owner source exists yet, so a correction answers unavailable before anything is written.
    return Assessment(request.app.state.pool, resolver(request, identity))
