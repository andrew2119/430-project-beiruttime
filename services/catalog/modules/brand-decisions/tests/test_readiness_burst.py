"""Step 33 of the Lab walk: a brand's page opens every request at once and a ready request stays approvable."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from service_app.catalog_dependencies import clients

pytest_plugins = ['bt_runtime.testing']
READY = 12
LATENCY = 0.05


@pytest.mark.asyncio
async def test_ready_requests_stay_approvable_when_the_page_opens_every_card_at_once(database_access, monkeypatch):
    # The fixtures do not check the signature; encoding needs a real key.
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='catalog'))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    brand, staff, reviewer, assessor = uuid4(), uuid4(), uuid4(), uuid4()
    cards = {}
    expires = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
    accepted = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()

    async def peer(request):
        await asyncio.sleep(LATENCY)
        path = request.url.path
        if path == '/internal/v1/principal':
            return httpx.Response(200, json={
                'actor': {'subject_id': str(staff), 'session_id': 'cards',
                          'organization_id': request.url.params['organization_id']},
                'roles': ['brand_staff'], 'permissions': [], 'organizations': [str(brand)],
                'organization_grants': [{'organization_id': str(brand), 'roles': ['brand_staff'],
                                         'permissions': ['business.jobs.write']}]})
        if path == f'/v1/businesses/{brand}':
            return httpx.Response(200, json={
                'id': str(brand), 'public_name': 'Atelier Sample', 'kind': 'brand', 'state': 'active',
                'platform_onboarded': True, 'authenticated_business': True, 'capabilities': ['customization']})
        if path.startswith('/internal/v1/grants/requests/'):
            card = cards.get(path.rsplit('/', 1)[1])
            if card is None or not card['granted']:
                # Eligibility's own answer for a request with no operator grant yet.
                return httpx.Response(409, json={'error': {'code': 'grant_required', 'message': 'none'}})
            return httpx.Response(200, json={
                'id': card['grant'], 'revision': 1, 'request_id': card['id'], 'request_revision': 1,
                'brand_id': str(brand), 'subject_id': card['buyer'], 'watch_id': card['watch'],
                'purpose': 'brand_approval', 'quote_id': card['quote'], 'quote_revision': 1, 'amount_minor': 250000,
                'currency': 'USD', 'status': 'valid', 'current': True, 'reviewer_id': str(reviewer),
                'consent_status': 'active', 'consent_revision': 1, 'expires_at': expires, 'revoked_at': None})
        if path.startswith('/internal/v3/quotes/'):
            card = next(card for card in cards.values() if card['quote'] == path.split('/')[4])
            return httpx.Response(200, json={
                'schedule_id': 'usd-job-v2', 'policy_revision': 2, 'rounding': 'half_up',
                'execution_authority': 'not_granted', 'expires_at': None, 'kind': 'brand', 'status': 'valid',
                'currency': 'USD', 'economics': 'committed', 'accepted_at': accepted, 'quote_id': card['quote'],
                'quote_revision': 1, 'source_id': card['id'], 'source_revision': 1, 'organization_id': str(brand),
                'buyer_id': card['buyer'], 'assessment_id': card['assessment'], 'assessment_revision': 1,
                'total_minor': 250000})
        if path.startswith('/internal/v1/brand-assessments/'):
            card = next(card for card in cards.values() if card['assessment'] == path.split('/')[4])
            return httpx.Response(200, json={
                'id': card['assessment'], 'revision': 1, 'request_id': card['id'], 'request_revision': 1,
                'organization_id': str(brand), 'status': 'feasible', 'current': True, 'qualified': True,
                'assessor_id': str(assessor), 'approver_id': str(staff), 'approval_assignment_current': True,
                'assignment_revision': 1})
        return httpx.Response(404)

    # The service's own clients, with their own budgets; only the network underneath is a fixture.
    for name in ('identity', 'eligibility', 'pricing', 'service-operations'):
        dependency = clients(app)[name]
        base = dependency.client.base_url
        await dependency.client.aclose()
        dependency.client = httpx.AsyncClient(base_url=base, transport=httpx.MockTransport(peer))
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')
    try:
        for number in range(READY + 1):
            draft, card = uuid4(), uuid4()
            watch = uuid4()
            await owner.execute("INSERT INTO l08_request_drafts(id,owner_id,content) VALUES($1,$2,'{}'::jsonb)",
                                draft, uuid4())
            buyer = uuid4()
            await owner.execute("""INSERT INTO catalog_customization_requests(id,draft_id,buyer_id,brand_id,watch_id)
                VALUES($1,$2,$3,$4,$5)""", card, draft, buyer, brand, watch)
            await owner.execute("""INSERT INTO catalog_customization_revisions(request_id,revision,configuration_digest,
                configuration,content,actor_id,reason) VALUES($1,1,'sample',$2::jsonb,$2::jsonb,$3,'submitted')""",
                card, json.dumps({}), uuid4())
            cards[str(card)] = {'id': str(card), 'buyer': str(buyer), 'watch': str(watch), 'quote': str(uuid4()),
                                'assessment': str(uuid4()), 'grant': str(uuid4()), 'granted': number < READY}
        await asyncio.gather(*(pool.fetchval('SELECT 1') for _ in range(5)))
        reads = [(card, read) for card in cards for read in ('decision', 'decision-readiness')]
        answers = await asyncio.gather(*(
            client.get(f'/v1/customization-requests/{card}/{read}', headers={'Authorization': 'Bearer staff'},
                       params={'organization_id': str(brand)})
            for card, read in reads))
        by = {(card, read): answer for (card, read), answer in zip(reads, answers)}
        ready = [by[(card, 'decision-readiness')] for card, item in cards.items() if item['granted']]
        # Every ready request answers available: none of the 12 is told "unavailable" only because the others asked too.
        assert [(answer.status_code, answer.json().get('status')) for answer in ready] == [(200, 'available')] * READY
        # Every decision read answers too.
        assert [answer.status_code for (_, read), answer in zip(reads, answers) if read == 'decision'] == [200] * (READY + 1)
        # The request with no operator grant is plainly "not ready": an ordinary 200 answer, never a 409
        # (a 409 shows as an error in the browser console on a page that is working as designed).
        plain = next(card for card, item in cards.items() if not item['granted'])
        assert by[(plain, 'decision-readiness')].status_code == 200
        body = by[(plain, 'decision-readiness')].json()
        assert body['status'] == 'not_ready'
        assert body['code'] == 'eligibility_denied'
        assert body['execution_authority'] is False
    finally:
        await client.aclose()
        await owner.close()
        await pool.close()
