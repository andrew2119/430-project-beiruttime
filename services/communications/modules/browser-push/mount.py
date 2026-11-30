"""Communications host for device notifications: identity, device capability, sealing and routes."""
import base64
import binascii
import hashlib
import json
import os
import re
import secrets
import time
from dataclasses import dataclass, field
from datetime import timedelta, timezone
from urllib.parse import urlsplit
from uuid import UUID
import asyncpg
import jwt
from pydantic import ValidationError
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from bt_bulkheads import Unavailable
from bt_runtime.principal import CurrentPrincipal, current_principal
from bt_contracts.comms.browser_push.models import Command
from .postgres import CURRENT_POOL, PostgresStore
from .routes import build_router
from .service import BrowserPush, Identity, Pending
from .webpush import WebPush

COOKIE = 'bt_push_device'
COOKIE_PATH = '/api/web/v1/communications/v1/browser-push'
CAPABILITY = re.compile(r'^[A-Za-z0-9_-]{64}$')
# Only the browsers' own push services may receive a subscription.
# jmt17.google.com is the second address of the fcm.googleapis.com service: pre-release browser builds use it.
PUSH_HOSTS = frozenset({'fcm.googleapis.com', 'jmt17.google.com', 'updates.push.services.mozilla.com',
                        'web.push.apple.com'})
PUSH_SUFFIXES = ('.notify.windows.com', '.push.apple.com')


def push_host(host):
    host = host.lower()
    return host in PUSH_HOSTS or host.endswith(PUSH_SUFFIXES)


def allowed_endpoint(endpoint):
    try:
        parts = urlsplit(endpoint)
        port = parts.port
    except ValueError:
        return False
    host = (parts.hostname or '').lower()
    return (parts.scheme == 'https' and port in (None, 443) and not parts.username and not parts.password
            and push_host(host))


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


@dataclass(frozen=True)
class Admission:
    """The delivery worker's credential: the bound actor and session, admitted fresh by Identity on each use."""
    client: object = field(repr=False)
    actor: str
    session: str


def service_token(audience):
    key = os.environ.get('BT_SERVICE_AUTH_PRIVATE_KEY', '').replace('\\n', '\n')
    if not key:
        raise Pending()
    now = int(time.time())
    return jwt.encode({'sub': 'communications', 'type': 'service', 'iss': os.environ.get('BT_AUTH_ISSUER', 'beirut-time-identity'),
                       'aud': audience, 'iat': now, 'exp': now + 60}, key, algorithm='RS256')


async def admitted(admission):
    """The session's current access from Identity, or None once the session or the account is no longer live."""
    try:
        actor, session = UUID(admission.actor), UUID(admission.session)
    except ValueError:
        return None
    response = await admission.client.request('GET', f'/internal/v1/push-admission/{actor}/{session}',
                                              headers={'Authorization': 'Bearer ' + service_token('identity')})
    if isinstance(response, Unavailable):
        raise Pending()
    if response.status_code == 404:
        return None
    if response.status_code != 200:
        # A refused service token is a setup fault on our side, never the person's lost access.
        raise Pending()
    try:
        principal = CurrentPrincipal.model_validate(response.json())
    except (ValueError, ValidationError):
        raise Pending() from None
    if str(principal.actor.subject_id) != str(actor) or principal.actor.session_id != str(session):
        return None
    return principal


async def current_identity(credential):
    if isinstance(credential, Admission):
        principal = await admitted(credential)
        if principal is None:
            return None
    else:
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


# Inbox kinds that reach a device, under the device alert's own names. Inbox has no win or
# message notice yet; when it gains one, it is added here and nowhere else.
ALERT_KINDS = {'outbid': 'outbid', 'payment_required': 'action_needed'}
# An alert is worth a device's attention for this long after Inbox committed it.
ALERT_WINDOW = timedelta(minutes=30)


async def current_notice(identity, notice_id):
    """browser-push.inbox.v1: the committed personal notice as it stands now, or None."""
    pool = CURRENT_POOL.get()
    if pool is None:
        raise Pending()
    try:
        notice = UUID(notice_id)
    except ValueError:
        return None
    try:
        row = await pool.fetchrow('''SELECT recipient_id,resource_owner_id,kind,received_at,cleared_at
            FROM l07_notices WHERE id=$1''', notice)
    except (asyncpg.PostgresError, asyncpg.InterfaceError) as error:
        raise Pending() from error
    if row is None or str(row['recipient_id']) != identity.actor or row['resource_owner_id'] != row['recipient_id']:
        return None
    kind = ALERT_KINDS.get(row['kind'])
    if kind is None:
        return None
    return {'schema_version': 'browser-push.inbox.v1', 'recipient_id': str(row['recipient_id']),
            'available': row['cleared_at'] is None, 'kind': kind,
            'expires_at': (row['received_at'] + ALERT_WINDOW).astimezone(timezone.utc).isoformat()}


async def no_delivery(subscription, payload, key):
    return 'pending'


# Read once at startup: without both halves of one key pair, delivery stays off.
sender = WebPush.from_environment(allowed_endpoint, push_host)
service = BrowserPush(PostgresStore(), current_identity, current_notice, sender or no_delivery,
                      allowed_endpoint, protect, reveal)
router = APIRouter(dependencies=[Depends(device_cookie)])
router.include_router(build_router(service, Command, credential, device_capability,
                                   os.environ.get('BT_PUSH_APPLICATION_SERVER_KEY') or None, sender is not None))
