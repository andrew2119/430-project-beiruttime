"""A buyer's withdrawal of consent fences production in Catalog, and Catalog says so back to Eligibility."""
import asyncio
import json
import sys
import time
from uuid import uuid4

import asyncpg
import httpx
import jwt
import pytest
import pytest_asyncio
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from service_app.catalog_dependencies import clients

pytest_plugins = ['bt_runtime.testing']
WITHDRAWAL = 'eligibility.consent-withdrawal-requested.v1'


def pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
                                           serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return key, private, public


class Case:
    """A submitted customization request with its buyer's consent, as Eligibility would describe it."""

    def __init__(self):
        self.draft, self.request, self.buyer, self.brand, self.staff = uuid4(), uuid4(), uuid4(), uuid4(), uuid4()
        self.consent = uuid4()

    def withdrawal(self, *, revision=2, **patch):
        data = {'consent_id': str(self.consent), 'buyer_id': str(self.buyer), 'brand_id': str(self.brand),
                'request_id': str(self.draft), 'request_revision': 1, 'revision': revision,
                'status': 'withdrawal_pending', **patch}
        return {'id': str(uuid4()), 'type': WITHDRAWAL, 'source': 'eligibility', 'subject': str(self.consent),
                'request_id': 'withdraw', 'data': data}


@pytest_asyncio.fixture
async def world(database_access, monkeypatch):
    key, private, public = pair()
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', private)
    settings = Settings(database_url=database_access.runtime_url, service_name='catalog',
                        service_auth_public_key=public)
    app = create_app(settings)
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    case = Case()
    await owner.execute("INSERT INTO l08_request_drafts(id,owner_id,content) VALUES($1,$2,'{}'::jsonb)",
                        case.draft, case.buyer)
    await owner.execute("""INSERT INTO catalog_customization_requests(id,draft_id,buyer_id,brand_id)
        VALUES($1,$2,$3,$4)""", case.request, case.draft, case.buyer, case.brand)
    await owner.execute("""INSERT INTO catalog_customization_revisions(request_id,revision,configuration_digest,
        configuration,content,actor_id,reason) VALUES($1,1,'sample',$2::jsonb,$2::jsonb,$3,'submitted')""",
        case.request, json.dumps({}), case.buyer)

    async def identity(request):
        if request.url.path == '/internal/v1/principal':
            return httpx.Response(200, json={
                'actor': {'subject_id': str(case.staff), 'session_id': 'fence',
                          'organization_id': request.url.params['organization_id']},
                'roles': ['brand_staff'], 'permissions': [], 'organizations': [str(case.brand)],
                'organization_grants': [{'organization_id': str(case.brand), 'roles': ['brand_staff'],
                                         'permissions': ['business.jobs.write']}]})
        return httpx.Response(200, json={
            'id': str(case.brand), 'public_name': 'Atelier Sample', 'kind': 'brand', 'state': 'active',
            'platform_onboarded': True, 'authenticated_business': True, 'capabilities': ['customization']})

    peer = clients(app)['identity']
    base = peer.client.base_url
    await peer.client.aclose()
    peer.client = httpx.AsyncClient(base_url=base, transport=httpx.MockTransport(identity))
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')

    def send(event):
        now = int(time.time())
        token = jwt.encode({'sub': event['source'], 'type': 'service', 'iss': settings.auth_issuer,
                            'aud': 'catalog', 'iat': now, 'exp': now + 60}, key, algorithm='RS256')
        return client.post('/internal/v1/events', json=event, headers={'Authorization': 'Bearer ' + token})

    try:
        yield app, pool, owner, client, case, send
    finally:
        await client.aclose()
        await owner.close()
        await pool.close()


