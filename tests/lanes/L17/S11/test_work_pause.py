"""A retained incident pause prevents current quality preservation."""
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID
import httpx
import pytest
from service_app.modules import discover

MODULES = Path('/app/modules')
if not MODULES.is_dir():
    MODULES = Path(__file__).resolve().parents[4] / 'services/service-operations/modules'


@pytest.mark.asyncio
@pytest.mark.parametrize('work', [None, {'observation_digests': {}}])
async def test_current_refuses_paused_or_incomplete_work(monkeypatch, work):
    module = next(item for item in discover(MODULES) if item.id == 'L17.quality')
    current = module.load('provider.py:current')
    import sys
    provider = sys.modules[current.__module__]
    job_id, org = UUID(int=2), UUID(int=5)
    shared = dict(actor_id=str(UUID(int=4)), watch_id=str(UUID(int=3)), quote_id=str(UUID(int=6)), quote_revision=1,
                  policy_revision=1, scope_revision=1, assignment_revision=1, source_revision=1,
                  required_line_ids=[str(UUID(int=7))], work_state='authorized')

    async def evidence(request, job, organization, facts):
        assert (job, organization, facts) == (job_id, org, shared)
        return work

    async def authority(*args):
        return shared

    monkeypatch.setattr(provider, 'prerequisite', authority)
    monkeypatch.setattr(provider, 'work_evidence', evidence)
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=UUID(int=4), organization_id=org))
    with pytest.raises(module.load('core.py:Refused'), match='work_paused_or_incomplete'):
        await current(None, actor, job_id, org)


