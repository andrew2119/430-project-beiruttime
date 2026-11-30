"""Fresh identity and business standing, asked of Identity on every request."""
import os
from typing import Literal
from uuid import UUID

from fastapi import Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import CurrentPrincipal


class OfficialBusiness(BaseModel):
    # Additive public Identity fields can evolve; only these fields convey standing.
    model_config = ConfigDict(extra='ignore')
    id: UUID
    public_name: str = Field(min_length=2, max_length=120)
    kind: Literal['brand', 'dealer']
    state: Literal['active', 'revoked']
    platform_onboarded: bool = Field(strict=True)
    authenticated_business: bool = Field(strict=True)


def identity_for(app):
    if not hasattr(app.state, 'l20_identity'):
        app.state.l20_identity = DependencyClient(
            'identity', os.getenv('IDENTITY_API_URL', 'http://identity:8000'), timeout=0.5, concurrency=4)
    return app.state.l20_identity


def unavailable():
    return PublicError('unavailable', 'Visits are temporarily unavailable.', status=503)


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


async def official(request: Request, organization_id: UUID) -> OfficialBusiness:
    refused = PublicError('not_official', 'This business cannot take visits now.', status=409)
    response = await identity_for(request.app).request(
        'GET', f'/v1/businesses/{organization_id}', headers={'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable):
        raise unavailable()
    if response.status_code == 404:
        raise refused
    if response.status_code != 200:
        raise unavailable()
    try:
        business = OfficialBusiness.model_validate(response.json())
    except (ValidationError, ValueError):
        raise unavailable() from None
    if (business.id != organization_id or business.state != 'active'
            or not business.platform_onboarded or not business.authenticated_business):
        raise refused
    return business
