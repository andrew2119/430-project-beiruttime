"""The customer's finished care job over real PostgreSQL, with Identity and Orders answered by a stand-in."""
import json
from pathlib import Path
from uuid import UUID, uuid4

import asyncpg
import httpx
import pytest
import pytest_asyncio
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

MODULES = Path(__file__).resolve().parents[2]
CUSTOMER, STRANGER, STAFF = UUID(int=8), UUID(int=9), UUID(int=4)
PEOPLE = {'customer': CUSTOMER, 'stranger': STRANGER}


@pytest_asyncio.fixture
async def history(database_access):
    await db.migrate(database_access.owner_url, MODULES)
    app = create_app(Settings(database_url=database_access.runtime_url, modules_path=MODULES,
                              service_name='service-operations'))
    app.state.pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    job, organization, watch, quote = (uuid4() for _ in range(4))
    world = {'job': job, 'organization': organization, 'watch': watch, 'quote': quote,
             'kind': 'service_job', 'name': 'Synthetic Workshop', 'orders': 200, 'buyer': CUSTOMER}

    def peers(request):
        path = request.url.path
        token = request.headers.get('Authorization', '').removeprefix('Bearer ')
        if path == f'/v1/businesses/{organization}':
            assert not token
            if world['name'] is None:
                return httpx.Response(404)
            return httpx.Response(200, json={'public_name': world['name']})
        if token not in PEOPLE:
            return httpx.Response(401)
        if path == '/internal/v1/principal':
            return httpx.Response(200, json={
                'actor': {'subject_id': str(PEOPLE[token]), 'organization_id': None, 'session_id': 'fixture'},
                'roles': ['buyer'], 'permissions': [], 'organizations': [], 'organization_grants': []})
        if path != f'/v1/orders/{job}' or token != 'customer':
            return httpx.Response(404)
        if world['orders'] != 200:
            return httpx.Response(world['orders'])
        return httpx.Response(200, json={'order': {
            'id': str(job), 'buyer_id': str(world['buyer']), 'organization_id': str(organization), 'watch_id': str(watch),
            'order_kind': world['kind']}, 'history': []})

    app.state.l20_history_clients = {
        name: DependencyClient(name, 'http://' + name, transport=httpx.MockTransport(peers))
        for name in ('identity', 'orders')}

    async def step(kind='progress', parts=()):
        body = {'note': 'Private bench note', 'parts': [
            {'line_id': str(uuid4()), 'reference': reference, 'quantity': quantity, 'disposition': disposition}
            for reference, quantity, disposition in parts]}
        return await owner.fetchval(
            '''INSERT INTO l19_authorized_work_operations(operation_id,subject_id,actor_id,organization_id,watch_id,
               kind,line_ids,source_revision,quote_id,quote_revision,policy_revision,body,result)
               VALUES($1,$2,$3,$4,$5,$6,$7,1,$8,1,1,$9,'{}'::jsonb) RETURNING seq''',
            uuid4(), job, STAFF, organization, watch, kind, [], quote, json.dumps(body))

    async def check(after, passed=True):
        await owner.execute(
            '''INSERT INTO l19_authorized_work_checks(operation_id,subject_id,actor_id,organization_id,watch_id,
               after_seq,source_revision,quote_id,quote_revision,policy_revision,passed,body)
               VALUES($1,$2,$3,$4,$5,$6,1,$7,1,1,$8,$9)''',
            uuid4(), job, uuid4(), organization, watch, after, quote, passed, '{"note":"Private check note"}')

    async def pause(paused=True):
        await owner.execute(
            '''INSERT INTO l19_authorized_work_jobs(subject_id,organization_id,revision,paused) VALUES($1,$2,1,$3)
               ON CONFLICT (subject_id) DO UPDATE SET paused=excluded.paused''', job, organization, paused)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations') as client:
        async def mine(token='customer', subject=job):
            headers = {'Authorization': 'Bearer ' + token} if token else {}
            return await client.get(f'/v1/history/mine/{subject}', headers=headers)
        yield world, mine, step, check, pause
    for item in app.state.l20_history_clients.values():
        await item.aclose()
    await owner.close()
    await app.state.pool.close()


@pytest.mark.asyncio
async def test_a_job_is_finished_only_while_its_latest_check_passed_and_nothing_followed_it(history):
    world, mine, step, check, pause = history
    open_job = {'job_id': str(world['job']), 'finished': None}

    async def shown():
        response = await mine()
        assert response.status_code == 200, response.text
        return response.json()

    assert await shown() == open_job
    first = await step(parts=[('Gasket set', 2, 'installed'), ('Old crown', 1, 'removed_return')])
    assert await shown() == open_job
    await check(first, passed=False)
    assert await shown() == open_job
    second = await step(parts=[('Crown', 1, 'installed')])
    await check(second)
    done = (await shown())['finished']
    assert done['business_name'] == 'Synthetic Workshop' and done['quote_id'] == str(world['quote'])
    assert done['checked_at']
    assert done['parts'] == [
        {'reference': 'Gasket set', 'quantity': 2, 'disposition': 'installed'},
        {'reference': 'Old crown', 'quantity': 1, 'disposition': 'removed_return'},
        {'reference': 'Crown', 'quantity': 1, 'disposition': 'installed'}]
    await pause()
    assert await shown() == open_job
    await pause(False)
    assert (await shown())['finished'] is not None
    # Work recorded after the check reopens the job.
    await step()
    assert await shown() == open_job


@pytest.mark.asyncio
async def test_the_answer_never_carries_notes_or_staff_and_survives_an_unreadable_business_name(history):
    world, mine, step, check, _ = history
    await check(await step(parts=[('Crystal', 1, 'consumed')]))
    response = await mine()
    assert 'Private' not in response.text and str(STAFF) not in response.text
    world['name'] = None
    assert (await mine()).json()['finished']['business_name'] is None


@pytest.mark.asyncio
async def test_only_the_jobs_own_customer_reads_it(history):
    world, mine, step, check, _ = history
    await check(await step())
    assert (await mine(token=None)).status_code == 401
    assert (await mine(token='expired')).status_code == 401
    for response in (await mine(token='stranger'), await mine(subject=uuid4())):
        assert response.status_code == 403 and response.json()['error']['code'] == 'denied'
    # Even when Orders lets someone read an order, only its buyer is given this history.
    world['buyer'] = uuid4()
    assert (await mine()).status_code == 403
    world['buyer'] = CUSTOMER
    world['kind'] = 'sale'
    assert (await mine()).status_code == 403
    world['kind'], world['orders'] = 'service_job', 500
    response = await mine()
    assert response.status_code == 503 and response.json()['error']['code'] == 'unavailable'
