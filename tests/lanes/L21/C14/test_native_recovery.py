from contextlib import asynccontextmanager, nullcontext
from dataclasses import asdict
from inspect import getmodule
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from bt_runtime.modules import Module


@pytest.mark.asyncio
@pytest.mark.parametrize('mismatch', [None, 'acceptance_id', 'acceptance_revision', 'order_kind', 'wrong_total', 'missing_total', 'allocation_race'])
async def test_repair_checks_retained_service_acceptance_before_job_authorization(monkeypatch, mismatch):
    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/brand-jobs'
    provider = Module(id='L21.brand-jobs', root=root, routes=(), migrations=(), authorization=None,
                      fixtures={}, hooks={}, workers=()).load('native.py:CurrentProviders')
    native = getmodule(provider)
    from bt_contracts.orders.brand_jobs.contract import Command

    order_id, acceptance_id = uuid4(), uuid4()
    command = Command('test-repair', str(uuid4()), str(uuid4()), str(uuid4()), str(uuid4()), 2,
                      str(uuid4()), 1, 1, kind='repair', service_acceptance_id=str(acceptance_id),
                      service_total_minor=None if mismatch == 'missing_total' else 999 if mismatch == 'wrong_total' else 1000)
    allocation = SimpleNamespace(
        watch_id=command.watch_id, quote_id=command.quote_id, organization_id=command.organization_id,
        quote_revision=command.quote_revision, policy_revision=command.policy_revision, buyer_id=command.subject_id,
        order_kind='customization_job' if mismatch == 'order_kind' else 'service_job',
        source_id=uuid4() if mismatch == 'acceptance_id' else acceptance_id,
        source_revision=1 if mismatch == 'acceptance_revision' else 2, total_minor=1000,
    )
    tx = SimpleNamespace(transaction=nullcontext, fetchrow=AsyncMock(return_value=None), fetchval=AsyncMock(side_effect=[order_id, {}]),
                         execute=AsyncMock())

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    order = {'id': order_id}
    monkeypatch.setattr(native, 'unit_of_work', transaction)
    locks = []

    async def lock_order(tx, selected):
        assert selected == order_id
        locks.append('order')
        return order

    async def lock_watch(tx, selected):
        assert str(selected) == command.watch_id
        locks.append('watch')
        return {'source_id': uuid4() if mismatch == 'allocation_race' else order_id}

    monkeypatch.setattr(native, 'lock_watch', lock_watch)
    monkeypatch.setattr(native, 'lock_order', lock_order)
    monkeypatch.setattr(native, 'JobBinding', SimpleNamespace(model_validate=lambda value: allocation))
    reader = AsyncMock(return_value=None)
    jobs = provider(None, reader)

    if mismatch == 'allocation_race':
        with pytest.raises(native.UnknownOperation, match='job_operation_unknown'):
            await jobs.resolve(command, create=True, request_id='test-repair')
        reader.assert_not_awaited()
        assert tx.fetchval.await_count == 1
    elif mismatch:
        with pytest.raises(native.UnknownOperation, match='job_operation_unknown'):
            await jobs.resolve(command, create=True, request_id='test-repair')
        reader.assert_not_awaited()
    else:
        with pytest.raises(ConnectionError, match='job_sources_unavailable'):
            await jobs.resolve(command, create=True, request_id='test-repair')
        reader.assert_awaited_once_with(tx, command, order)
    assert locks == ['order', 'watch']
    assert tx.execute.await_count == 1
    assert 'pg_advisory_xact_lock' in tx.execute.await_args.args[0]


