import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_runtime.app.settings import Settings
from service_app import payment_notices

ROOT = next((p for p in Path(__file__).resolve().parents if (p / 'compose.yaml').is_file()), None)


def key_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption()).decode()
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return private, public


class Orders:
    def __init__(self):
        self.calls = []

    async def request(self, method, path, **kwargs):
        self.calls.append((method, path, kwargs))
        return SimpleNamespace(status_code=200)


class Records(logging.Handler):
    def __init__(self):
        super().__init__()
        self.seen = []

    def emit(self, record):
        self.seen.append(record)


class Database:
    def __init__(self, row):
        self.row, self.executed, self.acknowledged = row, [], None

    async def execute(self, query, *args):
        self.executed.append(query)

    async def fetch(self, query, *args):
        return [self.row]

    async def fetchval(self, query, *args):
        self.acknowledged = args[2]
        return self.row['event_id']


def held_receipt(monkeypatch):
    row = {'event_id': uuid4(), 'notice_id': uuid4(), 'order_id': uuid4(), 'buyer_id': uuid4(),
           'notified_at': datetime.now(timezone.utc), 'verified_delivery_recorded': True, 'attempts': 1}
    database = Database(row)

    @asynccontextmanager
    async def unit_of_work(pool):
        yield database

    monkeypatch.setattr(payment_notices, 'unit_of_work', unit_of_work)
    orders = Orders()
    app = SimpleNamespace(state=SimpleNamespace(pool=None, orders=orders, settings=Settings(database_url='postgresql://unused')))
    return app, orders, database


def compose_environment(service):
    yaml = pytest.importorskip('yaml')
    merged = {}
    for fragment in sorted((ROOT / 'infra/compose').glob('L*.yaml')):
        services = (yaml.safe_load(fragment.read_text()) or {}).get('services') or {}
        merged |= (services.get(service) or {}).get('environment') or {}
    return merged


@pytest.mark.asyncio
async def test_receipt_to_orders_is_signed_and_sent_when_the_key_is_configured(monkeypatch):
    private, public = key_pair()
    app, orders, database = held_receipt(monkeypatch)
    await payment_notices.tick(app, private)
    [(method, path, sent)] = orders.calls
    assert (method, path) == ('POST', '/internal/v3/payment-notices')
    assert sent['json']['event_id'] == str(database.row['event_id'])
    scheme, _, token = sent['headers']['Authorization'].partition(' ')
    claims = jwt.decode(token, public, algorithms=['RS256'], audience='orders', issuer='beirut-time-identity')
    assert scheme == 'Bearer' and (claims['sub'], claims['type']) == ('communications', 'service')
    assert database.acknowledged is True
    assert not any('l22_payment_notice_recovery' in query and 'INSERT' in query for query in database.executed)


@pytest.mark.asyncio
async def test_missing_signing_key_is_reported_and_the_receipt_stays_held(monkeypatch):
    app, orders, database = held_receipt(monkeypatch)
    records = Records()
    logger = logging.getLogger('beirut_time')
    logger.addHandler(records)
    try:
        await payment_notices.tick(app, None)
    finally:
        logger.removeHandler(records)
    assert orders.calls == []
    assert database.acknowledged is False
    assert any('INSERT INTO l22_payment_notice_recovery' in query for query in database.executed)
    [record] = [r for r in records.seen if r.getMessage() == 'payment_notice.signing_key_missing']
    assert record.levelno == logging.ERROR
    assert record.fields == {'setting': 'BT_SERVICE_AUTH_PRIVATE_KEY', 'held_for_recovery': 1}


@pytest.mark.skipif(ROOT is None, reason='Compose wiring is checked from the source tree')
def test_compose_gives_communications_its_service_signing_key():
    environment = compose_environment('communications')
    assert environment['BT_SERVICE_AUTH_PRIVATE_KEY'] == '${BT_SERVICE_AUTH_PRIVATE_KEY:-}'
    assert environment['BT_SERVICE_AUTH_PUBLIC_KEY'] == '${BT_SERVICE_AUTH_PUBLIC_KEY:-}'