@pytest.mark.asyncio
@pytest.mark.parametrize('valid, movement, omitted, custody_read', [
    (True, 'none', False, 'current'),
    (True, 'refund_pending', False, 'current'),
    (False, 'none', False, 'current'),
    (None, 'none', False, 'current'),
    (True, 'none', 'mandatory', 'current'),
    (True, 'none', 'optional', 'current'),
    (True, 'none', False, 'superseded'),
    (True, 'none', False, 'denied'),
    (True, 'none', False, 'different_revision'),
    (True, 'none', False, 'different_time'),
])
@pytest.mark.parametrize('paid_total', [299, 300])
async def test_quality_binds_selected_business_and_custody(
        monkeypatch, valid, movement, omitted, paid_total, custody_read):
    import sys
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current

    module = next(item for item in discover(MODULES)
                  if item.id == 'L17.quality')
    current = module.load('provider.py:current')
    _, source, now = fixture()
    job = Current(**source).model_dump(mode='json')
    job.update(order_id=str(UUID(int=20)), custody_receipt_id=str(UUID(int=21)), custody_revision=1,
               source_revision=1, work_state='authorized')
    org, job_id = source['organization_id'], source['job_id']
    custody = dict(id=job['custody_receipt_id'], order_id=job['order_id'],
                   organization_id=str(org), revision=1, received_at=now.replace(year=2020).isoformat())
    if valid is not None:
        custody['valid'] = valid

    buyer = UUID(int=22)
    selected = list(job['required_line_ids'])
    if omitted:
        selected.append(str(UUID(int=23)))
    job['accepted_quote'] = dict(
        id=job['quote_id'], organization_id=job['organization_id'], revision=job['quote_revision'],
        source_revision=1, policy={'revision': job['policy_revision']}, currency='USD',
        state='accepted', buyer_id=str(buyer),
        lines=[{'id': line, 'mandatory': line in job['required_line_ids'] or omitted == 'mandatory'}
               for line in selected],
        decision={'state': 'accepted', 'actor_id': str(buyer), 'selected_line_ids': selected,
                  'amounts': {'payable_minor': 300}},
    )
    job['custody_receipt'] = custody

    async def evidence(request, job_id, organization, facts):
        return dict(revision=1, completed_line_ids=job['required_line_ids'],
                    observation_digests={line: 'a' * 64 for line in job['required_line_ids']},
                    performer_ids=job['performer_ids'])

    async def authority(*args):
        return job

    async def order_facts(request, order_id):
        assert order_id == UUID(job['order_id'])
        return (
            SimpleNamespace(order_id=order_id, watch_id=UUID(job['watch_id']), organization_id=org,
                            quote_id=UUID(job['quote_id']), quote_revision=job['quote_revision'], order_revision=3,
                            current=True, state='paid_held', buyer_id=buyer),
            SimpleNamespace(order_id=order_id, state='paid_held', movement_status=movement,
                            reserved_minor=0),
        )

    monkeypatch.setattr(sys.modules[current.__module__], 'prerequisite', authority)
    monkeypatch.setattr(sys.modules[current.__module__], 'work_evidence', evidence)
    async def paid_order(request, order_id):
        assert order_id == UUID(job['order_id'])
        return SimpleNamespace(order_id=order_id, watch_id=UUID(job['watch_id']), organization_id=org,
                               quote_id=UUID(job['quote_id']), quote_revision=job['quote_revision'],
                               revision=3, buyer_id=buyer, currency='USD', is_demo=False,
                               paid=True, state='paid_held', order_kind='customization_job', total_minor=paid_total)

    monkeypatch.setattr(sys.modules[current.__module__], 'paid_order', paid_order)
    monkeypatch.setattr(sys.modules[current.__module__], 'current_order_facts', order_facts)
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=source['actor_id'], organization_id=org))

    async def receipt(method, path, *, headers):
        assert (method, path) == ('GET', f"/v1/custody/receipts/{custody['id']}")
        assert headers == {'Authorization': 'Bearer test-reviewer', 'X-Request-ID': 'test-quality'}
        if custody_read == 'denied':
            return httpx.Response(403)
        if custody_read == 'superseded':
            return httpx.Response(409)
        received = dict(custody)
        if custody_read == 'different_revision':
            received['revision'] += 1
        if custody_read == 'different_time':
            received['received_at'] = now.isoformat()
        return httpx.Response(200, json=received)

    request = SimpleNamespace(
        headers={'Authorization': 'Bearer test-reviewer'},
        state=SimpleNamespace(request_id='test-quality'),
        app=SimpleNamespace(state=SimpleNamespace(service_source_client_orders=SimpleNamespace(request=receipt))),
    )
    if custody_read == 'denied':
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as denied:
            await current(request, actor, job_id, org)
        assert denied.value.status_code == 403
    elif not valid or custody_read != 'current':
        with pytest.raises(ConnectionError, match='custody_unavailable'):
            await current(request, actor, job_id, org)
    elif omitted or paid_total != 300:
        with pytest.raises(module.load('core.py:Refused'), match='accepted_scope_mismatch'):
            await current(request, actor, job_id, org)
    else:
        facts = await current(request, actor, job_id, org)
        assert facts.custody_current
        assert facts.payment_held is (movement == 'none')
        for state in ('declined', 'denied'):
            job['work_state'] = state
            with pytest.raises(module.load('core.py:Refused'), match='work_not_authorized'):
                await current(request, actor, job_id, org)
        del job['work_state']
        with pytest.raises(ConnectionError):
            await current(request, actor, job_id, org)


