"""Separate private data-request ingress and its bounded body budget."""

import re
from uuid import uuid4

import jwt
from bt_contracts_core.errors import error_body
from fastapi import Request
from starlette.responses import JSONResponse

from bt_runtime.request_budget import RequestBudget

POSSESSION_SUBMISSION = re.compile(r'/v1/private-seller/listings/[^/]+/possession/submissions')
EVENT_PATH = '/internal/v1/data-request-events'
EVENT_BODY_LIMIT = 4 * ((25 * 1024 * 1024 + 2) // 3) + 4096


DATA_REQUEST_REMOTE_DOMAINS = (
    'catalog', 'auction', 'pricing', 'orders', 'eligibility',
    'service-operations', 'communications', 'trust',
)
PRODUCER_DOMAINS = ('identity', *DATA_REQUEST_REMOTE_DOMAINS)
AUTH_ERRORS = {
    401: ('unauthorized', 'Sign in to continue.'),
    403: ('forbidden', 'Access denied.'),
    503: ('unavailable', 'Service is temporarily unavailable.'),
}


def authenticate_producer(request):
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        return None, 401
    try:
        # The unsigned subject selects a key only. Authority comes from verification.
        producer = jwt.decode(token, options={'verify_signature': False}).get('sub')
        if producer not in PRODUCER_DOMAINS:
            return None, 403
        key = request.app.state.data_request_producer_keys.get(producer)
        if key is None:
            return None, 503
        settings = request.app.state.settings
        claims = jwt.decode(token, key, algorithms=['RS256'],
            issuer=settings.auth_issuer, audience=settings.service_name,
            options={'require': ['exp', 'iat', 'iss', 'aud', 'sub', 'type']})
    except (jwt.InvalidTokenError, ValueError, TypeError):
        return None, 401
    if claims['type'] != 'service' or claims['sub'] != producer:
        return None, 403
    return producer, None


class IdentityRequestBudget:
    def __init__(self, app, max_bytes):
        self.possession = RequestBudget(app, max_bytes=max(max_bytes, 1536 * 1024))
        self.standard = RequestBudget(app, max_bytes=max_bytes)
        self.data_requests = RequestBudget(app, max_bytes=EVENT_BODY_LIMIT)

    async def __call__(self, scope, receive, send):
        budget = self.standard
        if scope.get('method') == 'POST':
            path = scope.get('path', '')
            if path == EVENT_PATH:
                request = Request(scope)
                producer, status = authenticate_producer(request)
                if status is not None:
                    candidate = request.headers.get('X-Request-ID', '')
                    request_id = candidate if re.fullmatch(r'[A-Za-z0-9_-]{1,64}', candidate) else uuid4().hex
                    code, message = AUTH_ERRORS[status]
                    response = JSONResponse(error_body(code, message, request_id), status_code=status,
                        headers={'X-Request-ID': request_id, 'Cache-Control': 'no-store',
                                 'X-Content-Type-Options': 'nosniff'})
                    return await response(scope, receive, send)
                request.state.data_request_producer = producer
                budget = self.data_requests
            elif POSSESSION_SUBMISSION.fullmatch(path):
                budget = self.possession
        await budget(scope, receive, send)
