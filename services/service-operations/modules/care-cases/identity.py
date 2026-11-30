"""Fresh identity, asked of Identity on every request."""
import os
from uuid import UUID

from fastapi import Request
from pydantic import BaseModel, ConfigDict, ValidationError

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


class Business(BaseModel):
    """What care work reads from Identity's business record."""
    model_config = ConfigDict(strict=True)
    id: str
    state: str
    platform_onboarded: bool
    authenticated_business: bool
    capabilities: list[str]


async def official_business(request: Request, organization_id: UUID) -> dict | None:
    """Identity's current record of a business that may take care work, or none when it may not.

    An operator can remove official status without touching the published profile, so every
    care page and write asks again. No answer from Identity is a refusal to continue.
    """
    response = await identity_for(request.app).request(
        'GET', f'/v1/businesses/{organization_id}', headers={'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable) or response.status_code not in (200, 404):
        raise unavailable()
    if response.status_code == 404:
        return None
    try:
        record = response.json()
        facts = Business.model_validate(record)
    except ValueError:
        raise unavailable() from None
    if facts.id != str(organization_id):
        raise unavailable()
    official = (facts.state == 'active' and facts.platform_onboarded and facts.authenticated_business
                and 'servicing' in facts.capabilities)
    return record if official else None
