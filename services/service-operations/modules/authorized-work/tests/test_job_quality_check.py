"""A second staff member's quality check of recorded work, on an isolated Service Operations database."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings

MODULE = Path(__file__).resolve().parents[1]
STEP = 'L19.authorized-work/L19_0004_job_quality_checks.sql'
BASE = '/v1/authorized-work'
WRITE, READ = 'business.jobs.write', 'business.records.read'


@pytest.mark.asyncio
async def test_a_second_member_checks_the_work_and_a_failure_reopens_the_job(database_access):
    app = create_app(Settings(database_url=database_access.runtime_url, service_name='service-operations'))
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    organization, job, watch, quote, line, other_line, worker, checker, reader = (str(uuid4()) for _ in range(9))
    people = {'worker': (worker, [WRITE, READ]), 'checker': (checker, [WRITE, READ]), 'reader': (reader, [READ])}
    orders = {'payment': 'paid_held', 'held': False}

    def peers(request):
        token = request.headers.get('Authorization', '').removeprefix('Bearer ')
        member, permissions = people[token]
        path = request.url.path
        if path == '/internal/v1/principal':
            return httpx.Response(200, json={
                'actor': {'subject_id': member, 'organization_id': organization, 'session_id': 'proof'},
                'roles': ['brand'], 'permissions': [], 'organizations': [organization],
                'organization_grants': [{'organization_id': organization, 'permissions': permissions,
                                         'roles': ['technical_staff']}]})
        if path == f'/v1/work-authority/jobs/{job}':
            if request.url.params.get('use') == 'work' and WRITE not in permissions:
                return httpx.Response(403, json={'error': {'code': 'access_denied', 'message': 'Refused.',
                                                           'request_id': 'proof', 'details': None}})
            return httpx.Response(200, json={
                'actor_id': member, 'organization_id': organization, 'subject_id': job, 'watch_id': watch,
                'source_revision': 1, 'quote_id': quote, 'quote_revision': 1, 'policy_revision': 1,
                'accepted_line_ids': [line, other_line], 'required_line_ids': [line, other_line],
                'responsible_actor_id': worker, 'state': 'authorized',
                'valid_until': (datetime.now(timezone.utc) + timedelta(seconds=60)).isoformat(),
                'custody_current': True, 'payment_state': orders['payment'], 'commitment_current': True})
        if path == '/v1/work-authority/jobs':
            return httpx.Response(200, json={'items': [{
                'id': job, 'watch_id': watch, 'order_kind': 'service_job', 'payment_state': orders['payment'],
                'custody': True, 'held': orders['held'], 'created_at': datetime.now(timezone.utc).isoformat()}],
                'next_cursor': None})
        return httpx.Response(404)

    clients = {name: DependencyClient(name, 'http://' + name, transport=httpx.MockTransport(peers))
               for name in ('identity', 'orders')}
    app.state.l19_clients = clients
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations')
    scope = {'organization_id': organization}

    async def record(number, lines, revision, parts=()):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        response = await client.post(BASE + '/commands', params=scope, headers={'Authorization': 'Bearer worker'}, json={
            'schema_version': 'authorized-work.v1', 'operation_id': str(uuid4()), 'subject_id': job, 'watch_id': watch,
            'actor_id': worker, 'organization_id': organization, 'expected_revision': revision, 'source_revision': 1,
            'quote_id': quote, 'quote_revision': 1, 'policy_revision': 1, 'kind': 'progress', 'line_ids': lines,
            'parts': [{'line_id': lines[0], 'reference': reference, 'quantity': 1, 'disposition': disposition}
                      for reference, disposition in parts],
            'readings': [], 'note': f'Step {number}', 'observed_at': now.isoformat(), 'next_actor': worker,
            'next_action': 'Check the work', 'next_review_at': (now + timedelta(hours=1)).isoformat()})
        assert response.status_code == 200, response.text

    async def standing(who):
        response = await client.get(f'{BASE}/subjects/{job}/quality', params=scope,
                                    headers={'Authorization': 'Bearer ' + who})
        assert response.status_code == 200, response.text
        return response.json()

    async def listed(who):
        response = await client.get(BASE + '/jobs', params=scope, headers={'Authorization': 'Bearer ' + who})
        assert response.status_code == 200, response.text
        [item] = response.json()['items']
        return item.get('quality_passed', False)

    def entry(revision, fit=True, **changes):
        finding = {'note': 'Seen', 'passed': True}
        return {'schema_version': 'authorized-work.v1', 'operation_id': str(uuid4()), 'expected_revision': revision,
                'tests': [{'name': 'Timing', 'result': 'Within range', 'passed': True}], 'condition': finding,
                'fit': {'note': 'Seen', 'passed': fit}, 'returned_parts': finding, **changes}

    async def check(body, who):
        return await client.post(f'{BASE}/subjects/{job}/quality', params=scope, json=body,
                                 headers={'Authorization': 'Bearer ' + who})

    async def refused(body, who, status, code):
        response = await check(body, who)
        assert (response.status_code, response.json()['error']['code']) == (status, code), response.text

    try:
        await record(1, [line], 0, [('Old gasket', 'removed_return')])
        assert (await standing('checker'))['blocked'] == 'work_not_complete'
        await refused(entry(1), 'checker', 409, 'work_not_complete')
        await record(2, [other_line], 1, [('Spare spring', 'unused_return')])
        ready = await standing('checker')
        assert not await listed('checker')
        assert (ready['status'], ready['blocked'], ready['revision']) == ('awaiting_check', None, 2)
        assert [part['reference'] for part in ready['return_parts']] == ['Old gasket', 'Spare spring']
        assert (await standing('worker'))['blocked'] == 'own_work'
        assert (await standing('reader'))['blocked'] == 'read_only'
        await refused(entry(2), 'worker', 409, 'own_work')
        await refused(entry(2), 'reader', 403, 'denied')
        await refused(entry(1), 'checker', 409, 'stale')
        for broken in (entry(2, tests=[]), entry(2, passed=True), entry(2, fit={'note': '  ', 'passed': True}),
                       entry(2, condition={'note': 'Seen', 'passed': 'yes'})):
            assert (await check(broken, 'checker')).status_code == 422
        orders['payment'] = 'pending'
        await refused(entry(2), 'checker', 409, 'unpaid')
        orders['payment'] = 'paid_held'
        assert await owner.fetchval('SELECT count(*) FROM l19_authorized_work_checks') == 0

        failure = entry(2, fit=False)
        failed = await check(failure, 'checker')
        assert failed.status_code == 200, failed.text
        assert (failed.json()['status'], failed.json()['revision']) == ('reopened', 3)
        assert failed.json()['checks'][0]['by_you'] is True and failed.json()['checks'][0]['passed'] is False
        assert (await check(failure, 'checker')).json() == failed.json()
        await refused(entry(3), 'checker', 409, 'work_not_complete')
        history = await client.get(f'{BASE}/subjects/{job}/observations', params=scope,
                                   headers={'Authorization': 'Bearer worker'})
        assert history.json()['total'] == 2 and history.json()['complete'] is False, history.text

        await record(3, [line], 3)
        assert (await standing('checker'))['status'] == 'reopened'
        assert not await listed('checker')
        await record(4, [other_line], 4)
        assert (await standing('checker'))['status'] == 'awaiting_check'
        passing = entry(5)
        passed = await check(passing, 'checker')
        assert passed.status_code == 200, passed.text
        assert (passed.json()['status'], [item['passed'] for item in passed.json()['checks']]) == ('passed', [True, False])
        # Passed work takes no further check; the same one sent again still answers.
        assert passed.json()['blocked'] == 'already_passed'
        # The jobs list says so too, to everyone in the business, so the job no longer reads as waiting for work.
        assert [await listed(who) for who in ('checker', 'worker', 'reader')] == [True, True, True]
        assert (await check(passing, 'checker')).json() == passed.json()
        await refused(entry(passed.json()['revision']), 'checker', 409, 'already_passed')
        assert await owner.fetchval('SELECT count(*) FROM l19_authorized_work_checks') == 2

        # The new table comes out alone and its migration puts it back.
        assert await owner.fetchval('SELECT count(*) FROM migration_ledger WHERE step_id=$1', STEP) == 1
        await owner.execute((MODULE / 'downgrade/L19_0004_job_quality_checks.sql').read_text())
        assert await owner.fetchval("SELECT to_regclass('l19_authorized_work_checks')") is None
        assert await owner.fetchval("SELECT to_regclass('l19_authorized_work_operations') IS NOT NULL")
        assert await owner.fetchval('SELECT count(*) FROM migration_ledger WHERE step_id=$1', STEP) == 0
        migration = (MODULE / 'migrations/L19_0004_job_quality_checks.sql').read_text()
        await owner.execute(migration)
        await owner.execute(migration)
        assert await owner.fetchval("SELECT to_regclass('l19_authorized_work_checks') IS NOT NULL")
    finally:
        await client.aclose()
        for value in clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()