@pytest.mark.asyncio
async def test_operation_lookup_uses_authenticated_scope_without_job(monkeypatch):
    import sys
    from contextlib import asynccontextmanager
    from datetime import datetime, timedelta, timezone
    from bt_runtime.app.settings import Settings
    from service_app.main import create_app
    from httpx import ASGITransport, AsyncClient
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current, Record

    module = next(item for item in discover(MODULES) if item.id == 'L17.quality')
    route = module.load('routes.py:operation')
    routes = sys.modules[route.__module__]
    provider = sys.modules[routes.job_authority.__module__]
    raw, source, _ = fixture()
    command = Record.model_validate(raw)
    reviewer, org, job, operation = (
        command.actor_id, command.organization_id, command.job_id, command.operation_id)
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=reviewer, organization_id=org))
    receipt = dict(operation_id=str(operation), state='satisfactory',
                   next_actor='business', next_review_at=None)
    now = datetime.now(timezone.utc)
    facts = Current.model_validate({**source, 'checked_at': now,
        'valid_until': now + timedelta(minutes=1)}).model_dump(mode='json')
    facts.update(work_state='paused', work_revision=2, assignment_revision=2, quote_revision=2)
    checked = []
    former_performer = False
    job_unavailable = True

    class Transaction:
        async def fetchval(self, sql, *scope):
            assert "body->>'kind'='progress'" in sql
            assert scope == (job, org, reviewer, str(command.watch_id))
            return former_performer

        async def fetchrow(self, sql, identifier, organization, person):
            assert (organization, person) == (org, reviewer)
            if identifier == operation:
                return dict(job=job, receipt=receipt, followup=None, command=command.model_dump_json())

    @asynccontextmanager
    async def acquire():
        yield Transaction()

    async def assignment(request, name, *scope):
        assert scope == (job, reviewer, org)
        checked.append(name)
        if job_unavailable:
            assert name == 'quality_job_authority'
            raise ConnectionError('test-job-unavailable')
        return facts

    async def current(*args):
        pytest.fail('Historical receipt lookup must not require live readiness')

    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=MODULES))
    app.state.pool = SimpleNamespace(acquire=acquire)

    async def principal():
        return actor

    app.dependency_overrides[routes.principal] = principal
    monkeypatch.setattr(provider, 'prerequisite', assignment)
    monkeypatch.setattr(routes, 'current', current)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        path = '/internal/v1/quality/operations/'
        assert (await client.get(path + str(UUID(int=50)))).status_code == 404
        assert (await client.get(path + str(operation))).status_code == 503
        job_unavailable = False
        result = await client.get(path + str(operation))
        assert result.json() == {**receipt, 'lines': command.model_dump(mode='json')['lines']}
        former_performer = True
        assert (await client.get(path + str(operation))).status_code == 403
        former_performer = False
        facts['watch_id'] = str(UUID(int=51))
        assert (await client.get(path + str(operation))).status_code == 409
        facts.update(watch_id=str(command.watch_id), permitted=False)
        assert (await client.get(path + str(operation))).status_code == 403
    assert checked == ['quality_job_authority'] * 5


@pytest.mark.asyncio
async def test_quality_line_page_uses_published_fields(monkeypatch):
    import sys
    from datetime import datetime, timedelta, timezone
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current

    module = next(item for item in discover(MODULES)
                  if item.id == 'L17.quality')
    lines = module.load('routes.py:lines')
    _, source, _ = fixture()
    now = datetime.now(timezone.utc)
    facts = Current(**{**source, 'checked_at': now, 'valid_until': now + timedelta(minutes=1)})

    async def current(*args):
        return facts

    monkeypatch.setattr(sys.modules[lines.__module__], 'current', current)
    actor = SimpleNamespace(actor=SimpleNamespace(organization_id=facts.organization_id))
    page = await lines(facts.job_id, None, 0, 5, actor)
    assert page == dict(schema_version='quality.v1', scope_revision=facts.scope_revision,
                        work_revision=facts.work_revision, offset=0, limit=5,
                        total=len(facts.required_line_ids),
                        lines=[dict(line_id=str(line), test_keys=sorted(facts.required_tests[line]))
                               for line in sorted(facts.required_line_ids, key=str)[:5]])


@pytest.mark.asyncio
@pytest.mark.parametrize('wrong_actor', [True, False])
async def test_job_authority_binds_reviewer_and_work(monkeypatch, wrong_actor):
    import sys

    module = next(item for item in discover(MODULES) if item.id == 'L17.quality')
    current = module.load('provider.py:current')
    job, organization = UUID(int=1), UUID(int=2)
    reviewer = UUID(int=5)
    binding = dict(watch_id=str(UUID(int=3)), quote_id=str(UUID(int=4)), quote_revision=1,
                   policy_revision=1, scope_revision=1, assignment_revision=1)

    async def evidence(*args):
        pytest.fail('Unmatched authority must not read work evidence')

    async def authority(*args):
        return {**binding, 'source_revision': 1,
                'actor_id': str(UUID(int=6) if wrong_actor else reviewer)}

    monkeypatch.setattr(sys.modules[current.__module__], 'prerequisite', authority)
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=reviewer, organization_id=organization))
    if wrong_actor:
        monkeypatch.setattr(sys.modules[current.__module__], 'work_evidence', evidence)
        with pytest.raises(module.load('core.py:Refused'), match='denied'):
            await current(None, actor, job, organization)
    else:
        read = module.load('provider.py:work_evidence')
        with pytest.raises(ConnectionError):
            await read(None, job, organization, {**binding, 'source_revision': True})


