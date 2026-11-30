import os
from contextlib import AsyncExitStack, asynccontextmanager
from datetime import datetime, timedelta, timezone

import jwt
from asyncpg import CheckViolationError
from bt_contracts_core.errors import PublicError
from bt_bulkheads import DependencyClient
from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey, RSAPublicKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key, load_pem_public_key
from service_app.data_delivery import DataRequestRelay, IdentityCommandClient
from service_app.data_ingress import DATA_REQUEST_REMOTE_DOMAINS, IdentityRequestBudget, PRODUCER_DOMAINS
from service_app.listing_evidence import mount_listing_evidence
from service_app.possession_authority import ListingPossessionAuthority
from starlette.middleware import Middleware
from bt_runtime.request_budget import RequestBudget
from bt_runtime.app.main import create_app as foundation_app
from bt_runtime.app.settings import Settings


def data_request_producer_keys(settings):
    keys = {}
    used = set()
    for shared in (settings.auth_public_key, settings.service_auth_public_key):
        try:
            key = load_pem_public_key(shared.encode())
        except (ValueError, UnsupportedAlgorithm):
            continue
        if isinstance(key, RSAPublicKey):
            used.add(key.public_numbers().n)

    for domain in PRODUCER_DOMAINS:
        variable = f"BT_DATA_REQUEST_{domain.upper().replace('-', '_')}_PUBLIC_KEY"
        encoded = os.environ.get(variable)
        if not encoded:
            continue
        try:
            key = load_pem_public_key(encoded.replace(r'\n', '\n').encode())
        except (ValueError, UnsupportedAlgorithm):
            raise ValueError(f'{variable} must contain an RSA public key.') from None
        if not isinstance(key, RSAPublicKey):
            raise ValueError(f'{variable} must contain an RSA public key.')
        modulus = key.public_numbers().n
        if modulus in used:
            raise ValueError(f'{variable} must contain a dedicated producer public key.')
        used.add(modulus)
        keys[domain] = key
    return keys


def data_request_signing_key(settings):
    explicit = os.environ.get('BT_SERVICE_AUTH_PRIVATE_KEY')
    encoded = explicit if explicit else os.environ.get('BT_EVENT_PRIVATE_KEY', '')
    try:
        key = load_pem_private_key(encoded.replace('\\n', '\n').encode(), password=None)
        if not isinstance(key, RSAPrivateKey):
            return None
        if not explicit:
            trusted = load_pem_public_key(settings.service_auth_public_key.encode())
            if not isinstance(trusted, RSAPublicKey) or key.public_key().public_numbers() != trusted.public_numbers():
                return None
    except (ValueError, TypeError, UnsupportedAlgorithm):
        return None
    return key


def create_app(settings=None):
    settings = settings or Settings()
    settings.auth_public_key = settings.auth_public_key.replace('\\n','\n')
    settings.service_auth_public_key = settings.service_auth_public_key.replace('\\n','\n')
    app = foundation_app(settings)
    app.state.data_request_producer_keys = data_request_producer_keys(settings)
    mount_listing_evidence(app)

    @app.exception_handler(CheckViolationError)
    async def evidence_constraint(request, error):
        if error.constraint_name != 'identity_current_application_evidence':
            raise error
        return await app.exception_handlers[PublicError](
            request, PublicError('incomplete_application', 'Complete evidence is required before approval.', status=409),
        )

    app.user_middleware[:] = [
        Middleware(IdentityRequestBudget, max_bytes=settings.request_body_limit)
        if middleware.cls is RequestBudget else middleware
        for middleware in app.user_middleware
    ]

    @app.middleware('http')
    async def private_requests(request, call_next):
        response = await call_next(request)
        if request.url.path.startswith('/v1/data-requests'):
            response.headers['Cache-Control'] = 'no-store'
        return response

    original = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app):
        async with AsyncExitStack() as resources:
            possession_clients = {}
            for domain in ('catalog', 'orders'):
                origin = (os.environ.get(f'BT_{domain.upper()}_API_URL')
                          or os.environ.get(f'BT_{domain.upper()}_URL')
                          or f'http://{domain}:8000')
                client = DependencyClient(domain, origin, timeout=1.2, concurrency=2)
                resources.push_async_callback(client.aclose)
                possession_clients[domain] = client
            key = data_request_signing_key(settings)
            clients = {}
            for domain in DATA_REQUEST_REMOTE_DOMAINS:
                origin = os.environ.get('BT_' + domain.upper().replace('-', '_') + '_API_URL', f'http://{domain}:8000')
                if origin and key is not None:
                    client = DependencyClient(domain, origin, timeout=1.2, concurrency=2)
                    resources.push_async_callback(client.aclose)
                    clients['data-request:' + domain] = client

            def headers(destination):
                if destination == 'data-request:identity':
                    return {}
                destination = destination.removeprefix('data-request:')
                now = datetime.now(timezone.utc)
                token = jwt.encode({'iss': settings.auth_issuer, 'aud': destination, 'sub': 'identity',
                    'type': 'service', 'iat': now, 'exp': now + timedelta(seconds=60)}, key, algorithm='RS256')
                return {'Authorization': 'Bearer ' + token}

            async with original(app):
                authority = ListingPossessionAuthority(
                    **possession_clients, command_pool=app.state.pool,
                    service_headers=headers if key is not None else None,
                )
                app.state.listing_possession_authority = authority
                # Keep release recovery active while the source reservation routes are deferred.
                app.state.possession_reservations = authority if key is not None else None
                for module in app.state.modules:
                    if module.id == 'L19.data-requests':
                        clients['data-request:identity'] = IdentityCommandClient(
                            app.state.pool, module.load('transport.py:consume_event'))
                        break
                app.state.data_request_relay = DataRequestRelay(app.state.pool, clients, headers=headers,
                                                          batch_size=9, concurrency=2)
                yield
    app.router.lifespan_context = lifespan
    return app
