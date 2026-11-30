"""A seller's own listings come newest first, page after page."""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings


@pytest.mark.asyncio
async def test_own_listings_are_paged_newest_first(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='catalog'))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    business, staff = uuid4(), uuid4()

    def identity(request):
        return httpx.Response(200, json={
            'actor': {'subject_id': str(staff), 'session_id': 'order', 'organization_id': str(business)},
            'roles': ['dealer'], 'permissions': [], 'organizations': [str(business)],
            'organization_grants': [{'organization_id': str(business), 'roles': ['dealer'],
                                     'permissions': ['business.stock.write']}]})

    app.state.catalog_clients = {'identity': DependencyClient(
        'identity', 'http://identity', transport=httpx.MockTransport(identity))}
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://catalog')
    now = datetime.now(timezone.utc)
    # The newest listing has the lowest reference, and the two older ones share one moment.
    newest, low, high = sorted([uuid4(), uuid4(), uuid4()])
    try:
        for listing, created in ((low, now - timedelta(days=1)), (newest, now), (high, now - timedelta(days=1))):
            await owner.execute(
                """INSERT INTO catalog_listings(id,owner_subject_id,organization_id,seller_type,seller_label,
                physical_watch_id,created_at) VALUES($1,$2,$3,'dealer','Sample Watches',$4,$5)""",
                listing, staff, business, uuid4(), created)
        seen, before = [], None
        for _ in range(3):
            page = await client.get(
                '/v1/seller/listings', headers={'Authorization': 'Bearer member'},
                params={'organization_id': str(business), 'limit': 1} | ({'before': before} if before else {}))
            assert page.status_code == 200, page.text
            seen += [item['id'] for item in page.json()['items']]
            before = page.json()['next_cursor']
        assert seen == [str(newest), str(high), str(low)]
        assert before is None
    finally:
        await client.aclose()
        await owner.close()
        await pool.close()
