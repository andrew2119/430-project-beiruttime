"""My buying verifies the buyer's sign-in locally with the deployed key."""
import importlib.util
import re
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

ROOT = next((p for p in Path(__file__).resolve().parents if (p / 'compose.yaml').is_file()), None)
SETTING = re.compile(r'\$\{([A-Z0-9_]+):-([^}]*)\}')


def routes():
    name = 'test_buyer_workspace_routes'
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name('routes.py'),
                                                submodule_search_locations=[str(Path(__file__).parent)])
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def key_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption()).decode()
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return private, public


def deployed_environment(service, values):
    yaml = pytest.importorskip('yaml')
    merged = {}
    for fragment in sorted((ROOT / 'infra/compose').glob('L*.yaml')):
        services = (yaml.safe_load(fragment.read_text()) or {}).get('services') or {}
        merged |= (services.get(service) or {}).get('environment') or {}
    return {name: SETTING.sub(lambda m: values.get(m[1]) or m[2], str(value)) for name, value in merged.items()}


@pytest.mark.skipif(ROOT is None, reason='Compose wiring is checked from the source tree')
def test_my_buying_answers_for_a_signed_in_buyer_when_the_key_is_configured(monkeypatch, tmp_path):
    private, public = key_pair()
    environment = deployed_environment('communications', {'BT_AUTH_PUBLIC_KEY': public})
    settings = Settings(database_url='postgresql://unused', modules_path=tmp_path,
                        auth_public_key=environment.get('BT_AUTH_PUBLIC_KEY', ''))
    subject, session = uuid4(), 'buyer-session'
    now = int(time.time())
    token = jwt.encode({'sub': str(subject), 'sid': session, 'type': 'access', 'iss': settings.auth_issuer,
                        'aud': settings.auth_audience, 'iat': now, 'exp': now + 300}, private, algorithm='RS256')
    module = routes()
    principal = SimpleNamespace(roles=['buyer'], actor=SimpleNamespace(
        subject_id=subject, session_id=session, organization_id=None))
    peers = {'identity': 'identity', 'auction': 'auction', 'orders': 'orders'}
    monkeypatch.setattr(module, 'clients', lambda app: peers)
    monkeypatch.setattr(module, 'current_principal', AsyncMock(return_value=principal))
    monkeypatch.setattr(module, 'compose', AsyncMock(return_value={'orders': [], 'bids': []}))
    app = create_app(settings)
    app.include_router(module.router)
    response = TestClient(app).get('/v1/buyer-workspace', headers={'Authorization': 'Bearer ' + token})
    assert response.status_code == 200
    assert response.json() == {'orders': [], 'bids': []}
    module.compose.assert_awaited_once_with(subject, token, response.headers['X-Request-ID'], 'auction', 'orders')