@pytest.mark.parametrize('field', ['tests', 'fit', 'returned_parts'])
def test_quality_rejects_changed_actual_findings(field):
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current, Record, observation_digest

    module = next(item for item in discover(MODULES) if item.id == 'L17.quality')
    evaluate = module.load('core.py:evaluate')
    raw, source, _ = fixture()
    line = raw['lines'][0]
    digest = observation_digest({test['key']: test['actual'] for test in line['tests']},
                                line['fit']['actual'], line['returned_parts']['actual'])
    facts = Current(**source, observation_digests={line['line_id']: digest})
    assert evaluate(Record(**raw), facts, verify_observations=True) == 'satisfactory'
    actual = 'A different finding'
    line[field] = ([{**line[field][0], 'actual': actual}] if field == 'tests'
                   else {**line[field], 'actual': actual})
    with pytest.raises(module.load('core.py:Refused'), match='work_observation_mismatch'):
        evaluate(Record(**raw), facts, verify_observations=True)


@pytest.mark.asyncio
async def test_quality_transport_authenticates_before_reading_and_accepts_large_record(monkeypatch):
    import sys
    from fastapi import HTTPException, Request
    from bt_runtime.app.settings import Settings
    from service_app.main import create_app
    from httpx import ASGITransport, AsyncClient
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Record

    module = next(item for item in discover(MODULES) if item.id == 'L17.quality')
    route = module.load('routes.py:record')
    routes = sys.modules[route.__module__]
    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=MODULES))

    async def identity(request: Request):
        if request.headers.get('Authorization') != 'Bearer test-reviewer':
            raise HTTPException(401)
        return object()

    async def record_current(body, request, actor):
        return len(body.lines)

    app.dependency_overrides[routes.principal] = identity
    monkeypatch.setattr(routes, 'record_current', record_current)
    raw, _, _ = fixture()
    check = dict(key='💎' * 120, actual='💎' * 2000, satisfactory=True)
    tests = [{**check, 'key': f'{index:02d}' + '💎' * 118} for index in range(30)]
    raw['lines'] = [dict(line_id=UUID(int=index), tests=tests, condition=check,
                         fit=check, returned_parts=check) for index in range(1, 101)]
    payload = Record.model_validate(raw).model_dump_json().encode()
    assert 26 * 1024 * 1024 < len(payload) < routes.MAX_RECORD_BYTES
    assert routes.MAX_RECORD_BYTES == 32 * 1024 * 1024

    async def unread_body():
        pytest.fail('The body was read before authentication')
        yield b''

    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        path = '/internal/v1/quality/records'
        denied = await client.post(path, content=unread_body())
        assert denied.status_code == 401
        headers = {'Authorization': 'Bearer test-reviewer', 'Content-Type': 'application/json'}
        response = await client.post(path, content=payload, headers=headers)
        assert response.status_code == 200
        assert response.json() == 100
        assert (await client.post('/v1/maintenance/requests', content=payload, headers=headers)).status_code == 413
        monkeypatch.setattr(routes, 'MAX_RECORD_BYTES', len(payload) - 1)
        assert (await client.post(path, content=payload, headers=headers)).status_code == 413


@pytest.mark.asyncio
@pytest.mark.parametrize(('source_failure', 'status', 'persists'), [
    ('assignment_unavailable', 503, False),
    ('job_unavailable', None, True),
    ('job_unavailable_assignment_revoked', 403, False),
    ('unassigned', 403, False),
    ('work_unavailable', None, True),
    ('custody_denied', 403, False),
])
async def test_pending_requires_current_job_assignment(monkeypatch, source_failure, status, persists):
    from datetime import datetime, timedelta, timezone
    import sys
    from fastapi import HTTPException
    from bt_contracts_core.errors import PublicError
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current, Record

    module = next(item for item in discover(MODULES)
                  if item.id == 'L17.quality')
    record = module.load('routes.py:record_current')
    routes = sys.modules[record.__module__]
    provider = sys.modules[routes.job_authority.__module__]
    raw, source, _ = fixture()
    body = Record.model_validate(raw)
    now = datetime.now(timezone.utc)
    job = Current(**{**source, 'checked_at': now, 'valid_until': now + timedelta(minutes=1)})
    job = job.model_dump(mode='json')
    if source_failure == 'unassigned':
        job['quality_reviewer_id'] = str(UUID(int=999))

    async def authority(request, name, *scope):
        assert scope == (body.job_id, body.actor_id, body.organization_id)
        if name == 'quality_reviewer_authority':
            if source_failure == 'assignment_unavailable':
                raise ConnectionError('test-unavailable')
            return {**job, 'permitted': source_failure == 'job_unavailable'}
        assert name == 'quality_job_authority'
        if source_failure == 'assignment_unavailable' or source_failure.startswith('job_unavailable'):
            raise TimeoutError('test-unavailable')
        return job

    async def unavailable(*args, **kwargs):
        if source_failure == 'custody_denied':
            raise HTTPException(403)
        raise TimeoutError('test-unavailable')

    saved = []

    async def pending(self, command, *, authority_deadline):
        assert authority_deadline == datetime.fromisoformat(job['valid_until'])
        saved.append(command.operation_id)
        return {'state': 'pending'}

    monkeypatch.setattr(provider, 'prerequisite', authority)
    monkeypatch.setattr(routes, 'current', unavailable)
    monkeypatch.setattr(routes.Store, 'pending', pending)
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=body.actor_id, organization_id=body.organization_id))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None)))
    if status:
        with pytest.raises((HTTPException, PublicError)) as denied:
            await record(body, request, actor)
        error = denied.value
        assert (error.status if isinstance(error, PublicError) else error.status_code) == status
    else:
        assert await record(body, request, actor) == {'state': 'pending'}
    assert saved == ([body.operation_id] if persists else [])


