"""A brand's customization page opens every request card at once and none of them is refused."""
import asyncio
import json
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from service_app.catalog_dependencies import clients

pytest_plugins = ['bt_runtime.testing']
CARDS = 4
LATENCY = 0.1


@pytest.mark.asyncio
async def test_customization_cards_opened_together_are_not_refused(database_access, monkeypatch):
    # Without a service signer the readiness facts answer unavailable at once, so only Identity is read.
    monkeypatch.delenv('BT_SERVICE_AUTH_PRIVATE_KEY', raising=False)
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='catalog'))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    brand, staff = uuid4(), uuid4()
    calls = {'now': 0, 'most': 0}

    async def identity(request):
        calls['now'] += 1
        calls['most'] = max(calls['most'], calls['now'])
        try:
            await asyncio.sleep(LATENCY)
        finally:
            calls['now'] -= 1
        if request.url.path == '/internal/v1/principal':
            return httpx.Response(200, json={
                'actor': {'subject_id': str(staff), 'session_id': 'cards',
                          'organization_id': request.url.params['organization_id']},
                'roles': ['brand_staff'], 'permissions': [], 'organizations': [str(brand)],
                'organization_grants': [{'organization_id': str(brand), 'roles': ['brand_staff'],
                                         'permissions': ['business.jobs.write']}]})
        if request.url.path == f'/v1/businesses/{brand}':
            return httpx.Response(200, json={
                'id': str(brand), 'public_name': 'Atelier Sample', 'kind': 'brand', 'state': 'active',
                'platform_onboarded': True, 'authenticated_business': True, 'capabilities': ['customization']})
        return httpx.Response(404)

    # The service's own Identity client, with its own budgets; only the network underneath is a fixture.
    peer = clients(app)['identity']
    base = peer.client.base_url
    await peer.client.aclose()
    peer.client = httpx.AsyncClient(base_url=base, transport=httpx.MockTransport(identity))
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')
    try:
        cards = []
        for _ in range(CARDS):
            draft, card = uuid4(), uuid4()
            await owner.execute("INSERT INTO l08_request_drafts(id,owner_id,content) VALUES($1,$2,'{}'::jsonb)",
                                draft, uuid4())
            await owner.execute("""INSERT INTO catalog_customization_requests(id,draft_id,buyer_id,brand_id)
                VALUES($1,$2,$3,$4)""", card, draft, uuid4(), brand)
            await owner.execute("""INSERT INTO catalog_customization_revisions(request_id,revision,configuration_digest,
                configuration,content,actor_id,reason) VALUES($1,1,'sample',$2::jsonb,$2::jsonb,$3,'submitted')""",
                card, json.dumps({}), uuid4())
            cards.append(card)
        # Open every database connection first so the reads reach Identity together, as a page's do.
        await asyncio.gather(*(pool.fetchval('SELECT 1') for _ in range(5)))
        # Each card reads its decision and its readiness the moment the page opens.
        reads = [(card, read) for card in cards for read in ('decision', 'decision-readiness')]
        answers = await asyncio.gather(*(
            client.get(f'/v1/customization-requests/{card}/{read}', headers={'Authorization': 'Bearer staff'},
                       params={'organization_id': str(brand)})
            for card, read in reads))
        refused = [(read, answer.status_code, answer.text) for (_, read), answer in zip(reads, answers)
                   if answer.status_code != 200]
        assert refused == []
        assert [answer.json()['status'] for (_, read), answer in zip(reads, answers) if read == 'decision'] \
            == ['not_decided'] * CARDS
        # The cap still holds: Identity never saw more than four calls at once (identical reads in flight share one call).
        assert 0 < calls['most'] <= peer.concurrency == 4
    finally:
        await client.aclose()
        await owner.close()
        await pool.close()