@pytest.mark.asyncio
async def test_original_job_recovers_after_grant_consumption(monkeypatch):
    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/brand-jobs'
    provider = Module(id='L21.brand-jobs', root=root, routes=(), migrations=(), authorization=None,
                      fixtures={}, hooks={}, workers=()).load('native.py:CurrentProviders')
    native = getmodule(provider)
    from bt_contracts.orders.brand_jobs.contract import Command

    order_id, grant_id, job_id = [uuid4() for _ in range(3)]
    command = Command('test-authorization', str(uuid4()), str(uuid4()), str(uuid4()), str(uuid4()), 1,
                      str(uuid4()), 1, 1)
    allocation = SimpleNamespace(grant_id=grant_id, grant_revision=1, watch_id=command.watch_id,
                                 quote_id=command.quote_id, organization_id=command.organization_id,
                                 quote_revision=command.quote_revision, policy_revision=command.policy_revision,
                                 buyer_id=command.subject_id)
    order = {'id': order_id}
    scope = SimpleNamespace(order_id=str(order_id), authority_current=True, buyer_id=command.subject_id,
                            watch_id=command.watch_id, organization_id=command.organization_id,
                            assignee_id='test-assignee', assignee_qualified=True, grant_current=False,
                            source_revision=1)
    receipt = {'job_id': str(job_id), 'state': 'authorized', 'binding': asdict(command),
               'assignee_id': scope.assignee_id, 'source_revision': scope.source_revision}
    saved = {'order_id': order_id, 'command': asdict(command), 'receipt': receipt, 'assignee_id': scope.assignee_id}
    tx = SimpleNamespace(transaction=nullcontext, fetchrow=AsyncMock(side_effect=lambda sql, *args: (
                             saved if 'FROM l21_brand_job_operations' in sql else None
                         )),
                         fetchval=AsyncMock(side_effect=lambda sql, *args: (
                             {} if 'FROM l13_job_bindings' in sql else None
                         )), execute=AsyncMock())

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'JobBinding', SimpleNamespace(model_validate=lambda value: allocation))
    monkeypatch.setattr(native, 'lock_watch', AsyncMock(return_value={'source_id': uuid4()}))
    monkeypatch.setattr(native, 'lock_order', AsyncMock(return_value=order))
    monkeypatch.setattr(native, 'financial_readiness', AsyncMock(side_effect=AssertionError('creation check')))
    reader = AsyncMock(side_effect=AssertionError('creation scope'))
    reader.recovery_scope = AsyncMock(return_value=scope)
    reader.consume = AsyncMock()
    jobs = provider(None, reader)

    for create in (False, True):
        assert await jobs.resolve(command, create=create, request_id='test-recovery') == receipt
    reader.recovery_scope.assert_awaited_with(tx, command, order, allocation)
    reader.consume.assert_not_awaited()
    assert tx.execute.await_count == 2

    scope.authority_current = False
    with pytest.raises(PermissionError, match='job_scope_denied'):
        await jobs.resolve(command, create=False, request_id='test-revoked')


@pytest.mark.asyncio
async def test_lookup_cannot_claim_an_unused_operation(monkeypatch):
    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/brand-jobs'
    provider = Module(id='L21.brand-jobs', root=root, routes=(), migrations=(), authorization=None,
                      fixtures={}, hooks={}, workers=()).load('native.py:CurrentProviders')
    native = getmodule(provider)
    from bt_contracts.orders.brand_jobs.contract import Command

    command = Command('test-unused-operation', str(uuid4()), str(uuid4()), str(uuid4()), str(uuid4()), 1,
                      str(uuid4()), 1, 1)
    tx = SimpleNamespace(transaction=nullcontext, fetchrow=AsyncMock(return_value=None), fetchval=AsyncMock(return_value=None),
                         execute=AsyncMock())

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'lock_watch', AsyncMock())
    reader = AsyncMock()
    with pytest.raises(native.UnknownOperation, match='job_operation_unknown'):
        await provider(None, reader).resolve(command, create=False, request_id='test-lookup')
    reader.assert_not_awaited()
    assert tx.execute.await_count == 1
    assert 'pg_advisory_xact_lock' in tx.execute.await_args.args[0]