@pytest.mark.asyncio
@pytest.mark.parametrize('terminal', [False, True])
@pytest.mark.parametrize('assignment', [
    'current', 'revoked', 'unavailable', 'independent', 'former_performer', 401, 403,
])
async def test_pending_lookup_requires_current_review_assignment(monkeypatch, assignment, terminal):
    from contextlib import asynccontextmanager
    import sys
    from fastapi import HTTPException
    from bt_contracts_core.errors import PublicError
    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Record

    module = next(item for item in discover(MODULES)
                  if item.id == 'L17.quality')
    operation = module.load('routes.py:operation')
    routes = sys.modules[operation.__module__]
    command = Record.model_validate(fixture()[0])
    pending = {'state': 'pending', 'next_action': 'retry_current_quality_sources',
               'next_actor': str(command.actor_id), 'next_review_at': '2026-11-17T12:15:00Z'}
    receipt = {'state': 'satisfactory'} if terminal else pending
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=command.actor_id,
                                                  organization_id=command.organization_id))

    class Transaction:
        async def fetchval(self, sql, *scope):
            assert scope == (command.job_id, command.organization_id, command.actor_id,
                             str(command.watch_id))
            return assignment == 'former_performer'

        async def fetchrow(self, sql, identifier, organization, person):
            assert (identifier, organization, person) == (
                command.operation_id, command.organization_id, command.actor_id)
            return dict(job=command.job_id, command=command.model_dump_json(), receipt=receipt,
                        followup=pending if terminal else None)

    @asynccontextmanager
    async def acquire():
        yield Transaction()

    async def authorize(request, principal, retained, *, historical):
        assert principal == actor and retained == command and historical is terminal
        if assignment == 'revoked':
            raise routes.Refused('denied')
        if assignment in ('unavailable', 'independent'):
            raise ConnectionError('test-unavailable')

    async def independent(request, principal, retained, *, historical):
        assert principal == actor and retained == command and historical is terminal
        if assignment == 'unavailable':
            raise ConnectionError('test-unavailable')
        assert assignment == 'independent'

    async def unavailable(*args):
        pytest.fail('Follow-up lookup should use the current reviewer assignment')

    if isinstance(assignment, int):
        from httpx import Response
        from service_app import sources

        async def upstream(method, path, *, headers):
            assert method == 'GET' and path.startswith('/internal/v1/service-quality-authority?')
            return Response(assignment)

        def source_client(request, destination, *, boundary):
            assert (destination, boundary) == ('orders', 'quality_job_authority')
            return SimpleNamespace(request=upstream)

        monkeypatch.setattr(sources, 'client', source_client)
        monkeypatch.setattr(sources, 'service_headers', lambda *args: {})
    else:
        monkeypatch.setattr(routes, 'job_authority', authorize)
    monkeypatch.setattr(routes, 'reviewer_authority', independent)
    monkeypatch.setattr(routes, 'current', unavailable)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        pool=SimpleNamespace(acquire=acquire))))
    args = (command.operation_id, request, None, actor)
    if assignment in ('current', 'independent'):
        assert await operation(*args) == pending
    else:
        with pytest.raises((HTTPException, PublicError)) as denied:
            await operation(*args)
        error = denied.value
        assert (error.status if isinstance(error, PublicError) else error.status_code) == (
            assignment if isinstance(assignment, int) else (503 if assignment == 'unavailable' else 403))
    if isinstance(assignment, int):
        with pytest.raises(HTTPException) as denied:
            await routes.record_current(command, request, actor)
        assert denied.value.status_code == assignment


