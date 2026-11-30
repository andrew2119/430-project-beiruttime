"""The demonstration's paid sample jobs show their buyer the agreed work and its warranty.

The care history page asks Pricing for the quote each finished job was done under, at the repair and
brand quote desks, and shows the warranty only when the buyer reads it back accepted. Orders opens each
paid sample job under the quote id below (services/orders/runtime/service_app/demo_jobs.py).
"""
from uuid import UUID

import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from service_app.main import create_app

# The paid sample jobs Orders makes: one at the sample business, one at the made-up brand.
PAID = (('in-progress', 'repair'), ('personal', 'brand'))


def made(name: str, round_number: int, item: str) -> UUID:
    return demo_seed.seed_id(demo_seed.demo_key('demo', 'job', f'{name}-{round_number}-{item}'))


@pytest.mark.asyncio
async def test_each_paid_sample_job_reads_back_its_accepted_work_and_warranty(database_access):
    settings = Settings(database_url=database_access.runtime_url, service_name='pricing')
    app = create_app(settings)
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    buyer = str(demo_seed.account('demo', 'buyer').id)

    def identity(request):
        if request.url.path != '/internal/v1/principal':
            return httpx.Response(404)
        return httpx.Response(200, json={
            'actor': {'subject_id': buyer, 'session_id': 'proof', 'organization_id': None},
            'roles': ['buyer'], 'permissions': [], 'organizations': [], 'organization_grants': []})

    app.state.identity = DependencyClient('identity', 'http://identity', transport=httpx.MockTransport(identity))
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://pricing')
    try:
        for name, desk in PAID:
            answer = await client.get(f'/v1/{desk}-quotes/{made(name, 1, "quote")}',
                                      headers={'Authorization': 'Bearer proof'})
            assert answer.status_code == 200, f'the {name} job: {answer.status_code} {answer.text}'
            quote = answer.json()
            assert quote['buyer_id'] == buyer
            assert quote['state'] == 'accepted'
            assert quote['decision']['state'] == 'accepted'
            assert quote['decision']['selected_line_ids'] == [str(made(name, 1, 'line'))]
            assert [line['id'] for line in quote['lines']] == [str(made(name, 1, 'line'))]
            assert quote['warranty_terms'].strip()
    finally:
        await client.aclose()
        await app.state.identity.aclose()
        await pool.close()