@pytest.mark.asyncio
@pytest.mark.parametrize("new_allocation", [False, True])
async def test_pending_lookup_uses_the_order_bound_before_watch_expiry(monkeypatch, new_allocation):
    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/brand-jobs'
    provider = Module(id='L21.brand-jobs', root=root, routes=(), migrations=(), authorization=None,
                      fixtures={}, hooks={}, workers=()).load('native.py:CurrentProviders')
    native = getmodule(provider)
    from bt_contracts.orders.brand_jobs.contract import Command

    order_id, operator = uuid4(), uuid4()
    command = Command('test-pending-job', str(uuid4()), str(uuid4()), str(uuid4()), str(uuid4()), 1,
                      str(uuid4()), 1, 1)
    allocation = SimpleNamespace(watch_id=command.watch_id, quote_id=command.quote_id,
                                 organization_id=command.organization_id, quote_revision=command.quote_revision,
                                 policy_revision=command.policy_revision,
                                 buyer_id=command.subject_id)
    order = {'id': order_id}
    scope = SimpleNamespace(order_id=str(order_id), authority_current=True, buyer_id=command.subject_id,
                            watch_id=command.watch_id, organization_id=command.organization_id)
    from datetime import datetime, timezone

    now = datetime.now(timezone.utc)
    saved = dict(order_id=order_id, command=asdict(command), operator_id=operator,
                 opened_at=now, next_review_at=now, escalate_at=now, next_action='reconcile_original_job', pending_reason='payment_reconciliation')
    current_operator = uuid4()
    tx = SimpleNamespace(transaction=nullcontext, fetchrow=AsyncMock(side_effect=[None, saved, saved]),
                         fetchval=AsyncMock(side_effect=[asdict(command), current_operator]), execute=AsyncMock())

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'JobBinding', SimpleNamespace(model_validate=lambda value: allocation))
    monkeypatch.setattr(native, 'lock_watch', AsyncMock(return_value={'source_id': uuid4() if new_allocation else None}))
    lock = AsyncMock(return_value=order)
    monkeypatch.setattr(native, 'lock_order', lock)
    reader = AsyncMock(side_effect=AssertionError('creation scope'))
    reader.recovery_scope = AsyncMock(return_value=scope)
    result = await provider(None, reader).resolve(command, create=False, request_id='test-lookup')
    reader.recovery_scope.assert_awaited_once_with(tx, command, order, allocation)
    lock.assert_awaited_once_with(tx, order_id)
    assert result['state'] == 'pending'
    assert result['next_actor'] == result['recovery']['operator_id'] == str(current_operator)
    assert result['recovery']['escalation_actor_id'] == str(current_operator)
    assert result['recovery']['opened_at'] == saved['opened_at'].isoformat()
    assert result['next_review_at'] == saved['next_review_at'].isoformat()
    assert result['recovery']['escalate_at'] == saved['escalate_at'].isoformat()
    assert saved['operator_id'] == operator
    assert result['next_action'] == 'reconcile_original_job'


@pytest.mark.asyncio
async def test_get_operation_scopes_both_receipt_and_pending_lookup():
    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/brand-jobs'
    original = Module(id='L21.brand-jobs', root=root, routes=(), migrations=(), authorization=None,
                      fixtures={}, hooks={}, workers=()).load('native_routes.py:original')
    from fastapi import HTTPException

    actor_id, organization_id = uuid4(), uuid4()
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=actor_id, organization_id=organization_id))
    pool = SimpleNamespace(fetchval=AsyncMock(return_value=None))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
    with pytest.raises(HTTPException) as missing:
        await original('test-private-operation', request, actor)
    assert missing.value.status_code == 404
    query, *parameters = pool.fetchval.await_args.args
    assert "command->>'organization_id'=$3" in query
    assert 'a.operator_id=$2' in query
    assert parameters == ['test-private-operation', actor_id, str(organization_id)]