@pytest.mark.asyncio
@pytest.mark.parametrize('permitted, status, code', [
    (False, 403, 'denied'),
    (True, 409, 'stale_revision'),
])
async def test_quality_command_reports_denial_and_staleness(monkeypatch, permitted, status, code):
    from datetime import datetime, timedelta, timezone
    import sys

    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current, Record
    from bt_runtime.app.settings import Settings
    from httpx import ASGITransport, AsyncClient
    from service_app.main import create_app

    module = next(item for item in discover(MODULES) if item.id == 'L17.quality')
    routes = sys.modules[module.load('routes.py:record').__module__]
    provider = sys.modules[routes.job_authority.__module__]
    command, source, _ = fixture()
    now = datetime.now(timezone.utc)
    facts = Current(**{**source, 'checked_at': now, 'valid_until': now + timedelta(minutes=1),
                       'permitted': permitted, 'scope_revision': 2})

    async def authority(*args):
        return facts.model_dump(mode='json')

    async def identity():
        return SimpleNamespace(actor=SimpleNamespace(subject_id=facts.actor_id,
                                                      organization_id=facts.organization_id))

    monkeypatch.setattr(provider, 'prerequisite', authority)
    app = create_app(Settings(database_url='postgresql://unused/unused', modules_path=MODULES))
    app.state.pool = None
    app.dependency_overrides[routes.principal] = identity
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        result = await client.post('/internal/v1/quality/records', json=Record(**command).model_dump(mode='json'))
    assert result.status_code == status
    assert result.json()['error']['code'] == code


@pytest.mark.asyncio
async def test_repair_preparation_and_line_reads_require_current_scope(monkeypatch):
    import sys
    from contextlib import asynccontextmanager
    from datetime import datetime, timedelta, timezone

    from bt_contracts.service.quality.fixtures import fixture
    from bt_contracts.service.quality.v1 import Current, RepairScope
    from bt_contracts_core.errors import PublicError

    module = next(item for item in discover(MODULES) if item.id == 'L17.quality')
    routes = sys.modules[module.load('routes.py:context').__module__]
    _, source, _ = fixture()
    now = datetime.now(timezone.utc)
    scope = RepairScope(case_id=UUID(int=30), assessment_id=UUID(int=31), buyer_id=UUID(int=32))
    facts = Current(**{**source, 'checked_at': now, 'valid_until': now + timedelta(minutes=1)},
                    source_revision=2, repair_scope=scope)
    actor = SimpleNamespace(actor=SimpleNamespace(organization_id=facts.organization_id))
    scope_current = True

    class Transaction:
        @asynccontextmanager
        async def transaction(self, *, isolation, readonly):
            assert isolation == 'repeatable_read' and readonly
            yield

        async def fetchval(self, query, *args):
            assert 'quality_records' in query
            return 3

    @asynccontextmanager
    async def acquire():
        yield Transaction()

    async def current(*args):
        return facts

    async def repair_scope(tx, binding, source_revision, repair, line_ids):
        assert (binding, source_revision, repair, line_ids) == (facts, 2, scope, facts.required_line_ids)
        return scope_current

    monkeypatch.setattr(routes, 'current', current)
    monkeypatch.setattr(routes, 'repair_scope_current', repair_scope)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        pool=SimpleNamespace(acquire=acquire))))
    assert (await routes.context(facts.job_id, request, actor))['expected_revision'] == 3
    assert (await routes.lines(facts.job_id, request, 0, 5, actor))['total'] == len(facts.required_line_ids)
    scope_current = False
    for read in (routes.context(facts.job_id, request, actor),
                 routes.lines(facts.job_id, request, 0, 5, actor)):
        with pytest.raises(PublicError) as error:
            await read
        assert error.value.status == 409 and error.value.code == 'stale_repair_scope'
