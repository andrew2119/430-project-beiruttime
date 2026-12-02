"""Step 33 of the Lab walk: a readiness read answered 403 although Eligibility, Pricing and Service-operations all said 200.

After the three peer reads, the only thing in Catalog that refuses is the independence check on the approval:
the person asking may not be the one who assessed, the assessment must name them as the approver, and the
grant's reviewer must be someone else. Each of those is an ordinary "not ready" for the page, never a 403."""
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


@pytest.mark.asyncio
@pytest.mark.parametrize('case', ['assessor_is_the_asker', 'assessment_names_someone_else',
                                  'assignment_not_current', 'reviewer_is_the_asker', 'reviewer_is_the_buyer', 'ready'])
async def test_a_request_the_asker_may_not_approve_reads_not_ready_never_403(database_access, monkeypatch, case):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    monkeypatch.setenv('BT_SERVICE_AUTH_PRIVATE_KEY', rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='catalog'))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    brand, staff, reviewer, assessor, buyer, watch = (uuid4() for _ in range(6))
    draft, card, quote, assessment, grant = (uuid4() for _ in range(5))
    expires = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
    accepted = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    who = {'assessor': assessor, 'approver': staff, 'reviewer': reviewer, 'current': True}
    if case == 'assessor_is_the_asker':
        who['assessor'] = staff
    if case == 'assessment_names_someone_else':
        who['approver'] = uuid4()
    if case == 'assignment_not_current':
        who['current'] = False
    if case == 'reviewer_is_the_asker':
        who['reviewer'] = staff
    if case == 'reviewer_is_the_buyer':
        who['reviewer'] = buyer

    async def peer(request):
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
            return httpx.Response(200, json={
                'id': str(grant), 'revision': 1, 'request_id': str(card), 'request_revision': 1,
                'brand_id': str(brand), 'subject_id': str(buyer), 'watch_id': str(watch),
                'purpose': 'brand_approval', 'quote_id': str(quote), 'quote_revision': 1, 'amount_minor': 250000,
                'currency': 'USD', 'status': 'valid', 'current': True, 'reviewer_id': str(who['reviewer']),
                'consent_status': 'active', 'consent_revision': 1, 'expires_at': expires, 'revoked_at': None})
        if path.startswith('/internal/v3/quotes/'):
            return httpx.Response(200, json={
                'schedule_id': 'usd-job-v2', 'policy_revision': 2, 'rounding': 'half_up',
                'execution_authority': 'not_granted', 'expires_at': None, 'kind': 'brand', 'status': 'valid',
                'currency': 'USD', 'economics': 'committed', 'accepted_at': accepted, 'quote_id': str(quote),
                'quote_revision': 1, 'source_id': str(card), 'source_revision': 1, 'organization_id': str(brand),
                'buyer_id': str(buyer), 'assessment_id': str(assessment), 'assessment_revision': 1,
                'total_minor': 250000})
        if path.startswith('/internal/v1/brand-assessments/'):
            return httpx.Response(200, json={
                'id': str(assessment), 'revision': 1, 'request_id': str(card), 'request_revision': 1,
                'organization_id': str(brand), 'status': 'feasible', 'current': True, 'qualified': True,
                'assessor_id': str(who['assessor']), 'approver_id': str(who['approver']),
                'approval_assignment_current': who['current'], 'assignment_revision': 1})
        return httpx.Response(404)

    for name in ('identity', 'eligibility', 'pricing', 'service-operations'):
        dependency = clients(app)[name]
        base = dependency.client.base_url
        await dependency.client.aclose()
        dependency.client = httpx.AsyncClient(base_url=base, transport=httpx.MockTransport(peer))
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')
    try:
        await owner.execute("INSERT INTO l08_request_drafts(id,owner_id,content) VALUES($1,$2,'{}'::jsonb)", draft, uuid4())
        await owner.execute("""INSERT INTO catalog_customization_requests(id,draft_id,buyer_id,brand_id,watch_id)
            VALUES($1,$2,$3,$4,$5)""", card, draft, buyer, brand, watch)
        await owner.execute("""INSERT INTO catalog_customization_revisions(request_id,revision,configuration_digest,
            configuration,content,actor_id,reason) VALUES($1,1,'sample',$2::jsonb,$2::jsonb,$3,'submitted')""",
            card, json.dumps({}), uuid4())
        answer = await client.get(f'/v1/customization-requests/{card}/decision-readiness',
                                  headers={'Authorization': 'Bearer staff'}, params={'organization_id': str(brand)})
        assert answer.status_code == 200, answer.text
        body = answer.json()
        assert body['status'] == ('available' if case == 'ready' else 'not_ready')
        assert body['execution_authority'] is False
        if case != 'ready':
            assert body['code'] == 'approval_forbidden'
    finally:
        await client.aclose()
        await owner.close()
        await pool.close()
