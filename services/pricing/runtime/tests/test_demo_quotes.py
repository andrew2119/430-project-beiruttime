"""The demonstration's sample business jobs show their buyer the agreed work and its warranty.

The care history page asks Pricing for the quote each finished job was done under, at the repair and
brand quote desks, and shows the warranty only when the buyer reads it back accepted. Orders opens each
sample job under its own quote id (services/orders/runtime/service_app/demo_jobs.py), so Pricing must hold
that quote (service_app.demo_quotes).
"""
from argparse import Namespace
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from service_app import demo_quotes
from service_app.main import create_app


@pytest.mark.asyncio
async def test_each_sample_job_reads_back_its_accepted_work_and_warranty(database_access, monkeypatch):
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
    owner = await asyncpg.connect(database_access.owner_url)
    staff = uuid4()

    async def read(job, round_number):
        """What the care history page reads: the repair desk first for a service, then the brand desk."""
        for desk in ('repair', 'brand'):
            answer = await client.get(f'/v1/{desk}-quotes/{demo_seed.sample_job_id(job, round_number, "quote")}',
                                      headers={'Authorization': 'Bearer proof'})
            if answer.status_code != 404:
                return answer
        return answer

    async def held():
        return await owner.fetchval('SELECT count(*) FROM l14_assessed_quotes') + await owner.fetchval(
            'SELECT count(*) FROM l14_quote_decisions') + await owner.fetchval('SELECT count(*) FROM outbox')

    try:
        # Outside the demonstration, or with no staff account chosen, the command stops before it connects.
        before = await held()
        monkeypatch.delenv(demo_seed.SWITCH, raising=False)
        monkeypatch.setenv(demo_quotes.STAFF_SETTING, str(staff))
        assert await demo_quotes.main(Namespace(round=1)) == 2
        monkeypatch.setenv(demo_seed.SWITCH, demo_seed.SWITCH_VALUE)
        for unset in ('', 'not-an-account'):
            monkeypatch.setenv(demo_quotes.STAFF_SETTING, unset)
            assert await demo_quotes.main(Namespace(round=1)) == 2
        assert await held() == before

        made = await demo_quotes.run(pool, staff=staff, round_number=1)
        assert {name: entry['state'] for name, entry in made.items()} == {job.name: 'made' for job in demo_seed.SAMPLE_JOBS}
        # One quote and one decision per job, and nothing announced: an announced acceptance would ask Orders
        # to open another job.
        assert await held() == before + 2 * len(demo_seed.SAMPLE_JOBS)
        for job in demo_seed.SAMPLE_JOBS:
            answer = await read(job, 1)
            assert answer.status_code == 200, f'the {job.name} job: {answer.status_code} {answer.text}'
            quote = answer.json()
            line = str(demo_seed.sample_job_id(job, 1, 'line'))
            assert quote['id'] == made[job.name]['quote_id']
            assert quote['buyer_id'] == buyer
            assert quote['organization_id'] == str(demo_seed.SAMPLE_JOB_BUSINESS)
            assert quote['state'] == 'accepted'
            assert quote['decision']['state'] == 'accepted'
            assert quote['decision']['selected_line_ids'] == [line]
            assert quote['decision']['amounts']['payable_minor'] == job.price_minor
            assert quote['lines'] == [{'id': line, 'label': job.work, 'kind': 'labor', 'mandatory': True,
                                       'amount_minor': job.price_minor, 'part_reference': None, 'builtin_key': None}]
            assert quote['warranty_terms'] == job.warranty

        # Run again it adds nothing.
        after = await held()
        again = await demo_quotes.run(pool, staff=staff, round_number=1)
        assert {entry['state'] for entry in again.values()} == {'kept'}
        assert await held() == after
        # A later round is a new pair of jobs, so it holds a new pair of quotes.
        assert {entry['state'] for entry in (await demo_quotes.run(pool, staff=staff, round_number=2)).values()} == {'made'}
        assert (await read(demo_seed.SAMPLE_JOBS[0], 2)).status_code == 200
    finally:
        await owner.close()
        await client.aclose()
        await app.state.identity.aclose()
        await pool.close()


@pytest.mark.asyncio
async def test_the_brand_sample_job_reads_back_its_accepted_work_and_warranty(database_access, monkeypatch):
    """The made-up brand's personal job showed its buyer 'could not be read' for the agreed work and warranty.

    On 2026-12-01 the demonstration's care history said 'The agreed work and warranty could not be read right now'
    for the Atelier Arz personal job: Orders bound that job to a quote id, but the seed made quotes only for the
    business's pair, so Pricing answered 'not found' at both desks. The seed now also holds the brand job's quote,
    read back as the business's sample personal job is, and adds nothing when run again.
    """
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
    owner = await asyncpg.connect(database_access.owner_url)
    brand_staff = uuid4()
    (job,) = demo_seed.SAMPLE_BRAND_JOBS

    async def read(round_number):
        """What the care history page reads for a personal job: the brand desk first, then the repair desk."""
        for desk in ('brand', 'repair'):
            answer = await client.get(f'/v1/{desk}-quotes/{demo_seed.sample_job_id(job, round_number, "quote")}',
                                      headers={'Authorization': 'Bearer proof'})
            if answer.status_code != 404:
                return answer
        return answer

    async def held():
        return await owner.fetchval('SELECT count(*) FROM l14_assessed_quotes') + await owner.fetchval(
            'SELECT count(*) FROM l14_quote_decisions') + await owner.fetchval('SELECT count(*) FROM outbox')

    try:
        before = await held()
        monkeypatch.delenv(demo_seed.SWITCH, raising=False)
        monkeypatch.setenv(demo_quotes.STAFF_SETTING, str(brand_staff))
        assert await demo_quotes.main(Namespace(round=1, brand=True)) == 2
        assert await held() == before

        made = await demo_quotes.run(pool, staff=brand_staff, round_number=1, brand=True)
        assert {name: entry['state'] for name, entry in made.items()} == {job.name: 'made'}
        assert await held() == before + 2
        answer = await read(1)
        assert answer.status_code == 200, f'the {job.name} job: {answer.status_code} {answer.text}'
        quote = answer.json()
        line = str(demo_seed.sample_job_id(job, 1, 'line'))
        assert quote['id'] == made[job.name]['quote_id'] == str(demo_seed.sample_job_id(job, 1, 'quote'))
        assert quote['buyer_id'] == buyer
        assert quote['organization_id'] == str(demo_seed.customization_brand().id)
        assert quote['author_id'] == str(brand_staff)
        assert quote['state'] == 'accepted'
        assert quote['decision']['selected_line_ids'] == [line]
        assert quote['decision']['amounts']['payable_minor'] == job.price_minor
        assert [entry['label'] for entry in quote['lines']] == [job.work]
        assert quote['warranty_terms'] == job.warranty

        # Run again it adds nothing.
        after = await held()
        again = await demo_quotes.run(pool, staff=brand_staff, round_number=1, brand=True)
        assert again == {job.name: {'quote_id': made[job.name]['quote_id'], 'state': 'kept'}}
        assert await held() == after
    finally:
        await owner.close()
        await client.aclose()
        await app.state.identity.aclose()
        await pool.close()

