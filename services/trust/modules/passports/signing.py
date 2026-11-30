"""The passport signing key and the checks made with its public half."""
import base64
import os
from uuid import NAMESPACE_URL, UUID, uuid5

from bt_contracts.trust.passports.v1 import ISSUER_ID, SAMPLE_ISSUER_ID, Signed, Summary, canonical
from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

ISSUERS = (ISSUER_ID, SAMPLE_ISSUER_ID)


def signing_key() -> Ed25519PrivateKey | None:
    """BT_PASSPORT_PRIVATE_KEY as an Ed25519 PEM, or None; passports are then unavailable."""
    raw = os.getenv('BT_PASSPORT_PRIVATE_KEY', '').replace('\\n', '\n').strip()
    if not raw:
        return None
    try:
        key = serialization.load_pem_private_key(raw.encode(), password=None)
    except (ValueError, TypeError, UnsupportedAlgorithm):
        return None
    return key if isinstance(key, Ed25519PrivateKey) else None


def public_bytes(key: Ed25519PrivateKey) -> bytes:
    return key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)


def key_id(public: bytes) -> UUID:
    return uuid5(NAMESPACE_URL, 'beirut-time.passports.key.' + public.hex())


def encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip('=')


def decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))


def sign(key: Ed25519PrivateKey, summary: Summary) -> Signed:
    return Signed(summary=summary, key_id=key_id(public_bytes(key)), signature=encode(key.sign(canonical(summary))))


def verified(document: Signed, public: bytes) -> bool:
    """True only for a pinned issuer's summary signed by exactly the named key."""
    if document.summary.issuer_id not in ISSUERS or document.key_id != key_id(public):
        return False
    try:
        Ed25519PublicKey.from_public_bytes(public).verify(decode(document.signature), canonical(document.summary))
    except (InvalidSignature, ValueError):
        return False
    return True
