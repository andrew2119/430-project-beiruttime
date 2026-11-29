import time
from pathlib import Path
from types import SimpleNamespace

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_runtime.app.settings import Settings
from service_app import peers

ROOT = next((p for p in Path(__file__).resolve().parents if (p / 'compose.yaml').is_file()), None)


def key_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption()).decode()
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return private, public


class Peer:
    def __init__(self):
        self.calls = []

    async def request(self, method, path, **kwargs):
        self.calls.append((method, path, kwargs))
        return SimpleNamespace(status_code=200, json=lambda: {'ok': True})


def request(public='', token=None):
    settings = Settings(database_url='postgresql://unused', service_auth_public_key=public)
    headers = {'authorization': 'Bearer ' + token} if token else {}
    return SimpleNamespace(headers=headers, state=SimpleNamespace(request_id='pricing-keys'),
        app=SimpleNamespace(state=SimpleNamespace(settings=settings, orders=Peer())))


def compose_environment(service):
    yaml = pytest.importorskip('yaml')
    merged = {}
    for fragment in sorted((ROOT / 'infra/compose').glob('L*.yaml')):
        services = (yaml.safe_load(fragment.read_text()) or {}).get('services') or {}
        merged |= (services.get(service) or {}).get('environment') or {}
    return merged


def test_internal_call_to_pricing_is_accepted_with_a_signed_service_token():
    private, public = key_pair()
    now = int(time.time())
    token = jwt.encode({'sub': 'orders', 'type': 'service', 'iss': 'beirut-time-identity', 'aud': 'pricing',
                        'iat': now, 'exp': now + 60}, private, algorithm='RS256')
    assert peers.service(request(public, token), {'orders'}) == 'orders'


@pytest.mark.asyncio
async def test_pricing_signs_its_outgoing_calls(monkeypatch):
    private, public = key_pair()
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', private)
    incoming = request()
    assert await peers.call(incoming, 'orders', 'GET', '/internal/v1/example', internal=True) == {'ok': True}
    [(_, _, sent)] = incoming.app.state.orders.calls
    scheme, _, token = sent['headers']['Authorization'].partition(' ')
    claims = jwt.decode(token, public, algorithms=['RS256'], audience='orders', issuer='beirut-time-identity')
    assert scheme == 'Bearer' and (claims['sub'], claims['type']) == ('pricing', 'service')


@pytest.mark.skipif(ROOT is None, reason='Compose wiring is checked from the source tree')
def test_compose_gives_pricing_both_service_keys_and_trust_and_service_operations_the_public_key():
    pricing = compose_environment('pricing')
    assert pricing['BT_SERVICE_AUTH_PUBLIC_KEY'] == '${BT_SERVICE_AUTH_PUBLIC_KEY:-}'
    assert pricing['BT_SERVICE_AUTH_PRIVATE_KEY'] == '${BT_SERVICE_AUTH_PRIVATE_KEY:-}'
    for service in ('trust', 'service-operations'):
        assert compose_environment(service)['BT_SERVICE_AUTH_PUBLIC_KEY'] == '${BT_SERVICE_AUTH_PUBLIC_KEY:-}'
