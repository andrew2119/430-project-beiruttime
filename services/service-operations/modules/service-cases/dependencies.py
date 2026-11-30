"""Who may call: the selected business's signed-in member, or Pricing under its own service identity."""
import os
from uuid import UUID
import jwt
from fastapi import HTTPException, Request
from bt_bulkheads import DependencyClient, Unavailable
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime.principal import CurrentPrincipal

AUDIENCE = 'service-operations'


def clients(app):
    if not hasattr(app.state, 'l19_case_clients'):
        app.state.l19_case_clients = {'identity': DependencyClient(
            'identity', os.getenv('BT_IDENTITY_URL') or os.getenv('IDENTITY_API_URL') or 'http://identity:8000',
            timeout=1.2, concurrency=4)}
    return app.state.l19_case_clients


async def run(app, stop):
    # No worker loop: a hold ends when it is released or when its time passes.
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


def unavailable():
    return PublicError('dependency_unavailable', 'Business access could not be checked. Try again.', status=503)


async def member(request: Request, organization_id: UUID) -> CurrentPrincipal:
    """The caller inside the one business chosen by organization_id."""
    response = await clients(request.app)['identity'].request(
        'GET', f'/internal/v1/principal?organization_id={organization_id}',
        headers={'Authorization': 'Bearer ' + bearer(request), 'X-Request-ID': request.state.request_id})
    if isinstance(response, Unavailable):
        raise unavailable()
    if response.status_code == 401:
        raise HTTPException(401)
    if response.status_code == 403:
        raise AccessDenied('Current business membership could not be established')
    if response.status_code != 200:
        raise unavailable()
    try:
        result = CurrentPrincipal.model_validate(response.json())
    except ValueError:
        raise unavailable() from None
    if result.actor.organization_id != organization_id:
        raise AccessDenied('Wrong represented business')
    return result


def pricing_service(request: Request):
    token = bearer(request)
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise PublicError('dependency_unavailable', 'Service authorization is unavailable.', status=503)
    try:
        data = jwt.decode(token, settings.service_auth_public_key, algorithms=['RS256'], audience=AUDIENCE,
                          issuer=settings.auth_issuer,
                          options={'require': ['sub', 'type', 'iss', 'aud', 'iat', 'exp']})
    except jwt.InvalidTokenError:
        raise HTTPException(401) from None
    if data['type'] != 'service' or data['sub'] != 'pricing':
        raise AccessDenied('Wrong calling service')