@pytest.mark.asyncio
@pytest.mark.parametrize('scenario', [
    'stale', 'timeout', 'timeout_denied', 'repair_timeout', 'repair_timeout_denied',
    'assigned_operator', 'assignment_changed_after_commit', 'grant_timeout', 'grant_connection_error',
    'grant_unconfirmed', 'policy_mismatch', 'repair_policy_mismatch',
    'missing_execution_grant', 'allocation_grant', 'wrong_execution_grant', 'wrong_execution_revision',
])
async def test_authorization_stale_or_recovers_original_timeout(monkeypatch, scenario):
    from dataclasses import replace
    from datetime import datetime, timezone

    from fastapi import HTTPException
    from bt_contracts.orders.brand_jobs.contract import Command, Scope

    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/brand-jobs'
    module = Module(id='L21.brand-jobs', root=root, routes=(), migrations=(), authorization=None,
                    fixtures={}, hooks={}, workers=())
    native = getmodule(module.load('native.py:CurrentProviders'))
    invoke = module.load('native_routes.py:invoke')
    authorize = module.load('native_routes.py:authorize')
    original = module.load('native_routes.py:original')
    order_id, actor_id, organization_id, operator = (uuid4() for _ in range(4))
    repair = scenario.startswith('repair_')
    policy_mismatch = scenario.endswith('policy_mismatch')
    grant_failure = scenario.startswith('grant_')
    timed_out = 'timeout' in scenario and not grant_failure
    acceptance = uuid4() if repair else None
    execution_grant = str(uuid4()) if not repair and scenario != 'missing_execution_grant' else None
    selected = Command('test-operation', str(uuid4()), str(uuid4()), str(actor_id), str(organization_id),
                       1, str(uuid4()), 1, 2 if policy_mismatch else 1,
                       kind='repair' if repair else 'customization',
                       service_acceptance_id=str(acceptance) if repair else None,
                       service_total_minor=1000 if repair else None, execution_grant_id=execution_grant,
                       execution_grant_revision=1 if execution_grant else None)
    kind = 'service_job' if repair else 'customization_job'
    allocation = SimpleNamespace(
        order_kind=kind, source_id=acceptance, source_revision=1, total_minor=1000,
        watch_id=selected.watch_id,
        quote_id=selected.quote_id, quote_revision=1, policy_revision=1,
        organization_id=organization_id, buyer_id=selected.subject_id,
        grant_id=execution_grant if scenario == 'allocation_grant' else uuid4(),
    )
    order = dict(id=order_id, watch_id=selected.watch_id, buyer_id=selected.subject_id, quote_id=selected.quote_id,
                 organization_id=organization_id, total_minor=1000, order_kind=kind)
    scope = Scope(
        buyer_id=selected.subject_id, watch_id=selected.watch_id, organization_id=selected.organization_id,
        revision=2 if scenario == 'stale' else 1, quote_id=selected.quote_id, quote_revision=1,
        policy_revision=selected.policy_revision,
        currency='USD', total_minor=1000, business_fee_minor=50, accepted=True, authority_current=True,
        allocation_current=True, paid_held=False, approval_current=True, grant_current=True, consent_current=True,
        assignee_id='test-assignee', assignee_qualified=True, assessor_id='test-assessor',
        approver_id='test-approver', quality_reviewer_id='test-quality',
        eligibility_reviewer_id='test-eligibility', source_revision=1, order_id=str(order_id),
        service_acceptance_id=selected.service_acceptance_id,
        execution_grant_id=str(uuid4()) if scenario == 'wrong_execution_grant' else execution_grant,
        execution_grant_revision=2 if scenario == 'wrong_execution_revision' else 1 if execution_grant else None,
    )
    reader = AsyncMock(return_value=scope, side_effect=TimeoutError if timed_out else None)
    reader.consume = AsyncMock(return_value=True)
    reader.operator_recovery_scope = AsyncMock(return_value=scope)
    reader.recovery_scope = AsyncMock(return_value=scope)
    saved = committed = None
    payment = uuid4() if grant_failure or scenario in {
        'allocation_grant', 'wrong_execution_grant', 'wrong_execution_revision',
        'assignment_changed_after_commit',
    } else None
    grant_writes = []

    @asynccontextmanager
    async def savepoint():
        before = list(grant_writes)
        try:
            yield
        except BaseException:
            grant_writes[:] = before
            raise

    async def consume(*args):
        grant_writes.append('consumed')
        if reader.consume.await_count == 1:
            if scenario == 'grant_timeout':
                raise TimeoutError
            if scenario == 'grant_connection_error':
                raise ConnectionError
            return False
        return True

    if grant_failure:
        reader.consume.side_effect = consume

    async def write(sql, *args):
        nonlocal saved, committed
        if 'INSERT INTO l21_brand_job_operations' in sql:
            committed = dict(command=args[1], order_id=order_id, receipt=args[3], assignee_id=scope.assignee_id)
        if 'INSERT INTO l21_brand_job_recovery' in sql and saved is None:
            now = datetime.now(timezone.utc)
            saved = dict(command=args[1], order_id=args[2], operator_id=args[3], opened_at=now,
                         next_review_at=now, escalate_at=now, next_action='reconcile_original_job',
                         pending_reason=args[4])
        if 'INSERT INTO l21_brand_job_stale_receipts' in sql:
            assert saved is not None and 'stale_receipt' not in saved
            saved['stale_receipt'] = args[1]

    async def fetchval(sql, *args):
        if 'FROM l08_watches w JOIN l08_orders' in sql:
            return order_id
        if 'l13_job_bindings' in sql:
            return {}
        if 'l13_payment_recovery_assignments' in sql:
            return operator
        assert 'l13_journal_groups' in sql
        return payment

    async def fetchrow(sql, *args):
        if 'FROM l21_brand_job_operations' in sql:
            return committed
        if 'FROM l21_brand_job_recovery' in sql:
            return saved
        if 'FROM l13_order_quotes' in sql:
            return {'quote_revision': 1, 'snapshot': {'seller_commission_minor': 50}}

    tx = SimpleNamespace(transaction=savepoint, execute=write, fetchval=fetchval, fetchrow=fetchrow)

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'lock_watch', AsyncMock(return_value={'source_id': order_id}))
    monkeypatch.setattr(native, 'lock_order', AsyncMock(return_value=order))
    monkeypatch.setattr(native, 'JobBinding', SimpleNamespace(model_validate=lambda value: allocation))
    readiness = AsyncMock(return_value={'state': 'paid_held' if payment else 'unpaid', 'revision': 1})
    monkeypatch.setattr(native, 'financial_readiness', readiness)
    monkeypatch.setattr(native, 'enqueue', AsyncMock())
    boundary = AsyncMock(wraps=native.authorize_once)
    monkeypatch.setattr(native, 'authorize_once', boundary)
    path = '/internal/v1/service-jobs/paid-scope' if repair else '/internal/v1/brand-jobs'
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None, brand_job_current_reader=reader)),
                              state=SimpleNamespace(request_id='test-request'), url=SimpleNamespace(path=path))
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=actor_id, organization_id=organization_id))
    if policy_mismatch:
        with pytest.raises(HTTPException) as denied:
            await invoke(request, actor, selected, create=True)
        assert denied.value.status_code == 404
        reader.assert_not_awaited()
        reader.consume.assert_not_awaited()
        assert saved is None and committed is None
        return

    if scenario.endswith('_denied'):
        reader.recovery_scope.side_effect = PermissionError
        with pytest.raises(HTTPException) as denied:
            await invoke(request, actor, selected, create=True)
        assert denied.value.status_code == 404
        reader.recovery_scope.assert_awaited_once_with(tx, selected, order, allocation)
        assert saved is None and committed is None
        return

    import json

    if scenario in {'missing_execution_grant', 'allocation_grant'}:
        with pytest.raises(HTTPException) as denied:
            await invoke(request, actor, selected, create=True)
        assert denied.value.status_code == 403
        reader.consume.assert_not_awaited()
        assert saved is None and committed is None
        return

    response = await authorize(request, selected, actor)
    body = json.loads(response.body)
    if scenario == 'stale':
        assert (response.status_code, body['state'], body['code']) == (409, 'stale', 'stale_revision')
        schema_path = Path(__file__).resolve().parents[4] / 'packages/contracts-orders/brand-jobs/receipt.schema.json'
        schema = json.loads(schema_path.read_text())
        assert set(schema['required']) <= body.keys()
        recovery = body['recovery']
        assert set(schema['properties']['recovery']['required']) == recovery.keys()
        assert recovery['operator_id'] == recovery['escalation_actor_id'] == body['next_actor'] == str(operator)
        assert recovery['next_action'] == 'refresh_current_job_scope'
        assert recovery['next_review_at'] == body['next_review_at']
        assert (datetime.fromisoformat(recovery['opened_at']) < datetime.fromisoformat(recovery['next_review_at'])
                < datetime.fromisoformat(recovery['escalate_at']))
        reader.consume.assert_not_awaited()
        assert json.loads(saved['stale_receipt']) == body
        assert committed is None

        async def stored_command(sql, operation_id, subject_id, organization_id):
            assert 'FROM l21_brand_job_recovery' in sql
            assert (operation_id, subject_id, organization_id) == (
                selected.operation_id, actor_id, selected.organization_id,
            )
            return saved['command']

        request.app.state.pool = SimpleNamespace(fetchval=stored_command)
        replay = await original(selected.operation_id, request, actor)
        assert replay.status_code == 409
        assert json.loads(replay.body) == body
        replay = await authorize(request, selected, actor)
        assert replay.status_code == 409
        assert json.loads(replay.body) == body
        with pytest.raises(HTTPException) as conflict:
            await authorize(request, replace(selected, expected_revision=2), actor)
        assert (conflict.value.status_code, conflict.value.detail) == (409, 'operation_conflict')
        reader.recovery_scope.return_value = replace(scope, authority_current=False)
        with pytest.raises(HTTPException) as denied:
            await original(selected.operation_id, request, actor)
        assert denied.value.status_code == 404
        reader.assert_awaited_once()
        reader.consume.assert_not_awaited()
        assert committed is None
        return

    if scenario == 'assignment_changed_after_commit':

        assert response.status_code == 200 and saved is None
        reader.recovery_scope.return_value = replace(scope, assignee_id='test-replacement', authority_current=False)
        with pytest.raises(HTTPException) as revoked:
            await invoke(request, actor, selected, create=False)
        assert revoked.value.status_code == 404
        assert saved is None
        operator_actor = SimpleNamespace(actor=SimpleNamespace(subject_id=operator, organization_id=organization_id))
        for current in (replace(scope, assignee_id='test-replacement'), replace(scope, assignee_qualified=False)):
            reader.recovery_scope.return_value = current
            reader.operator_recovery_scope.return_value = current
            for caller in (actor, operator_actor):
                for create in (False, True):
                    replay = await invoke(request, caller, selected, create=create,
                                          recover=create and caller is operator_actor)
                    pending = json.loads(replay.body)
                    assert (replay.status_code, pending['state']) == (202, 'pending')
                    assert pending['operation_id'] == selected.operation_id
                    assert pending['pending_reason'] == 'assignment_changed'
                    assert pending['next_actor'] == str(operator)
        other_actor = SimpleNamespace(actor=SimpleNamespace(subject_id=uuid4(), organization_id=organization_id))
        with pytest.raises(HTTPException) as denied:
            await invoke(request, other_actor, selected, create=False)
        assert denied.value.status_code == 404
        reader.recovery_scope.return_value = scope
        restored = await invoke(request, actor, selected, create=False)
        assert restored.status_code == 200 and json.loads(restored.body) == body
        assert json.loads(committed['receipt']) == body
        assert boundary.await_count == 1
        return

    assert (response.status_code, body['state'], body['operation_id']) == (202, 'pending', selected.operation_id)
    assert body['next_actor'] == str(operator)
    assert body['next_action'] == 'reconcile_original_job'
    assert body['pending_reason'] and body['next_review_at']
    if timed_out:
        assert body['pending_reason'] == 'reconcile'
        reader.recovery_scope.assert_awaited_once_with(tx, selected, order, allocation)
        assert committed is None
    if scenario == 'assigned_operator':
        assert body['pending_reason'] == 'payment_reconciliation'
    assert json.loads((await invoke(request, actor, selected, create=False)).body) == body
    if scenario.startswith('wrong_execution_'):
        assert body['pending_reason'] == 'execution_grant'
        reader.consume.assert_not_awaited()
        assert committed is None
        return
    if grant_failure:
        assert body['pending_reason'] == (
            'grant_consumption_timeout' if scenario == 'grant_timeout' else 'grant_consumption_unavailable'
        )
        assert not grant_writes and committed is None

    reader.side_effect = None
    payment = uuid4()
    readiness.return_value = {'state': 'paid_held', 'revision': 2}
    if timed_out or grant_failure or scenario == 'assigned_operator':
        from dataclasses import replace

        operator_actor = SimpleNamespace(actor=SimpleNamespace(subject_id=operator, organization_id=organization_id))
        unrelated = SimpleNamespace(actor=SimpleNamespace(subject_id=uuid4(), organization_id=organization_id))
        lookup = module.load('native_routes.py:lookup')
        for binding in (selected, replace(selected, operation_id='test-absent-operation')):
            with pytest.raises(HTTPException) as hidden:
                await lookup(request, binding, unrelated)
            assert (hidden.value.status_code, hidden.value.detail) == (404, 'job_operation_unknown')
        with pytest.raises(HTTPException) as denied:
            await invoke(request, unrelated, selected, create=True, recover=True)
        assert denied.value.status_code == 403
        reader.operator_recovery_scope.return_value = replace(scope, authority_current=False)
        with pytest.raises(HTTPException) as revoked:
            await invoke(request, operator_actor, selected, create=True, recover=True)
        assert revoked.value.status_code == 403
        reader.operator_recovery_scope.return_value = scope
        request.app.state.pool = SimpleNamespace(fetchval=AsyncMock(return_value=asdict(selected)))
        read_original = module.load('native_routes.py:original')
        recover_original = module.load('native_routes.py:recover')
        native.lock_watch.return_value = {'source_id': uuid4()}
        pending = await read_original(selected.operation_id, request, operator_actor)
        assert pending.status_code == 202
        grant_calls = reader.consume.await_count
        for resume in (
            lambda: invoke(request, actor, selected, create=True),
            lambda: recover_original(selected.operation_id, request, operator_actor),
        ):
            with pytest.raises(HTTPException) as moved:
                await resume()
            assert (moved.value.status_code, moved.value.detail) == (404, 'job_operation_unknown')
        assert reader.consume.await_count == grant_calls
        assert committed is None
        native.lock_watch.return_value = {'source_id': order_id}
        retry = await recover_original(selected.operation_id, request, operator_actor)
        reader.operator_recovery_scope.assert_awaited_with(tx, selected, order, allocation, operator)
        actor = operator_actor
    else:
        retry = await authorize(request, selected, actor)
    authorized = json.loads(retry.body)
    assert (retry.status_code, authorized['state'], authorized['operation_id']) == (
        200, 'authorized', selected.operation_id,
    )
    authorization_calls = 2 if grant_failure else 1
    assert boundary.await_count == authorization_calls
    _, bound_command, bound_scope = boundary.await_args.args
    assert bound_command == selected
    assert bound_scope.paid_held is True
    assert authorized['order_id'] == str(order_id)
    assert authorized['payment_operation_id'] == str(payment)
    assert authorized['payment_revision'] == 2
    assert authorized['binding'] == json.loads(committed['command']) == asdict(selected)
    assert authorized == json.loads(committed['receipt'])
    readiness.return_value = {'state': 'paid_held', 'revision': 3}
    assert json.loads((await invoke(request, actor, selected, create=False)).body) == authorized
    assert boundary.await_count == authorization_calls
    if grant_failure:
        assert reader.consume.await_count == 2
        assert grant_writes == ['consumed']
    elif repair:
        reader.consume.assert_not_awaited()
    else:
        reader.consume.assert_awaited_once()
    if not repair:
        consumed = reader.consume.await_args.args
        assert consumed[1] == selected and consumed[3] is allocation
        assert consumed[2].execution_grant_id == execution_grant
        assert consumed[2].execution_grant_revision == selected.execution_grant_revision
        assert authorized['binding']['execution_grant_id'] == execution_grant
        assert authorized['binding']['execution_grant_revision'] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('path', [
    '/internal/v1/brand-jobs',
    '/internal/v1/service-jobs/paid-scope',
    '/internal/v1/brand-jobs/operations/lookup',
])
@pytest.mark.parametrize(('field', 'value'), [
    ('expected_revision', True),
    ('quote_revision', '1'),
    ('policy_revision', 1.0),
    ('service_payment_revision', '1'),
    ('service_total_minor', '1000'),
])
async def test_command_routes_reject_coerced_integers_before_authorization(monkeypatch, path, field, value):
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient

    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/brand-jobs'
    module = Module(id='L21.brand-jobs', root=root, routes=(), migrations=(), authorization=None,
                    fixtures={}, hooks={}, workers=())
    routes = getmodule(module.load('native_routes.py:authorize'))
    invoke = AsyncMock(return_value={'state': 'authorized'})
    monkeypatch.setattr(routes, 'invoke', invoke)
    app = FastAPI()

    async def authenticated_actor():
        return object()

    app.dependency_overrides[routes.principal] = authenticated_actor
    app.include_router(routes.router)
    body = dict(operation_id='test-job-operation', subject_id=str(uuid4()), watch_id=str(uuid4()),
                actor_id=str(uuid4()), organization_id=str(uuid4()), expected_revision=1,
                quote_id=str(uuid4()), quote_revision=1, policy_revision=1, kind='repair',
                service_total_minor=1000, service_payment_revision=1)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
        rejected = await client.post(path, json=body | {field: value})
        assert rejected.status_code == 422
        assert rejected.json() == {'detail': 'invalid_command'}
        invoke.assert_not_awaited()

        accepted = await client.post(path, json=body)
        assert accepted.status_code == 200
        assert asdict(invoke.await_args.args[2])[field] == body[field]


