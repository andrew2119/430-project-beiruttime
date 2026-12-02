"""Eligibility lists the buyer-accepted brand quotes an operator may review for a grant.

Regression for F46/F47: no service told Eligibility which quote a brand request accepted, so no
quote-bound grant could be issued and Catalog's Approve and Reject stayed unavailable.
"""
import json
import time
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from service_app.main import create_app

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                        serialization.NoEncryption()).decode()
PUBLIC = KEY.public_key().public_bytes(serialization.Encoding.PEM,
                                       serialization.PublicFormat.SubjectPublicKeyInfo).decode()
ISSUER = 'beirut-time-identity'
PATH = '/internal/v1/brand-quotes/accepted'
# The buyer's acceptance time, set by the test so the list must report the decision time, not quote creation.
DECIDED = datetime(2026, 11, 30, 10, 0, tzinfo=timezone.utc)


def peer(sender, audience='pricing'):
    now = int(time.time())
    token = jwt.encode({'sub': sender, 'type': 'service', 'iss': ISSUER, 'aud': audience, 'iat': now, 'exp': now + 60},
                       PEM, algorithm='RS256')
    return {'Authorization': 'Bearer ' + token}


async def quote(owner, *, kind='brand', state='accepted', decision='accepted', payable=125_000, decided=DECIDED):
    row = {'id': uuid4(), 'source': uuid4(), 'buyer': uuid4(), 'organization': uuid4()}
    await owner.execute(
        "INSERT INTO l14_assessed_quotes(id,kind,source_id,source_revision,buyer_id,organization_id,author_id,revision,"
        "snapshot,state,expires_at) VALUES($1,$2,$3,1,$4,$5,$6,1,$7::jsonb,$8,now()+interval '1 day')",
        row['id'], kind, row['source'], row['buyer'], row['organization'], uuid4(),
        json.dumps({'revision': 1, 'currency': 'USD'}), state)
    if decision:
        await owner.execute(
            "INSERT INTO l14_quote_decisions(quote_id,actor_id,decision,selected_line_ids,amounts,terms_digest,decided_at) "
            "VALUES($1,$2,$3,'[]',$4::jsonb,'digest',$5)", row['id'], row['buyer'], decision,
            json.dumps({'payable_minor': payable}), decided)
    return row


@pytest_asyncio.fixture
async def pricing(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='pricing',
                              service_auth_public_key=PUBLIC, auth_issuer=ISSUER))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://pricing')
    try:
        yield client, owner
    finally:
        await client.aclose()
        await owner.close()
        await pool.close()


@pytest.mark.asyncio
async def test_eligibility_lists_only_buyer_accepted_brand_quotes(pricing):
    client, owner = pricing
    accepted = await quote(owner)
    await quote(owner, state='issued', decision=None)
    await quote(owner, kind='repair')
    answer = await client.get(PATH, headers=peer('eligibility'))
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert datetime.fromisoformat(body['items'][0].pop('accepted_at')) == DECIDED
    assert body['next_cursor'] is None
    assert body['items'] == [{
        'quote_id': str(accepted['id']), 'quote_revision': 1, 'request_id': str(accepted['source']),
        'request_revision': 1, 'buyer_id': str(accepted['buyer']), 'organization_id': str(accepted['organization']),
        'total_minor': 125_000, 'currency': 'USD'}]
    one = await client.get(PATH, headers=peer('eligibility'), params={'quote_id': str(accepted['id'])})
    assert [item['quote_id'] for item in one.json()['items']] == [str(accepted['id'])]
    none = await client.get(PATH, headers=peer('eligibility'), params={'quote_id': str(uuid4())})
    assert none.json()['items'] == []


@pytest.mark.asyncio
async def test_an_older_accepted_quote_stays_reachable_on_a_later_page(pricing):
    client, owner = pricing
    oldest = await quote(owner, decided=DECIDED - timedelta(days=30))
    newer = [await quote(owner, decided=DECIDED + timedelta(minutes=minute)) for minute in range(60)]
    seen, cursor = [], None
    for _ in range(5):
        answer = await client.get(PATH, headers=peer('eligibility'), params={'cursor': cursor} if cursor else {})
        assert answer.status_code == 200, answer.text
        seen += [item['quote_id'] for item in answer.json()['items']]
        cursor = answer.json()['next_cursor']
        if not cursor:
            break
    # Newest first across pages, each quote once, the month-old acceptance last.
    assert seen == [str(row['id']) for row in reversed(newer)] + [str(oldest['id'])]
    assert (await client.get(PATH, headers=peer('eligibility'), params={'cursor': 'not-a-cursor'})).status_code == 422


@pytest.mark.asyncio
async def test_the_accepted_list_is_for_eligibility_only(pricing):
    client, owner = pricing
    assert (await client.get(PATH)).status_code == 401
    assert (await client.get(PATH, headers=peer('eligibility', audience='eligibility'))).status_code == 401
    assert (await client.get(PATH, headers=peer('catalog'))).status_code == 403
