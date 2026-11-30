"""Fresh identity, asked of Identity on every request."""
import os
from uuid import UUID

from fastapi import Request
from pydantic import ValidationError

from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import CurrentPrincipal, require_scope


def identity_for(app):
    if not hasattr(app.state, 'l23_care_identity'):
        app.state.l23_care_identity = DependencyClient(
            'identity', os.getenv('IDENTITY_API_URL', 'http://identity:8000'), timeout=0.5, concurrency=4)
    return app.state.l23_care_identity


def unavailable():
    return PublicError('unavailable', 'Care requests are temporarily unavailable.', status=503)


async def principal(request: Request, organization_id: UUID | None = None) -> CurrentPrincipal:
    authorization = request.headers.get('Authorization', '')
    if not authorization.startswith('Bearer ') or not 1 <= len(authorization[7:]) <= 8192:
        raise PublicError('unauthorized', 'Sign in to continue.', status=401)
    result = await identity_for(request.app).request(
        'GET', '/internal/v1/principal',
        params={'organization_id': str(organization_id)} if organization_id else {},
        headers={'Authorization': authorization, 'X-Request-ID': request.state.request_id})
    if isinstance(result, Unavailable):
        raise unavailable()
    if result.status_code == 401:
        raise PublicError('unauthorized', 'Sign in to continue.', status=401)
    if result.status_code == 403:
        raise AccessDenied('Current organization membership could not be established')
    if result.status_code != 200:
        raise unavailable()
    try:
        return CurrentPrincipal.model_validate(result.json())
    except (ValidationError, ValueError):
        raise unavailable() from None


async def customer(request: Request) -> CurrentPrincipal:
    """The signed-in person acting for themselves."""
    person = await principal(request)
    if 'buyer' not in person.roles:
        raise PublicError('buyer_required', 'A buyer account is required.', status=403)
    return person


async def staff(request: Request, organization_id: UUID, *permissions: str) -> UUID:
    """A current member of this business holding one of the permissions."""
    scoped = await principal(request, organization_id)
    for permission in permissions[:-1]:
        try:
            require_scope(scoped, permission, organization_id)
            return scoped.actor.subject_id
        except AccessDenied:
            continue
    require_scope(scoped, permissions[-1], organization_id)
    return scoped.actor.subject_id


async def business_name(request: Request, organization_id: UUID) -> str | None:
    """The public name, or none when Identity cannot say; a name is never guessed."""
    response = await identity_for(request.app).request(
        'GET', f'/v1/businesses/{organization_id}', headers={'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable) or response.status_code != 200:
        return None
    try:
        name = response.json().get('public_name')
    except (ValueError, AttributeError):
        return None
    return name if isinstance(name, str) and 0 < len(name) <= 120 else None
