"""Catalog acknowledges the events whose contract gives it no action, and only those."""
import time
from uuid import uuid4

import httpx
import jwt
import pytest
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

pytest_plugins = ['bt_runtime.testing']

EVENTS = '/internal/v1/events'
AUCTION_EVENTS = '/internal/v1/auction/events'
RECEIPT_ONLY = [
    ('auction.opened.v1', 'auction'),
    ('auction.rules-updated.v1', 'auction'),
    ('eligibility.consent-recorded.v1', 'eligibility'),
    ('orders.watch-registered.v1', 'orders'),
    ('orders.reserved.v1', 'orders'),
    ('orders.fenced.v1', 'orders'),
    ('orders.state-changed.v1', 'orders'),
    ('orders.intake-recorded.v1', 'orders'),
    ('orders.commitment-expired.v3', 'orders'),
]
# Where each sender really posts: Auction uses Catalog's scoped route, everyone else the shared one.
SENT_TO = {kind: AUCTION_EVENTS if source == 'auction' else EVENTS for kind, source in RECEIPT_ONLY}


def envelope(kind, source):
    return {'id': str(uuid4()), 'type': kind, 'source': source, 'subject': str(uuid4()),
            'request_id': 'receipt', 'data': {'revision': 1}}


@pytest.mark.asyncio
async def test_receipt_only_events_are_acknowledged_once_and_change_nothing(database_access):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
                                           serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    settings = Settings(database_url=database_access.runtime_url, service_name='catalog',
                        service_auth_public_key=public)
    app = create_app(settings)
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)

    def post(client, path, event):
        now = int(time.time())
        token = jwt.encode({'sub': event['source'], 'type': 'service', 'iss': settings.auth_issuer,
                            'aud': 'catalog', 'iat': now, 'exp': now + 60}, key, algorithm='RS256')
        return client.post(path, json=event, headers={'Authorization': 'Bearer ' + token})

    async def state():
        return [await pool.fetchval(f'SELECT count(*) FROM {table}')
                for table in ('catalog_listings', 'catalog_moderation_cases', 'outbox')]

    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')
    try:
        before = await state()
        received = []
        for kind, source in RECEIPT_ONLY:
            event = envelope(kind, source)
            first = await post(client, SENT_TO[kind], event)
            assert (kind, first.status_code, first.text) == (kind, 200, '{"accepted":true}')
            # The same event again is a no-op, not an error.
            again = await post(client, SENT_TO[kind], event)
            assert (kind, again.status_code, again.json()) == (kind, 200, {'accepted': False})
            received.append(event['id'])
        # Each receipt is recorded once, under its sender, and nothing else in Catalog moved.
        rows = await pool.fetch('SELECT event_id::text, source FROM inbox WHERE event_id = ANY($1::uuid[])', received)
        assert sorted(row['event_id'] for row in rows) == sorted(received)
        assert await state() == before
        # A type only the right sender may send: another service's claim of it is still refused.
        impostor = await post(client, SENT_TO['orders.reserved.v1'], envelope('orders.reserved.v1', 'auction'))
        assert impostor.status_code == 403
    finally:
        await client.aclose()
        await pool.close()


@pytest.mark.asyncio
async def test_a_withdrawal_request_is_not_a_receipt_only_type(database_access):
    # Catalog has a duty on it (fence, then acknowledge), so it never joins the list above: the fence handler judges it.
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
                                           serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    settings = Settings(database_url=database_access.runtime_url, service_name='catalog',
                        service_auth_public_key=public)
    app = create_app(settings)
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')
    try:
        now = int(time.time())
        token = jwt.encode({'sub': 'eligibility', 'type': 'service', 'iss': settings.auth_issuer,
                            'aud': 'catalog', 'iat': now, 'exp': now + 60}, key, algorithm='RS256')
        event = envelope('eligibility.consent-withdrawal-requested.v1', 'eligibility')
        headers = {'Authorization': 'Bearer ' + token}
        # The shared route has the real fence handler for it, so an empty request is judged, never just acknowledged.
        answer = await client.post(EVENTS, json=event, headers=headers)
        assert answer.status_code == 422
        # Auction's route takes only Auction's two snapshots.
        answer = await client.post(AUCTION_EVENTS, json=event, headers=headers)
        assert answer.status_code in (403, 404)
        assert await pool.fetchval('SELECT count(*) FROM inbox WHERE event_id=$1::uuid', event['id']) == 0
    finally:
        await client.aclose()
        await pool.close()