@pytest.mark.asyncio
async def test_a_withdrawal_is_fenced_once_and_acknowledged_to_eligibility(world):
    app, pool, owner, client, case, send = world
    event = case.withdrawal()
    first = await send(event)
    assert (first.status_code, first.text) == (200, '{"accepted":true}')
    again = await send(event)
    assert (again.status_code, again.json()) == (200, {'accepted': False})
    # A second event for the same consent revision (a resend with a new id) fences nothing twice.
    resent = await send(case.withdrawal())
    assert resent.status_code == 200
    assert await pool.fetchval('SELECT count(*) FROM catalog_consent_fences WHERE consent_id=$1', case.consent) == 1
    # Exactly one authenticated acknowledgement is owed, bound to the consent and its revision.
    rows = await pool.fetch("SELECT envelope FROM outbox WHERE destination='eligibility'")
    assert len(rows) == 1
    sent = json.loads(rows[0]['envelope'])
    assert (sent['type'], sent['source'], sent['subject']) == ('catalog.consent-fenced.v1', 'catalog',
                                                               str(case.consent))
    assert sent['data'] == {'consent_id': str(case.consent), 'revision': 2}


@pytest.mark.asyncio
async def test_a_withdrawal_that_names_another_buyer_or_brand_is_refused(world):
    app, pool, owner, client, case, send = world
    for patch in ({'buyer_id': str(uuid4())}, {'brand_id': str(uuid4())}):
        answer = await send(case.withdrawal(**patch))
        assert answer.status_code == 422
    assert await pool.fetchval('SELECT count(*) FROM catalog_consent_fences') == 0
    assert await pool.fetchval("SELECT count(*) FROM outbox WHERE destination='eligibility'") == 0


@pytest.mark.asyncio
async def test_a_fenced_request_cannot_be_decided_until_it_is_corrected(world):
    app, pool, owner, client, case, send = world
    headers = {'Authorization': 'Bearer staff'}
    params = {'organization_id': str(case.brand)}
    ready = f'/v1/customization-requests/{case.request}/decision-readiness'
    assert (await send(case.withdrawal())).status_code == 200
    answer = await client.get(ready, headers=headers, params=params)
    assert (answer.status_code, answer.json()['status'], answer.json()['code']) == (200, 'not_ready',
                                                                                      'consent_withdrawn')
    decision = await client.post(f'/v1/customization-requests/{case.request}/decisions', headers={
        **headers, 'Idempotency-Key': 'fence-1'}, params=params,
        json={'decision': 'approve', 'reason': 'Looks good', 'expected_revision': 1,
              'assessment_id': str(uuid4()), 'assessment_revision': 1, 'quote_id': str(uuid4()),
              'quote_revision': 1, 'grant_id': str(uuid4()), 'grant_revision': 1})
    assert (decision.status_code, decision.json()['error']['code']) == (409, 'consent_withdrawn')
    assert await pool.fetchval('SELECT count(*) FROM catalog_brand_decisions') == 0
    # A correction is a new request revision and needs fresh consent, so the old fence no longer holds it.
    await owner.execute('UPDATE catalog_customization_requests SET revision=2 WHERE id=$1', case.request)
    answer = await client.get(ready, headers=headers, params=params)
    assert answer.json().get('code') != 'consent_withdrawn'


@pytest.mark.asyncio
async def test_the_relay_delivers_the_acknowledgement_to_eligibility_with_its_own_audience(world):
    app, pool, owner, client, case, send = world
    seen = []

    async def eligibility(request):
        claims = jwt.decode(request.headers['Authorization'].split()[1], options={'verify_signature': False})
        seen.append((request.method, request.url.path, claims['sub'], claims['aud'], json.loads(request.content)))
        return httpx.Response(200, json={'accepted': True})

    assert (await send(case.withdrawal())).status_code == 200
    peer = clients(app)['eligibility']
    base = peer.client.base_url
    await peer.client.aclose()
    peer.client = httpx.AsyncClient(base_url=base, transport=httpx.MockTransport(eligibility))
    module = next(module for module in list(sys.modules.values())
                  if str(getattr(module, '__file__', '') or '').endswith('listings/events.py'))
    stop = asyncio.Event()
    worker = asyncio.create_task(module.relay(app, stop))
    try:
        for _ in range(100):
            if seen:
                break
            await asyncio.sleep(0.1)
    finally:
        stop.set()
        await asyncio.wait_for(worker, timeout=10)
    assert [(m, p, s, a) for m, p, s, a, _ in seen] == [('POST', '/internal/v1/events', 'catalog', 'eligibility')]
    assert seen[0][4]['type'] == 'catalog.consent-fenced.v1'
