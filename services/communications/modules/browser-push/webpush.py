"""Standard Web Push: a VAPID-signed request carrying an aes128gcm-encrypted payload (RFC 8291, 8292, 8188).

Endpoints, subscription keys and the signing key never reach a log, a receipt or an error message.
"""
import base64
import binascii
import hashlib
import json
import logging
import os
import secrets
import time
from urllib.parse import urlsplit
import httpx
import jwt
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

PRIVATE_KEY = 'BT_PUSH_VAPID_PRIVATE_KEY'
PUBLIC_KEY = 'BT_PUSH_APPLICATION_SERVER_KEY'
SUBJECT = 'BT_PUSH_SUBJECT'
# A contact address is optional for most push services; this reserved name says "no contact given".
DEFAULT_SUBJECT = 'https://beirut-time.invalid'
RECORD_SIZE = 4096
TIME_TO_LIVE = 1800


def b64decode(value):
    return base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))


def b64encode(value):
    return base64.urlsafe_b64encode(value).rstrip(b'=').decode()


class _QuietPushRequests(logging.Filter):
    """The HTTP client logs every request line; a push request line carries the device's endpoint."""

    def __init__(self, hosts):
        super().__init__()
        self.hosts = hosts

    def filter(self, record):
        for value in record.args if isinstance(record.args, tuple) else ():
            host = getattr(value, 'host', None)
            if isinstance(host, str) and self.hosts(host):
                return False
        return True


def encrypt(subscription, payload):
    """One aes128gcm record for this subscription; a fresh sender key and salt every time."""
    receiver = b64decode(subscription['p256dh'])
    auth = b64decode(subscription['auth'])
    if len(receiver) != 65 or len(auth) != 16:
        raise ValueError('subscription keys')
    receiver_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), receiver)
    sender = ec.generate_private_key(ec.SECP256R1())
    sender_public = sender.public_key().public_bytes(serialization.Encoding.X962,
                                                     serialization.PublicFormat.UncompressedPoint)
    shared = sender.exchange(ec.ECDH(), receiver_key)
    material = HKDF(hashes.SHA256(), 32, auth, b'WebPush: info\x00' + receiver + sender_public).derive(shared)
    salt = secrets.token_bytes(16)
    key = HKDF(hashes.SHA256(), 16, salt, b'Content-Encoding: aes128gcm\x00').derive(material)
    nonce = HKDF(hashes.SHA256(), 12, salt, b'Content-Encoding: nonce\x00').derive(material)
    # A single, final record: the payload, then the last-record delimiter.
    sealed = AESGCM(key).encrypt(nonce, payload + b'\x02', None)
    return salt + RECORD_SIZE.to_bytes(4, 'big') + bytes([len(sender_public)]) + sender_public + sealed


class WebPush:
    """The delivery port: answers sent, gone, denied, pending or failed, and never raises on a reply."""

    def __init__(self, private_key, application_server_key, allowed_endpoint, subject=DEFAULT_SUBJECT, transport=None):
        self.private_key, self.application_server_key = private_key, application_server_key
        self.allowed_endpoint, self.subject, self.transport = allowed_endpoint, subject, transport

    @classmethod
    def from_environment(cls, allowed_endpoint, hosts, environ=None, transport=None):
        """The configured sender, or None: delivery stays off unless both halves of one key pair are set."""
        environ = os.environ if environ is None else environ
        public = environ.get(PUBLIC_KEY) or ''
        private = environ.get(PRIVATE_KEY) or ''
        if not public or not private:
            return None
        try:
            scalar = b64decode(private)
            if len(scalar) != 32:
                return None
            key = ec.derive_private_key(int.from_bytes(scalar, 'big'), ec.SECP256R1())
        except (binascii.Error, ValueError):
            return None
        derived = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        try:
            if b64decode(public) != derived:
                # A private key that does not match the key browsers subscribed with can never deliver.
                return None
        except (binascii.Error, ValueError):
            return None
        subject = environ.get(SUBJECT) or DEFAULT_SUBJECT
        if not subject.startswith(('https://', 'mailto:')):
            subject = DEFAULT_SUBJECT
        quiet = logging.getLogger('httpx')
        if not any(isinstance(item, _QuietPushRequests) for item in quiet.filters):
            quiet.addFilter(_QuietPushRequests(hosts))
        return cls(key, b64encode(derived), allowed_endpoint, subject, transport)

    def authorization(self, endpoint):
        parts = urlsplit(endpoint)
        token = jwt.encode({'aud': f'{parts.scheme}://{parts.netloc}', 'exp': int(time.time()) + 12 * 3600,
                            'sub': self.subject}, self.private_key, algorithm='ES256')
        return f'vapid t={token}, k={self.application_server_key}'

    async def __call__(self, subscription, payload, delivery_key):
        endpoint = subscription.get('endpoint') if isinstance(subscription, dict) else None
        if not isinstance(endpoint, str) or not self.allowed_endpoint(endpoint):
            return 'failed'
        try:
            body = encrypt(subscription, json.dumps(payload, separators=(',', ':')).encode())
        except (KeyError, TypeError, ValueError, binascii.Error):
            return 'failed'
        headers = {'Authorization': self.authorization(endpoint), 'Content-Encoding': 'aes128gcm',
                   'Content-Type': 'application/octet-stream', 'TTL': str(TIME_TO_LIVE), 'Urgency': 'high',
                   # The same delivery key names the same topic, so a retry after a lost answer
                   # replaces the undelivered copy at the push service instead of adding a second.
                   'Topic': b64encode(hashlib.sha256(delivery_key.encode()).digest())[:32]}
        try:
            async with httpx.AsyncClient(timeout=2.5, follow_redirects=False, transport=self.transport) as client:
                response = await client.post(endpoint, content=body, headers=headers)
        except httpx.HTTPError:
            return 'pending'
        status = response.status_code
        if status in (200, 201, 202):
            return 'sent'
        if status in (404, 410):
            return 'gone'
        if status in (401, 403):
            return 'denied'
        if status == 429 or status >= 500:
            return 'pending'
        return 'failed'
