"""Offer news reaches the one party it names as an inbox notice: the seller hears an offer, the buyer its answer."""
import asyncio
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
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
from bt_contracts.comms.inbox.v2 import OFFER_NOTICE_KINDS
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PUBLIC = KEY.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
ISSUER = 'offer-notice-test'
KINDS = ('offer_received', 'offer_accepted', 'offer_declined', 'offer_countered')


class Connection:
    """Holds the notice rows the receiver writes, keyed the way the inbox table deduplicates them."""

    def __init__(self, ready):
        self.ready = ready
        self.notices = {}
        self.receipts = {}
        self.inbox = set()

    @asynccontextmanager
    async def transaction(self, **_):
        yield

    async def execute(self, sql, *args):
        if 'INSERT INTO l07_notices' in sql:
            row = dict(zip(('id', 'recipient_id', 'source', 'occurrence_id', 'kind', 'resource_id',
                            'resource_owner_id', 'resource_revision', 'event_time', 'required', 'sample'), args))
            self.notices.setdefault((row['recipient_id'], row['source'], row['occurrence_id']), row)
        elif 'INSERT INTO l22_notice_events' in sql:
            self.receipts[args[0]] = args[1]

    async def fetchval(self, sql, *args):
        if 'to_regclass' in sql:
            return self.ready
        if 'FROM l22_notice_events' in sql:
            return self.receipts.get(args[0])
        if sql.lstrip().startswith('INSERT INTO inbox'):
            if args[1] in self.inbox:
                return None
            self.inbox.add(args[1])
            return args[1]
        return None


class Pool:
    def __init__(self, ready):
        self.connection = Connection(ready)

    @asynccontextmanager
    async def acquire(self, **_):
        yield self.connection


def router():
    modules = Path(__file__).resolve().parents[1]
    return next(item for item in discover(modules) if item.id == 'L07.inbox').load('events.py:router')


def event(kind, **data):
    offer, person = uuid4(), uuid4()
    body = {'occurrence_id': f'offer:{offer}:{kind}:2', 'recipient_id': str(person), 'kind': kind,
            'resource_id': str(offer), 'resource_revision': 2, 'resource_owner_id': str(person),
            'event_time': datetime(2026, 11, 30, 9, tzinfo=timezone.utc).isoformat(), 'required': True, 'sample': True}
    return {'specversion': '1.0', 'id': str(uuid4()), 'type': 'pricing.offer-notice.v1', 'source': 'pricing',
            'subject': str(offer), 'time': body['event_time'], 'request_id': 'offer-notice', 'data': {**body, **data}}


async def deliver(envelope, pool, source='pricing'):
    app = FastAPI()
    app.include_router(router())
    app.state.settings = SimpleNamespace(service_auth_public_key=PUBLIC, auth_issuer=ISSUER)
    app.state.pool = pool

    @app.exception_handler(PublicError)
    async def public_error(request, error):
        return JSONResponse({'error': {'code': error.code}}, status_code=error.status)

    now = int(time.time())
    token = jwt.encode({'sub': source, 'iss': ISSUER, 'aud': 'communications', 'iat': now, 'exp': now + 60,
                        'type': 'service'}, KEY, algorithm='RS256')
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://communications') as client:
        return await client.post('/internal/v1/inbox/events', json=envelope, headers={'Authorization': 'Bearer ' + token})


def test_the_contract_names_exactly_the_four_offer_kinds():
    assert OFFER_NOTICE_KINDS == KINDS


@pytest.mark.parametrize('ready', [True, False], ids=['receipt-tables', 'shared-receipt'])
@pytest.mark.parametrize('kind', KINDS)
def test_offer_news_becomes_one_required_notice_for_its_one_party(kind, ready):
    # Regression: offer news was sent to a switched-off destination and the inbox refused offer kinds, so no notice arrived.
    pool, envelope = Pool(ready), event(kind)
    first = asyncio.run(deliver(envelope, pool))
    again = asyncio.run(deliver(envelope, pool))
    assert (first.status_code, first.json()) == (200, {'accepted': True})
    assert (again.status_code, again.json()) == (200, {'accepted': False})
    [notice] = pool.connection.notices.values()
    data = envelope['data']
    assert (notice['kind'], notice['source'], notice['occurrence_id']) == (kind, 'pricing', data['occurrence_id'])
    assert str(notice['recipient_id']) == str(notice['resource_owner_id']) == data['recipient_id']
    assert (str(notice['resource_id']), notice['resource_revision']) == (data['resource_id'], 2)
    assert notice['required'] is True and notice['sample'] is True


@pytest.mark.parametrize('ready', [True, False], ids=['receipt-tables', 'shared-receipt'])
@pytest.mark.parametrize('change', [
    {'resource_owner_id': str(uuid4())},
    {'subject': str(uuid4())},
], ids=['another-owner', 'another-offer'])
def test_offer_news_for_someone_else_or_another_offer_is_refused(change, ready):
    pool, envelope = Pool(ready), event('offer_received')
    envelope = {**envelope, 'subject': change['subject']} if 'subject' in change else \
        {**envelope, 'data': {**envelope['data'], **change}}
    response = asyncio.run(deliver(envelope, pool))
    assert response.status_code == 409
    assert pool.connection.notices == {}


@pytest.mark.parametrize('ready', [True, False], ids=['receipt-tables', 'shared-receipt'])
@pytest.mark.parametrize('data', [{'kind': 'outbid'}, {'resource_revision': None}, {'required': False},
                                  {'recipient_id': 'not-a-person'}], ids=['other-kind', 'no-revision', 'optional', 'bad-person'])
def test_offer_news_that_is_not_offer_news_is_refused(data, ready):
    pool = Pool(ready)
    response = asyncio.run(deliver(event('offer_accepted', **data), pool))
    assert response.status_code == 422
    assert pool.connection.notices == {}


def test_offer_news_from_another_service_is_refused():
    pool = Pool(True)
    response = asyncio.run(deliver({**event('offer_received'), 'source': 'orders'}, pool, source='orders'))
    assert response.status_code == 403
    assert pool.connection.notices == {}