@pytest.mark.asyncio
async def test_fresh_authorization_hides_absent_and_private_allocations(monkeypatch):
    from fastapi import HTTPException
    from bt_contracts.orders.brand_jobs.contract import Command

    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/brand-jobs'
    module = Module(id='L21.brand-jobs', root=root, routes=(), migrations=(), authorization=None,
                    fixtures={}, hooks={}, workers=())
    native = getmodule(module.load('native.py:CurrentProviders'))
    invoke = module.load('native_routes.py:invoke')
    order_id, actor_id, organization_id = (uuid4() for _ in range(3))
    command = Command('test-private-allocation', str(uuid4()), str(uuid4()), str(actor_id),
                      str(organization_id), 1, str(uuid4()), 1, 1)
    allocation = SimpleNamespace(watch_id=command.watch_id, quote_id=command.quote_id,
                                 organization_id=command.organization_id, buyer_id=command.subject_id,
                                 quote_revision=1, policy_revision=1)
    tx = SimpleNamespace(transaction=nullcontext, execute=AsyncMock(), fetchval=AsyncMock(),
                         fetchrow=AsyncMock(return_value=None))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'lock_order', AsyncMock(return_value={'id': order_id}))
    monkeypatch.setattr(native, 'lock_watch', AsyncMock(return_value={'source_id': order_id}))
    monkeypatch.setattr(native, 'JobBinding', SimpleNamespace(model_validate=lambda value: allocation))
    reader = AsyncMock(side_effect=PermissionError)
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=actor_id, organization_id=organization_id))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None, brand_job_current_reader=reader)),
                              state=SimpleNamespace(request_id='test-scope'))
    for values in ([None], [order_id, None], [order_id, {}]):
        tx.fetchval.reset_mock()
        tx.fetchval.side_effect = values
        with pytest.raises(HTTPException) as response:
            await invoke(request, actor, command, create=True)
        assert (response.value.status_code, response.value.detail) == (404, 'job_operation_unknown')
        query, *bindings = tx.fetchval.await_args_list[0].args
        assert 'o.buyer_id=$2 AND o.organization_id=$3' in query
        assert tuple(map(str, bindings)) == (command.watch_id, command.subject_id, command.organization_id)

    reader.assert_awaited_once_with(tx, command, {'id': order_id})
    assert all('INSERT' not in call.args[0] for call in tx.execute.await_args_list)


