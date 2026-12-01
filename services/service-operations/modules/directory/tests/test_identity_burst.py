"""The services page reads the public directory, the business's own entry and the customer's choice
at once, and none of them is refused."""
import asyncio
import sys
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

pytest_plugins = ['bt_runtime.testing']
LISTED = 4
LATENCY = 0.06


@pytest.mark.asyncio
async def test_services_page_reads_opened_together_are_not_refused(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='service-operations'))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    business, staff = uuid4(), uuid4()
    listed = [uuid4() for _ in range(LISTED)]
    calls = {'now': 0, 'most': 0}

    async def identity(request):
        calls['now'] += 1
        calls['most'] = max(calls['most'], calls['now'])
        try:
            await asyncio.sleep(LATENCY)
        finally:
            calls['now'] -= 1
        if request.url.path == '/internal/v1/principal':
            organization = request.url.params.get('organization_id')
            return httpx.Response(200, json={
                'actor': {'subject_id': str(staff), 'session_id': 'services', 'organization_id': organization},
                'roles': ['buyer', 'dealer'], 'permissions': [], 'organizations': [str(business)],
                'organization_grants': [{'organization_id': str(business), 'roles': ['dealer'],
                                         'permissions': ['business.jobs.write']}]})
        organization = request.url.path.removeprefix('/v1/businesses/')
        return httpx.Response(200, json={
            'id': organization, 'public_name': 'Sample Watches', 'kind': 'dealer', 'capabilities': ['servicing'],
            'state': 'active', 'revision': 1, 'sample': True, 'platform_onboarded': True,
            'authenticated_business': True})

    # The directory's own Identity client, with its own budgets; only the network underneath is a fixture.
    directory = next(module for module in list(sys.modules.values())
                     if str(getattr(module, '__file__', '') or '').endswith('directory/dependencies.py'))
    peer = directory.identity_for(app)
    base = peer.client.base_url
    await peer.client.aclose()
    peer.client = httpx.AsyncClient(base_url=base, transport=httpx.MockTransport(identity))
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations')
    try:
        for organization in listed:
            await owner.execute("""INSERT INTO directory_profiles(organization_id,revision,capabilities,contact,
                visit_en,visit_ar,scope_en,scope_ar,published) VALUES($1,1,'{maintenance}','Front desk',
                'By appointment','بموعد','Full service','خدمة كاملة',true)""", organization)
        # The services page opens these four reads together.
        paths = ['/v1/directory/businesses?purpose=servicing', f'/v1/directory/maintenance/{business}',
                 f'/v1/directory/maintenance/{business}/choices', '/v1/directory/choices/current']
        answers = await asyncio.gather(*(client.get(path, headers={'Authorization': 'Bearer staff'})
                                         for path in paths))
        refused = [(path, answer.status_code, answer.text) for path, answer in zip(paths, answers)
                   if answer.status_code != 200]
        assert refused == []
        assert sorted(item['organization_id'] for item in answers[0].json()['items']) \
            == sorted(map(str, listed))
        # The cap still holds: Identity never saw more than four calls at once.
        assert calls['most'] == peer.concurrency == 4
    finally:
        await client.aclose()
        await owner.close()
        await pool.close()
