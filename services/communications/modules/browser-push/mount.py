"""Communications host for device notifications: identity, device capability, sealing and routes."""
import base64
import binascii
import hashlib
import json
import os
import re
import secrets
from urllib.parse import urlsplit
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from bt_bulkheads import Unavailable
from bt_runtime.principal import current_principal
from bt_contracts.comms.browser_push.models import Command
from .postgres import CURRENT_POOL, PostgresStore
from .routes import build_router
from .service import BrowserPush, Identity, Pending

COOKIE = 'bt_push_device'
COOKIE_PATH = '/api/web/v1/communications/v1/browser-push'
CAPABILITY = re.compile(r'^[A-Za-z0-9_-]{64}$')
# Only the browsers' own push services may receive a subscription.
# jmt17.google.com is the second address of the fcm.googleapis.com service: pre-release browser builds use it.
PUSH_HOSTS = frozenset({'fcm.googleapis.com', 'jmt17.google.com', 'updates.push.services.mozilla.com',
                        'web.push.apple.com'})
PUSH_SUFFIXES = ('.notify.windows.com', '.push.apple.com')


def allowed_endpoint(endpoint):
    try:
        parts = urlsplit(endpoint)
        port = parts.port
    except ValueError:
        return False
    host = (parts.hostname or '').lower()
    return (parts.scheme == 'https' and port in (None, 443) and not parts.username and not parts.password
            and (host in PUSH_HOSTS or host.endswith(PUSH_SUFFIXES)))


def sealing_key():
    try:
        key = base64.urlsafe_b64decode(os.environ.get('BT_PUSH_SEALING_KEY', '') + '==')
    except (binascii.Error, ValueError):
        raise Pending() from None
    if len(key) != 32:
        raise Pending()
    return key


def protect(value):
    nonce = secrets.token_bytes(12)
    sealed = AESGCM(sealing_key()).encrypt(nonce, value.encode(), b'l20-push-subscription')
    return 'v1.' + base64.urlsafe_b64encode(nonce + sealed).decode()


def reveal(value):
    if not isinstance(value, str) or not value.startswith('v1.'):
        raise Pending()
    try:
        raw = base64.urlsafe_b64decode(value[3:])
        return AESGCM(sealing_key()).decrypt(raw[:12], raw[12:], b'l20-push-subscription').decode()
    except (binascii.Error, ValueError, InvalidTag):
        raise Pending() from None


def canonical(value):
    if isinstance(value, list):
        return sorted((canonical(item) for item in value), key=lambda item: json.dumps(item, sort_keys=True))
    if isinstance(value, dict):
        return {key: canonical(item) for key, item in value.items()}
    return value


def access_revision(principal):
    """A device binds to the person's current grants; any change of grants unbinds it."""
    facts = principal.model_dump(mode='json', include={'roles', 'permissions', 'organizations', 'organization_grants'})
    digest = hashlib.sha256(json.dumps(canonical(facts), sort_keys=True).encode()).digest()
    return int.from_bytes(digest[:4], 'big') & 0x7FFFFFFF


async def current_identity(credential):
    client, token, request_id = credential
    try:
        principal = await current_principal(client, token, request_id)
    except (ValueError, TypeError):
        raise Pending() from None
    if isinstance(principal, Unavailable):
        raise Pending()
    organization = principal.actor.organization_id
    return Identity(str(principal.actor.subject_id), principal.actor.session_id, access_revision(principal),
                    None if organization is None else str(organization))


async def credential(request: Request):
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401, detail={'code': 'unauthorized'})
    # The store reads this request's pool; the route awaits this before any store work.
    CURRENT_POOL.set(getattr(request.app.state, 'pool', None))
    return request.app.state.identity, token, request.state.request_id


async def device_cookie(request: Request, response: Response):
    value = request.cookies.get(COOKIE)
    if not isinstance(value, str) or not CAPABILITY.fullmatch(value):
        value = secrets.token_urlsafe(48)
        response.set_cookie(COOKIE, value, max_age=365 * 24 * 3600, path=COOKIE_PATH,
                            secure=True, httponly=True, samesite='strict')
    request.state.push_device = value


async def device_capability(request: Request):
    return request.state.push_device


async def no_notice(identity, notice_id):
    # Until Inbox offers a current-notice read for delivery, every notice reads as absent.
    return None


async def no_delivery(subscription, payload, key):
    return 'pending'


service = BrowserPush(PostgresStore(), current_identity, no_notice, no_delivery, allowed_endpoint, protect, reveal)
router = APIRouter(dependencies=[Depends(device_cookie)])
router.include_router(build_router(service, Command, credential, device_capability,
                                   os.environ.get('BT_PUSH_APPLICATION_SERVER_KEY') or None))
