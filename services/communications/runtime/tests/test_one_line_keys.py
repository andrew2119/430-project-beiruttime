"""Deployed keys arrive as one-line values with escaped newlines."""
import asyncio
import importlib
import sys
import time
import types
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import APIRouter, Depends
from fastapi.testclient import TestClient
from bt_runtime.app.auth import require_principal
from bt_runtime.app.settings import Settings
from service_app import main, payment_notices

ROOT = next((p for p in Path(__file__).resolve().parents if (p / 'compose.yaml').is_file()), None)
MODULES = Path(__file__).resolve().parents[2] / 'modules'


def key_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption()).decode()
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return private, public


def one_line(pem):
    return pem.replace('\n', '\\n')


def module(folder, name):
    package = 'test_one_line_' + folder.replace('-', '_')
    if package not in sys.modules:
        holder = types.ModuleType(package)
        holder.__path__ = [str(MODULES / folder)]
        sys.modules[package] = holder
    return importlib.import_module(package + '.' + name)


def worker_app():
    return SimpleNamespace(state=SimpleNamespace(pool=None, settings=Settings(database_url='postgresql://unused')))


def test_one_line_public_keys_verify_buyer_and_service_tokens(tmp_path):
    user_private, user_public = key_pair()
    service_private, service_public = key_pair()
    app = main.create_app(Settings(database_url='postgresql://unused', modules_path=tmp_path,
        auth_public_key=one_line(user_public), service_auth_public_key=one_line(service_public)))
    router = APIRouter()

    @router.get('/v1/example')
    async def example():
        return {}

    app.include_router(router, dependencies=[Depends(require_principal)])
    settings, now = app.state.settings, int(time.time())
    buyer = jwt.encode({'sub': str(uuid4()), 'sid': 'buyer-session', 'type': 'access', 'iss': settings.auth_issuer,
        'aud': settings.auth_audience, 'iat': now, 'exp': now + 300}, user_private, algorithm='RS256')
    response = TestClient(app).get('/v1/example', headers={'Authorization': 'Bearer ' + buyer})
    assert response.status_code == 200
    service = jwt.encode({'sub': 'orders', 'type': 'service', 'iss': settings.auth_issuer, 'aud': 'communications',
        'iat': now, 'exp': now + 60}, service_private, algorithm='RS256')
    event = SimpleNamespace(source='orders', type='orders.payment-action-required.v3')
    payment_notices.authorize(event, SimpleNamespace(app=app, headers={'Authorization': 'Bearer ' + service}))


@pytest.mark.asyncio
async def test_payment_notices_sign_with_a_one_line_private_key(monkeypatch):
    private, public = key_pair()
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', one_line(private))
    stop, used = asyncio.Event(), []

    async def tick(app, key):
        used.append(key)
        stop.set()

    monkeypatch.setattr(payment_notices, 'tick', tick)
    app = worker_app()
    app.routes = [SimpleNamespace(path='/internal/v3/payment-events', endpoint=payment_notices.receive)]
    await payment_notices.run(app, stop)
    assert used == [private]


@pytest.mark.asyncio
async def test_inbox_receipts_sign_with_a_one_line_private_key(monkeypatch):
    private, public = key_pair()
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', one_line(private))
    receipts = module('inbox', 'receipts')
    stop, sent = asyncio.Event(), []

    async def tick(pool, orders, headers):
        sent.append(headers())
        stop.set()

    monkeypatch.setattr(receipts, 'tick', tick)
    await receipts.run(worker_app(), stop)
    scheme, _, token = sent[0]['Authorization'].partition(' ')
    claims = jwt.decode(token, public, algorithms=['RS256'], audience='orders', issuer='beirut-time-identity')
    assert scheme == 'Bearer' and claims['sub'] == 'communications'


@pytest.mark.asyncio
async def test_bid_notices_sign_with_a_one_line_private_key(monkeypatch):
    private, public = key_pair()
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', one_line(private))
    workers = module('bid-notices', 'workers')
    used = []

    class Signed(Exception):
        pass

    def encode(claims, key, algorithm):
        used.append(key)
        raise Signed

    class Database:
        async def fetch(self, query, *args):
            return [{'id': uuid4(), 'recipient_id': uuid4()}]

    class Pool:
        @asynccontextmanager
        async def acquire(self):
            yield Database()

    monkeypatch.setattr(workers, 'jwt', SimpleNamespace(encode=encode))
    monkeypatch.setattr(workers, 'dto', lambda row: {})
    app = worker_app()
    app.state.pool = Pool()
    with pytest.raises(Signed):
        await workers.bridge(app, asyncio.Event())
    assert used == [private]


@pytest.mark.skipif(ROOT is None, reason='Compose wiring is checked from the source tree')
def test_compose_gives_communications_the_payment_notice_operator():
    yaml = pytest.importorskip('yaml')
    merged = {}
    for fragment in sorted((ROOT / 'infra/compose').glob('L*.yaml')):
        services = (yaml.safe_load(fragment.read_text()) or {}).get('services') or {}
        merged |= (services.get('communications') or {}).get('environment') or {}
    assert merged['BT_PAYMENT_NOTICE_OPERATOR_ID'] == '${BT_PAYMENT_NOTICE_OPERATOR_ID:-}'
