"""Care directory, movement and brand option events reach Communications as receipts, never as invented notices."""
import asyncio
import json
import time
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from bt_contracts.catalog.options import events as option_contract
from bt_contracts.service.directory import events as care_contract
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PUBLIC = KEY.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
ISSUER = 'care-events-test'
CARE_FIXTURES = Path(care_contract.__file__).with_name('fixtures')
OPTION_FIXTURES = Path(option_contract.__file__).with_name('fixtures')
RECEIPT_EVENTS = [CARE_FIXTURES / (name + '.v1.json') for name in
                  ('directory-published', 'directory-choice-saved', 'movement-published', 'movement-selected')] + \
                 [OPTION_FIXTURES / (name + '.v1.json') for name in
                  ('brand-option-published', 'brand-selection-saved', 'brand-reference-saved')]


class Connection:
    def __init__(self, ready=True):
        self.statements = []
        self.ready = ready
        self.received = set()

    @asynccontextmanager
    async def transaction(self, **_):
        yield

    async def execute(self, sql, *args):
        self.statements.append(' '.join(sql.split()))

    async def fetchval(self, sql, *args):
        if 'to_regclass' in sql:
            return self.ready
        if sql.lstrip().startswith('INSERT INTO inbox'):
            # The shared event receipt: a repeated event ID is not newly accepted.
            self.statements.append(' '.join(sql.split()))
            if args[1] in self.received:
                return None
            self.received.add(args[1])
            return args[1]
        return None


class Pool:
    def __init__(self, ready=True):
        self.connection = Connection(ready)

    @asynccontextmanager
    async def acquire(self, **_):
        yield self.connection


def inbox_events_router():
    modules = Path(__file__).resolve().parents[1]
    module = next(item for item in discover(modules) if item.id == 'L07.inbox')
    return module.load('events.py:router')


def token(source):
    now = int(time.time())
    return jwt.encode({'sub': source, 'iss': ISSUER, 'aud': 'communications', 'iat': now, 'exp': now + 60,
        'type': 'service'}, KEY, algorithm='RS256')


def envelope(fixture, **data):
    event = json.loads(fixture.read_text())
    return {**event, 'id': str(uuid4()), 'data': {**event['data'], **data}}


async def deliver(event, source=None, pool=None):
    app = FastAPI()
    app.include_router(inbox_events_router())
    app.state.settings = SimpleNamespace(service_auth_public_key=PUBLIC, auth_issuer=ISSUER)
    app.state.pool = pool or Pool()

    @app.exception_handler(PublicError)
    async def public_error(request, error):
        return JSONResponse({'error': {'code': error.code}}, status_code=error.status)

    headers = {'Authorization': 'Bearer ' + token(source or event['source'])}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://communications') as client:
        response = await client.post('/internal/v1/inbox/events', json=event, headers=headers)
    return response, app.state.pool.connection.statements


def test_care_and_brand_option_events_are_received_not_refused():
    # The directory, movement and option producers retry a refused event forever; each must be accepted once as a receipt.
    assert {json.loads(fixture.read_text())['type'] for fixture in RECEIPT_EVENTS} == \
        {*care_contract.PRODUCERS, *option_contract.EVENT_TYPES}
    for fixture in RECEIPT_EVENTS:
        name = fixture.name
        response, statements = asyncio.run(deliver(envelope(fixture)))
        assert response.status_code == 200, name
        assert response.json() == {'accepted': True}, name
        # The only write is the receipt itself; no notice row is created for anyone.
        assert [statement for statement in statements if statement.startswith('INSERT')] == \
            ['INSERT INTO l22_notice_events VALUES($1,$2)'], name


def test_care_and_brand_option_events_are_received_without_the_notice_receipt_tables():
    # Regression: where the notice receipt tables are not set up, a receipt-only event was answered 503 and retried forever.
    for fixture in RECEIPT_EVENTS:
        pool, event = Pool(ready=False), envelope(fixture)
        first, _ = asyncio.run(deliver(event, pool=pool))
        again, _ = asyncio.run(deliver(event, pool=pool))
        assert (first.status_code, first.json()) == (200, {'accepted': True}), fixture.name
        assert (again.status_code, again.json()) == (200, {'accepted': False}), fixture.name
        assert {str(item) for item in pool.connection.received} == {event['id']}, fixture.name
        # Only the shared receipt is written; no notice row is created for anyone.
        assert not any('l22_' in statement or 'l07_notices' in statement for statement in pool.connection.statements), fixture.name


def test_care_event_from_another_service_is_still_refused():
    for fixture, other in ((RECEIPT_EVENTS[0], 'catalog'), (RECEIPT_EVENTS[-1], 'service-operations')):
        response, statements = asyncio.run(deliver({**envelope(fixture), 'source': other}))
        assert response.status_code == 403, fixture.name
        assert statements == [], fixture.name


@pytest.mark.parametrize('fixture', [RECEIPT_EVENTS[1], RECEIPT_EVENTS[5]], ids=lambda fixture: fixture.stem)
@pytest.mark.parametrize('data', [{'recipient_id': str(uuid4())}, {'revision': 0}, {'revision': True},
                                  {'resource_id': 'not-a-reference'}])
@pytest.mark.parametrize('ready', [True, False], ids=['receipt-tables', 'shared-receipt'])
def test_care_event_with_a_recipient_or_invalid_reference_is_refused(fixture, data, ready):
    response, statements = asyncio.run(deliver(envelope(fixture, **data), pool=Pool(ready)))
    assert response.status_code == 422
    assert not any('l22_notice_events' in statement or 'l07_notices' in statement for statement in statements)
