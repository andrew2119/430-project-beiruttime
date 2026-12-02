"""The jobs list the web reads carries Orders' hold kind and time, and nothing the screens cannot name."""
from datetime import datetime, timezone
from uuid import uuid4

import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

BASE = '/v1/authorized-work'
READ = 'business.records.read'
SINCE = '2026-12-02T09:00:00+00:00'


@pytest.mark.asyncio
async def test_the_list_passes_hold_kind_and_held_since_through(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='service-operations'))
    app.state.pool = await db.create_pool(database_access.runtime_url)
    organization, member = str(uuid4()), str(uuid4())
    items = {}

    def peers(request):
        if request.url.path == '/internal/v1/principal':
            return httpx.Response(200, json={
                'actor': {'subject_id': member, 'organization_id': organization, 'session_id': 'proof'},
                'roles': ['brand'], 'permissions': [], 'organizations': [organization],
                'organization_grants': [{'organization_id': organization, 'permissions': [READ],
                                         'roles': ['technical_staff']}]})
        if request.url.path == '/v1/work-authority/jobs':
            return httpx.Response(200, json={'items': [{
                'id': str(uuid4()), 'watch_id': str(uuid4()), 'order_kind': 'customization_job',
                'payment_state': 'paid_held', 'custody': True, 'created_at': datetime.now(timezone.utc).isoformat(),
                **items}], 'next_cursor': None})
        return httpx.Response(404)

    app.state.l19_clients = {name: DependencyClient(name, 'http://' + name, transport=httpx.MockTransport(peers))
                             for name in ('identity', 'orders')}
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations')

    async def read():
        return await client.get(BASE + '/jobs', params={'organization_id': organization},
                                headers={'Authorization': 'Bearer member'})

    async with app.router.lifespan_context(app):
        items.update(held=True, hold_kind='consent_withdrawn', held_since=SINCE)
        response = await read()
        assert response.status_code == 200, response.text
        [item] = response.json()['items']
        assert (item['held'], item['hold_kind'], item['held_since']) == (True, 'consent_withdrawn', SINCE)

        items.clear()
        items.update(held=False, hold_kind=None, held_since=None)
        [item] = (await read()).json()['items']
        assert (item['held'], item['hold_kind'], item['held_since']) == (False, None, None)

        items.clear()
        items.update(held=True, hold_kind='something_else', held_since=SINCE)
        assert (await read()).status_code != 200
    await client.aclose()
    await app.state.pool.close()