@pytest.mark.asyncio
@pytest.mark.parametrize('create', [False, True])
@pytest.mark.parametrize('completed', [False, True])
async def test_changed_job_command_requires_current_access_to_original(
    monkeypatch, create, completed,
):
    from dataclasses import replace

    from fastapi import HTTPException
    from bt_contracts.orders.brand_jobs.contract import Command

    root = Path(__file__).resolve().parents[4] / 'services/orders/modules/brand-jobs'
    module = Module(id='L21.brand-jobs', root=root, routes=(), migrations=(), authorization=None,
                    fixtures={}, hooks={}, workers=())
    native = getmodule(module.load('native.py:CurrentProviders'))
    invoke = module.load('native_routes.py:invoke')
    order_id, actor_id, organization_id = (uuid4() for _ in range(3))
    original = Command('test-private-replay', str(uuid4()), str(uuid4()), str(actor_id),
                       str(organization_id), 1, str(uuid4()), 1, 1)
    submitted = replace(original, watch_id=str(uuid4()), quote_id=str(uuid4()))
    order = {'id': order_id}
    allocation = SimpleNamespace(watch_id=original.watch_id, quote_id=original.quote_id,
                                 organization_id=original.organization_id, buyer_id=original.subject_id,
                                 quote_revision=1, policy_revision=1)
    saved = {'order_id': order_id, 'command': asdict(original)}
    tx = SimpleNamespace(transaction=nullcontext, execute=AsyncMock(), fetchval=AsyncMock(return_value={}),
                         fetchrow=AsyncMock())
    scope = SimpleNamespace(order_id=str(order_id), buyer_id=original.subject_id, watch_id=original.watch_id,
                            organization_id=original.organization_id, authority_current=False)

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', transaction)
    monkeypatch.setattr(native, 'lock_order', AsyncMock(return_value=order))
    watch = AsyncMock()
    monkeypatch.setattr(native, 'lock_watch', watch)
    monkeypatch.setattr(native, 'JobBinding', SimpleNamespace(model_validate=lambda value: allocation))
    reader = AsyncMock(return_value=scope)
    reader.recovery_scope = AsyncMock(return_value=scope)
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=actor_id, organization_id=organization_id))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None, brand_job_current_reader=reader)),
                              state=SimpleNamespace(request_id='test-scope'))

    for allowed, expected in ((False, (404, 'job_operation_unknown')), (True, (409, 'operation_conflict'))):
        tx.fetchrow.side_effect = [saved, None] if completed else [None, saved]
        scope.authority_current = allowed
        with pytest.raises(HTTPException) as response:
            await invoke(request, actor, submitted, create=create)
        assert (response.value.status_code, response.value.detail) == expected
        watch.assert_awaited_with(tx, UUID(original.watch_id))
        reader.recovery_scope.assert_awaited_with(tx, original, order, allocation)
        reader.assert_not_awaited()
    assert all('INSERT' not in call.args[0] for call in tx.execute.await_args_list)
