import json
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from services.orders.modules.custody import postgres
from services.orders.modules.custody.domain import Context, CustodyError, Facts, proof_digest, transition


@pytest.mark.asyncio
@pytest.mark.parametrize('confirmed', [False, True])
async def test_failed_return_uses_the_journal_result(monkeypatch, confirmed):
    from .test_custody import CONTEXT, NOW, command, proof

    order_id, collection_id = str(uuid4()), str(uuid4())
    expert_proof = proof() | {'recipient': 'expert', 'source': 'approved_proof'}
    facts = Facts(order_id, 'watch', 1, 1, 'quote', 1, 1, 'private',
                  'buyer', 'seller', 'seller', ('buyer',), ('box', 'papers'),
                  'agreed', 'agreed-address', 'operator', permitted_actions=('return_receipt',),
                  paid_held=True, paid_held_at=NOW.isoformat(), expert_id='expert', expert_independent=True,
                  assignment_revision=1, approved_proof_operation='expert-receipt',
                  approved_proof_digest=proof_digest(expert_proof))
    previous = transition(command('expert_receipt', operation='expert-receipt', proof=expert_proof) |
                          {'actor_id': 'expert', 'subject_id': order_id}, facts, None, NOW)
    previous.update(watch_id=facts.watch_id, quote_id=facts.quote_id,
                    quote_revision=facts.quote_revision, policy_revision=facts.policy_revision)
    returned_proof = proof() | {'recipient': 'seller', 'source': 'approved_proof'}
    body = command('return_receipt', 1, 'test-return', proof=returned_proof) | {'subject_id': order_id}
    facts = replace(facts, custodian='expert', expert_receipt_id='expert-receipt', inspection='failed',
                    inspection_current=True, collection_confirmed=True, collection_operation_id=collection_id,
                    collection_revision=2, return_instruction=True, approved_proof_operation='test-return',
                    approved_proof_digest=proof_digest(returned_proof))
    retained = {'policy_revision': 1, 'seller_commission_minor': 130, 'return_fee_minor': 20}
    tx = SimpleNamespace(execute=AsyncMock(), fetchrow=AsyncMock(return_value=None),
                         fetchval=AsyncMock(side_effect=[None, retained, confirmed, previous, NOW]))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    custody = postgres.PostgresCustody(None, None)
    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    monkeypatch.setattr(postgres, 'enqueue', AsyncMock())
    monkeypatch.setattr(custody, 'current', AsyncMock(return_value=facts))

    result = await custody.execute(CONTEXT, body)
    lookup = tx.fetchval.await_args_list[2].args
    assert lookup[1:6] == (UUID(collection_id), UUID(order_id), 2, 130, 150)
    assert result['state'] == ('returned' if confirmed else 'return_held')
    assert result['custodian'] == ('seller' if confirmed else 'expert')
    if confirmed:
        assert result['collection_operation_id'] == collection_id
        assert result['collection_revision'] == 2
    else:
        assert result['pending_reason'] == 'collection_pending'


@pytest.mark.asyncio
@pytest.mark.parametrize(('kind', 'state', 'review', 'ready', 'return_allowed'), [
    (None, None, False, True, False),
    ('refund', 'confirmed', False, False, True),
    ('release', 'confirmed', False, False, False),
    ('release', 'pending', False, False, False),
    ('refund', 'pending', False, False, True),
    (None, None, True, False, False),
])
async def test_current_payment_after_original_posting(monkeypatch, kind, state, review, ready, return_allowed):
    order_id, watch, quote = [uuid4() for _ in range(3)]
    order = dict(watch_id=watch, quote_id=quote, state='paid_held', total_minor=1000,
                 currency='USD', revision=1, order_kind='sale')
    facts = Facts(str(order_id), str(watch), 1, 1, str(quote), 1, 1, 'private',
                  'buyer', 'seller', 'seller', ('buyer',), (), 'accepted', 'delivery', 'operator',
                  inspection='failed', inspection_current=True)
    now = datetime.now(timezone.utc)
    tx = SimpleNamespace(fetchrow=AsyncMock(side_effect=[
        {'quote_revision': 1, 'seller_type': 'private', 'snapshot': {'price_minor': 1000, 'seller_commission_minor': 0}},
        {'posted_at': now}]),
        fetch=AsyncMock(return_value=[{'kind': kind, 'state': state, 'amount_minor': 1000}] if kind else []),
        fetchval=AsyncMock(return_value=review))
    monkeypatch.setattr(postgres, 'lock_order', AsyncMock(return_value=order))
    monkeypatch.setitem(postgres.financial_readiness.__globals__, 'lock_order', AsyncMock(return_value=order))
    custody = postgres.PostgresCustody(None, AsyncMock(return_value=replace(facts, paid_held=True)))
    current = await custody.current(tx, Context('buyer', None), str(order_id))
    assert current.paid_held is ready
    assert current.refunded_return_allowed is return_allowed
    assert current.incident_allowed_during_money_hold is (review or (kind == 'release' and state == 'pending'))

@pytest.mark.asyncio
async def test_operation_lookup_checks_the_exact_private_scope_before_reporting_absence(monkeypatch):
    order_id, operation_id = str(uuid4()), str(uuid4())
    context = Context('test-buyer', None)
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=None))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    custody = postgres.PostgresCustody(None, None)
    current = AsyncMock(side_effect=CustodyError('denied'))
    monkeypatch.setattr(custody, 'current', current)
    with pytest.raises(CustodyError, match='^not_found$'):
        await custody.lookup(context, order_id, operation_id)
    sql, *scope = tx.fetchrow.await_args.args
    assert "request::jsonb->>'actor_id'=$3" in sql
    assert "request::jsonb->>'organization_id') IS NOT DISTINCT FROM $4" in sql
    assert scope == [operation_id, order_id, context.actor_id, None]
    current.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('operation_id', ['buyer-receipt', str(uuid4())])
async def test_journal_source_resolves_the_original_receipt_revision(operation_id):
    from service_app.custody_receipts import journal_source, journal_source_id

    order_id = uuid4()
    record = {'receipt_id': operation_id, 'operation_id': operation_id, 'revision': 4}
    source_id = str(journal_source_id(order_id, operation_id))
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=record))
    assert postgres.with_source(record, str(order_id))['receipt_source_id'] == source_id
    assert await journal_source(tx, order_id, source_id, 4) == record
    assert tx.fetchval.await_args.args[1:] == (str(order_id), 4)
    assert await journal_source(tx, order_id, str(uuid4()), 4) is None
    tx.fetchval.return_value = dict(record, revision=5, operation_id='resolve-incident')
    assert await journal_source(tx, order_id, source_id, 5) is None


@pytest.mark.asyncio
@pytest.mark.parametrize('producer_origin', [False, True])
async def test_job_buyer_handover_requires_producer_intake(monkeypatch, producer_origin):
    from .test_custody import CONTEXT, NOW, command, proof

    order_id = str(uuid4())
    intake_id = 'test-job-intake'
    body = command('buyer_receipt', 1, 'test-job-handback', proof=proof()) | {'subject_id': order_id}
    facts = Facts(order_id, 'watch', 1, 1, 'quote', 1, 1, 'job',
                  'buyer', 'seller', 'staff', ('buyer',), ('box', 'papers'),
                  'agreed', 'agreed-address', 'operator', permitted_actions=('buyer_receipt',),
                  paid_held=True, paid_held_at=NOW.isoformat(), accepted_window_hours=168,
                  job_intake_receipt_id=intake_id, quality_current_pass=True, quality_revision=1,
                  quality_reviewer_id='quality', assessor_id='assessor', approver_id='approver')
    intake = dict(state='job_received', revision=1, custodian='staff', route='job',
                  job_intake_receipt_id=intake_id, receipt_id=intake_id, watch_id='watch',
                  watch_revision=1, quote_id='quote', quote_revision=1, policy_revision=1, held=False,
                  buyer_received_at=None)

    async def fetchval(sql, *args):
        if sql.startswith('SELECT 1 FROM l24_custody_operations'):
            return None
        if 'l24_custody_operations' in sql:
            assert args == (order_id, intake_id)
            return intake if producer_origin or 'JOIN l24_custody_origins' not in sql else None
        if 'l13_order_quotes' in sql:
            return {'policy_revision': 1}
        if 'l24_custody_records' in sql:
            return intake
        assert sql == 'SELECT clock_timestamp()'
        return NOW

    tx = SimpleNamespace(execute=AsyncMock(), fetchrow=AsyncMock(return_value=None), fetchval=fetchval)

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    custody = postgres.PostgresCustody(None, None)
    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    monkeypatch.setattr(custody, 'current', AsyncMock(return_value=facts))
    enqueue = AsyncMock()
    monkeypatch.setattr(postgres, 'enqueue', enqueue)

    if producer_origin:
        result = await custody.execute(CONTEXT, body)
        assert result['state'] == 'received'
        assert result['job_intake_receipt_id'] == intake_id
        enqueue.assert_awaited_once()
    else:
        with pytest.raises(CustodyError, match='^denied$'):
            await custody.execute(CONTEXT, body)
        tx.execute.assert_awaited_once()  # Only the operation lock was taken.
        enqueue.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('key_length,policy', [(64, {'policy': {'revision': 1}}),
                                               (65, {'policy_revision': 1}), (100, {'policy_revision': 1})])
async def test_handoff_persists_full_operation_key_and_valid_outbox_envelope(monkeypatch, key_length, policy):
    from .test_custody import CONTEXT, NOW, command, proof

    operation_id = 'test-' + 'a' * (key_length - 5)
    order_id = str(uuid4())
    body = command('buyer_receipt', operation=operation_id, proof=proof()) | {'subject_id': order_id}
    facts = Facts(order_id, 'watch', 1, 1, 'quote', 1, 1, 'dealer',
                  'buyer', 'seller', 'seller', ('buyer',), ('box', 'papers'),
                  'agreed', 'agreed-address', 'operator', permitted_actions=('buyer_receipt',),
                  paid_held=True, paid_held_at=NOW.isoformat(), business_assurance_current=True,
                  accepted_window_hours=192)
    tx = SimpleNamespace(execute=AsyncMock(), fetchrow=AsyncMock(return_value=None),
                         fetchval=AsyncMock(side_effect=[None, policy, None, NOW]))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    custody = postgres.PostgresCustody(None, None)
    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    monkeypatch.setattr(custody, 'current', AsyncMock(return_value=facts))
    event = AsyncMock()
    monkeypatch.setattr(postgres, 'enqueue', event)

    receipt = await custody.execute(CONTEXT, body)
    assert receipt['receipt_id'] == operation_id
    assert receipt['window_hours'] == receipt['accepted_window_hours'] == 192
    assert receipt['dispute_deadline'] == (NOW + timedelta(hours=192)).isoformat()
    writes = tx.execute.await_args_list
    assert 'INSERT INTO l24_custody_records' in writes[1].args[0]
    assert writes[2].args[1] == writes[3].args[1] == writes[4].args[1] == operation_id
    stored_receipt = json.loads(writes[2].args[-1])
    assert stored_receipt['accepted_window_hours'] == 192
    assert stored_receipt['dispute_deadline'] == receipt['dispute_deadline']
    assert 'INSERT INTO l24_custody_origins' in writes[3].args[0]
    assert event.await_args.args[0] is tx
    envelope = event.await_args.args[1]
    assert len(envelope.request_id) <= 64
    assert envelope.data['operation_id'] == operation_id


@pytest.mark.asyncio
async def test_handoff_rejects_policy_shared_by_command_and_provider_if_not_retained(monkeypatch):
    from .test_custody import CONTEXT, NOW, command, proof

    order_id = str(uuid4())
    body = command('buyer_receipt', operation='test-wrong-policy', proof=proof()) | {
        'subject_id': order_id, 'policy_revision': 2,
    }
    facts = Facts(order_id, 'watch', 1, 1, 'quote', 1, 2, 'dealer',
                  'buyer', 'seller', 'seller', ('buyer',), ('box', 'papers'),
                  'agreed', 'agreed-address', 'operator', permitted_actions=('buyer_receipt',),
                  paid_held=True, paid_held_at=NOW.isoformat(), business_assurance_current=True,
                  accepted_window_hours=216)
    tx = SimpleNamespace(execute=AsyncMock(), fetchrow=AsyncMock(return_value=None),
                         fetchval=AsyncMock(side_effect=[None, {'policy_revision': 1}]))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    custody = postgres.PostgresCustody(None, None)
    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    monkeypatch.setattr(custody, 'current', AsyncMock(return_value=facts))
    with pytest.raises(CustodyError, match='^stale$'):
        await custody.execute(CONTEXT, body)
    assert tx.execute.await_count == 1
    assert 'pg_advisory_xact_lock' in tx.execute.await_args.args[0]


@pytest.mark.asyncio
@pytest.mark.parametrize('method', ['execute', 'read', 'history', 'lookup'])
@pytest.mark.parametrize('order_id', [
    'ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF',
    'abcdefabcdef4abc8defabcdefabcdef',
])
async def test_custody_rejects_alternate_order_id_spellings_before_locking(monkeypatch, method, order_id):
    from .test_custody import CONTEXT, command

    @asynccontextmanager
    async def transaction(pool):
        yield None

    lock = AsyncMock()
    provider = AsyncMock()
    monkeypatch.setattr(postgres, 'lock_order', lock)
    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    custody = postgres.PostgresCustody(None, provider)
    parameters = {'order_id': order_id}
    if method == 'execute':
        parameters = {'command': command() | {'subject_id': order_id}}
    elif method == 'lookup':
        parameters['operation_id'] = 'test-prepare'

    with pytest.raises(CustodyError, match='^invalid$'):
        await getattr(custody, method)(CONTEXT, **parameters)

    lock.assert_not_awaited()
    provider.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('method', ['read', 'history', 'execute', 'lookup'])
async def test_private_order_absence_and_scope_denial_have_identical_responses(monkeypatch, method):
    from services.orders.modules.custody.native_routes import invoke
    from .test_custody import command

    order_id, stranger = str(uuid4()), uuid4()
    operation_id = 'test-private-operation'
    stored = {'operation_id': operation_id, 'subject_id': order_id, 'actor_id': str(stranger),
              'organization_id': None, 'action': 'buyer_receipt'}
    absent, denied = None, {'id': order_id, 'order_kind': 'sale'}
    rows = [absent, denied]
    if method == 'execute':
        rows = [None, absent, None, denied]
    elif method == 'lookup':
        rows = [None, {'request': stored, 'result': {}}, denied]
    tx = SimpleNamespace(fetchrow=AsyncMock(side_effect=rows), execute=AsyncMock(), fetchval=AsyncMock(return_value=None))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    provider = AsyncMock(side_effect=PermissionError)
    provider.for_command = AsyncMock(side_effect=PermissionError)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        pool=None, custody_current_reader=provider,
    )))
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=stranger, organization_id=None))
    parameters = {'order_id': order_id}
    if method == 'execute':
        parameters = {'command': command() | {'subject_id': order_id, 'actor_id': str(stranger)}}
    elif method == 'lookup':
        parameters['operation_id'] = operation_id
    absent = await invoke(request, actor, method, **parameters)
    denied = await invoke(request, actor, method, **parameters)
    assert absent.status_code == denied.status_code == 404
    assert absent.body == denied.body
    assert absent.headers['cache-control'] == denied.headers['cache-control'] == 'no-store'
    if method == 'execute':
        provider.assert_not_awaited()
        provider.for_command.assert_awaited_once()
        scope = provider.for_command.await_args.args
        assert scope[:3] == (tx, Context(str(stranger), None), order_id)
        assert scope[3]['action'] == parameters['command']['action']
    else:
        provider.assert_awaited_once_with(tx, Context(str(stranger), None), order_id)
        provider.for_command.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('changed', ['custodian', 'watch_id', 'watch_revision',
                                     'quote_id', 'quote_revision', 'policy_revision'])
async def test_changed_binding_blocks_current_read_but_preserves_original_receipt(monkeypatch, changed):
    context = Context('test-buyer', None)
    order_id = str(uuid4())
    original = dict(receipt_id='test-receipt', custodian='test-buyer', watch_id='test-watch',
                    watch_revision=1, source_revision=1, quote_id='test-quote', quote_revision=1, policy_revision=1)
    row = {'result': original, 'request': {'actor_id': context.actor_id, 'organization_id': None,
                                          'action': 'buyer_receipt', 'subject_id': order_id, 'operation_id': 'test-receipt'}}
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=original), fetchrow=AsyncMock(return_value=row))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    custody = postgres.PostgresCustody(None, None)
    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    monkeypatch.setattr(custody, 'current', AsyncMock(return_value=SimpleNamespace(
        **(original | {changed: 2 if changed.endswith('_revision') else 'test-other'}),
        permitted_actions=('buyer_receipt',),
    )))
    with pytest.raises(CustodyError, match='^stale$'):
        await custody.read(context, order_id)
    assert (await custody.lookup(context, order_id, 'test-receipt'))['receipt_id'] == 'test-receipt'


@pytest.mark.asyncio
async def test_current_read_refreshes_source_binding_and_preserves_receipt(monkeypatch):
    from .test_custody import NOW

    context = Context('test-buyer', None)
    order_id = str(uuid4())
    binding = dict(watch_id='test-watch', watch_revision=1, source_revision=1,
                   quote_id='test-quote', quote_revision=1, policy_revision=1)
    original = binding | dict(schema_version='custody.v1', subject_id=order_id, receipt_id='test-receipt', operation_id='test-receipt',
                              revision=3, custodian=context.actor_id, state='buyer_received',
                              held=False, buyer_received_at=NOW.isoformat())
    row = {'result': json.dumps(original), 'request': {
        'actor_id': context.actor_id, 'organization_id': None, 'action': 'buyer_receipt',
        'subject_id': order_id, 'operation_id': 'test-receipt',
    }}
    tx = SimpleNamespace(fetchval=AsyncMock(side_effect=[row['result'], NOW]), fetchrow=AsyncMock(return_value=row))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    custody = postgres.PostgresCustody(None, None)
    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    monkeypatch.setattr(custody, 'current', AsyncMock(return_value=SimpleNamespace(
        **(binding | {'source_revision': 2}), custodian=context.actor_id, permitted_actions=('buyer_receipt',),
    )))
    result = await custody.read(context, order_id)
    assert result['schema_version'] == 'custody.v1'
    assert result['due_actions'] == []
    assert result['current'] == binding | dict(source_revision=2, actor_id=context.actor_id, organization_id=None)
    receipt = await custody.lookup(context, order_id, 'test-receipt')
    assert {key: result[key] for key in receipt} == receipt
    assert {key: receipt[key] for key in original} == original


@pytest.mark.asyncio
@pytest.mark.parametrize('method', ['read', 'history'])
@pytest.mark.parametrize(('source_error', 'status', 'state'), [
    (ConnectionError, 503, 'unavailable'),
    (PermissionError, 404, 'not_found'),
])
async def test_custody_reads_require_current_authority(monkeypatch, method, source_error, status, state):
    from services.orders.modules.custody.native_routes import invoke

    order_id, actor_id = uuid4(), uuid4()
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value={'id': order_id}), fetchval=AsyncMock(), fetch=AsyncMock())

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    provider = AsyncMock(side_effect=source_error)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        pool=None, custody_current_reader=provider,
        custody_record_reader=AsyncMock(return_value=SimpleNamespace(matches=lambda record: True)),
    )))
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=actor_id, organization_id=None))
    response = await invoke(request, actor, method, order_id=str(order_id))
    assert response.status_code == status
    expected = {'schema_version': 'custody.v1', 'state': state}
    if state == 'unavailable':
        expected['retry_same_operation'] = True
    assert json.loads(response.body) == expected
    assert response.headers['cache-control'] == 'no-store'
    provider.assert_awaited_once_with(tx, Context(str(actor_id), None), str(order_id))
    tx.fetchval.assert_not_awaited()
    tx.fetch.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('route', ['dealer', 'brand', 'job'])
@pytest.mark.parametrize(('refunded_minor', 'approved', 'allowed'), [
    (400, True, True),
    (400, False, False),
    (1000, True, False),
])
async def test_approved_return_after_partial_refund(monkeypatch, route, refunded_minor, approved, allowed):
    from services.orders.modules.custody.domain import ApprovedReturn, check_facts, proof_digest, transition
    from .test_custody import command, proof

    order_id, watch, quote = [uuid4() for _ in range(3)]
    order = dict(watch_id=watch, quote_id=quote, state='paid_held', total_minor=1150,
                 currency='USD', revision=1, order_kind='service_job' if route == 'job' else 'sale')
    facts = Facts(str(order_id), str(watch), 1, 1, str(quote), 1, 1, route,
                  'buyer', 'seller', 'buyer', ('buyer',), (), 'accepted', 'delivery', 'operator',
                  permitted_actions=('return_receipt', 'buyer_receipt', 'resolve_incident'),
                  approved_return=ApprovedReturn('test-return', 1, 'seller') if approved else None)
    tx = SimpleNamespace(
        fetchrow=AsyncMock(side_effect=[
            {'quote_revision': 1, 'seller_type': 'brand' if route == 'job' else route, 'snapshot': {'price_minor': 1000, 'seller_commission_minor': 0}},
            {'posted_at': datetime.now(timezone.utc)},
        ]),
        fetch=AsyncMock(return_value=[{'kind': 'refund', 'state': 'confirmed', 'amount_minor': refunded_minor}]),
        fetchval=AsyncMock(side_effect=[None, refunded_minor]),
    )
    monkeypatch.setattr(postgres, 'lock_order', AsyncMock(return_value=order))
    monkeypatch.setitem(postgres.financial_readiness.__globals__, 'lock_order', AsyncMock(return_value=order))
    current = await postgres.PostgresCustody(None, AsyncMock(return_value=facts)).current(
        tx, Context('buyer', None), str(order_id),
    )
    assert current.refunded_return_allowed is allowed
    binding = dict(subject_id=str(order_id), watch_id=str(watch), quote_id=str(quote))
    resolution = command('resolve_incident', 4, 'test-resolution') | binding
    if allowed:
        now = datetime.now(timezone.utc)
        handoff = proof() | dict(watch_id=str(watch), recipient='seller', condition='damaged', accessories=[],
                                 source='approved_proof', received_at=now.isoformat())
        returned = command('return_receipt', 3, 'test-return-receipt', proof=handoff) | binding
        current = replace(current, approved_proof_operation=returned['operation_id'],
                          approved_proof_digest=proof_digest(handoff))
        previous = dict(state='received', revision=3, held=False, route=route, watch_id=str(watch),
                        quote_id=str(quote), quote_revision=1, policy_revision=1, custodian='buyer',
                        buyer_received_at=now.isoformat(), incident_revision=0, receipt_id='test-buyer-receipt',
                        job_intake_receipt_id=None)
        check_facts(returned, current)
        held = transition(returned, current, previous, now)
        assert held['held'] is True and held['pending_reason'] == 'condition'
        check_facts(resolution, current)
        with pytest.raises(CustodyError, match='^denied$'):
            transition(resolution, current, held, now)
        authorized = replace(current, incident_resolved_revision=held['incident_revision'])
        resolved = transition(resolution, authorized, held, now)
        assert resolved['held'] is False and resolved['state'] == 'received'
        assert resolved['receipt_id'] == previous['receipt_id']
        assert resolved['custodian'] == previous['custodian']
    else:
        with pytest.raises(CustodyError, match='^pending$'):
            check_facts(command('return_receipt') | binding, current)
        with pytest.raises(CustodyError, match='^pending$'):
            check_facts(resolution, current)
    with pytest.raises(CustodyError, match='^pending$'):
        check_facts(command('buyer_receipt') | binding, current)


@pytest.mark.asyncio
async def test_private_operation_lookup_hides_actor_organization_and_action_denials(monkeypatch):
    from services.orders.modules.custody.native_routes import invoke

    order_id, actor_id, organization_id = uuid4(), uuid4(), uuid4()
    command = dict(actor_id=str(actor_id), organization_id=str(organization_id), action='buyer_receipt',
                   subject_id=str(order_id), operation_id='test-receipt')
    result = {'receipt_id': 'test-receipt'}
    tx = SimpleNamespace(fetchrow=AsyncMock(side_effect=[
        None,
        {'request': command | {'actor_id': str(uuid4())}, 'result': result},
        {'request': command | {'organization_id': str(uuid4())}, 'result': result},
        {'request': command | {'action': 'expert_receipt'}, 'result': result},
        {'request': command, 'result': result},
    ]))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    monkeypatch.setattr(postgres.PostgresCustody, 'current', AsyncMock(
        return_value=SimpleNamespace(permitted_actions=('buyer_receipt',)),
    ))
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=actor_id, organization_id=organization_id))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None)))

    async def lookup():
        return await invoke(request, actor, 'lookup', order_id=str(order_id), operation_id='test-receipt')

    missing = await lookup()
    assert missing.status_code == 404
    for _ in range(3):
        denied = await lookup()
        assert denied.status_code == missing.status_code
        assert denied.body == missing.body
        assert denied.headers['cache-control'] == missing.headers['cache-control'] == 'no-store'

    assert (await lookup()).status_code == 200


@pytest.mark.asyncio
async def test_native_custody_stale_reports_state_and_revision_code(monkeypatch):
    import json

    from services.orders.modules.custody.native_routes import invoke

    monkeypatch.setattr(postgres.PostgresCustody, 'execute', AsyncMock(side_effect=CustodyError('stale')))
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=uuid4(), organization_id=None))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None)))
    response = await invoke(request, actor, 'execute', command={})
    assert response.status_code == 409
    assert json.loads(response.body) == {
        'schema_version': 'custody.v1', 'state': 'stale', 'code': 'stale_revision',
    }


@pytest.mark.asyncio
@pytest.mark.parametrize('order_kind', ['service_job', 'customization_job'])
async def test_job_intake_rejects_organization_outside_locked_order(monkeypatch, order_kind):
    from .test_custody import command, proof

    order_id, order_organization, intake_organization = uuid4(), uuid4(), uuid4()
    order = dict(watch_id='watch', quote_id='quote', order_kind=order_kind,
                 organization_id=order_organization)
    context = Context('staff', str(intake_organization))
    handoff = proof() | {'recipient': 'business-intake', 'source': 'approved_proof'}
    body = command('job_intake', operation='intake', proof=handoff) | {
        'subject_id': str(order_id), 'actor_id': context.actor_id,
        'organization_id': context.organization_id,
    }
    facts = Facts(str(order_id), 'watch', 1, 1, 'quote', 1, 1, 'job',
                  'buyer', 'seller', 'seller', ('buyer',), ('box', 'papers'),
                  'agreed', 'agreed-address', 'operator', permitted_actions=('job_intake',),
                  job_organization_id=context.organization_id, intake_recipient='business-intake',
                  approved_proof_operation='intake', approved_proof_digest=proof_digest(handoff))
    tx = SimpleNamespace(
        fetchrow=AsyncMock(side_effect=[None, {'quote_revision': 1, 'seller_type': 'brand'}]),
        fetchval=AsyncMock(return_value=None), execute=AsyncMock(),
    )

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    monkeypatch.setattr(postgres, 'lock_order', AsyncMock(return_value=order))
    custody = postgres.PostgresCustody(None, SimpleNamespace(for_command=AsyncMock(return_value=facts)))
    with pytest.raises(CustodyError, match='^stale$'):
        await custody.execute(context, body)
    assert tx.fetchrow.await_count == 2
    assert 'l13_order_quotes' in tx.fetchrow.await_args.args[0]
    tx.execute.assert_awaited_once()
    assert 'pg_advisory_xact_lock' in tx.execute.await_args.args[0]


@pytest.mark.asyncio
@pytest.mark.parametrize('assigned', [None, 'other-staff', 'staff'])
async def test_job_intake_requires_the_exact_authorized_assignment(monkeypatch, assigned):
    from .test_custody import NOW, command, proof

    order_id, watch_id, quote_id, job_id = (uuid4() for _ in range(4))
    context = Context('staff', 'business')
    handoff = proof() | {'watch_id': str(watch_id), 'recipient': 'business-intake', 'source': 'approved_proof'}
    body = command('job_intake', operation='test-intake', proof=handoff) | {
        'subject_id': str(order_id), 'actor_id': context.actor_id, 'organization_id': context.organization_id,
        'watch_id': str(watch_id), 'quote_id': str(quote_id), 'quote_revision': 2,
    }
    facts = Facts(str(order_id), str(watch_id), 1, 1, str(quote_id), 2, 1, 'job',
                  'buyer', 'seller', 'seller', ('buyer',), ('box', 'papers'), 'agreed', 'agreed-address',
                  'operator', paid_held=True, paid_held_at=NOW.isoformat(), permitted_actions=('job_intake',),
                  job_organization_id='business', intake_recipient='business-intake',
                  approved_proof_operation='test-intake', approved_proof_digest=proof_digest(handoff))
    job = {'id': job_id, 'assignee_id': assigned, 'source_revision': 3} if assigned else None
    tx = SimpleNamespace(execute=AsyncMock(), fetchrow=AsyncMock(side_effect=[None, job]),
                         fetchval=AsyncMock(side_effect=[None, None, {'policy_revision': 1}, None, NOW]))

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    enqueue = AsyncMock()
    monkeypatch.setattr(postgres, 'enqueue', enqueue)
    custody = postgres.PostgresCustody(None, None)
    monkeypatch.setattr(custody, 'current', AsyncMock(return_value=facts))

    if assigned != context.actor_id:
        with pytest.raises(CustodyError, match='^denied$'):
            await custody.execute(context, body)
        assert tx.execute.await_count == 1
        enqueue.assert_not_awaited()
    else:
        receipt = await custody.execute(context, body)
        assert receipt['state'] == 'job_received'
        assert (receipt['job_id'], receipt['job_assignee_id'], receipt['job_source_revision']) == (
            str(job_id), assigned, 3,
        )
        writes = tx.execute.await_args_list
        assert json.loads(writes[1].args[-1]) == receipt
        assert json.loads(writes[2].args[-1]) == receipt
        enqueue.assert_awaited_once()
    query, *binding = tx.fetchrow.await_args.args
    assert 'FROM l21_brand_jobs' in query
    assert binding == [order_id, watch_id, quote_id, 2, 'business']


@pytest.mark.asyncio
@pytest.mark.parametrize(('order_kind', 'seller_type', 'reported_route'), [
    ('sale', 'private', 'dealer'),
    ('service_job', 'dealer', 'dealer'),
    ('customization_job', 'brand', 'brand'),
])
async def test_business_assurance_cannot_bypass_canonical_handoff_prerequisites(
    monkeypatch, order_kind, seller_type, reported_route,
):
    from .test_custody import CONTEXT, command, proof

    order_id = str(uuid4())
    order = dict(watch_id='watch', quote_id='quote', order_kind=order_kind)
    facts = Facts(order_id, 'watch', 1, 1, 'quote', 1, 1, reported_route,
                  'buyer', 'seller', 'seller', ('buyer',), ('box', 'papers'),
                  'agreed', 'agreed-address', 'operator', permitted_actions=('buyer_receipt',),
                  business_assurance_current=True)
    tx = SimpleNamespace(
        fetchrow=AsyncMock(side_effect=[None, {'quote_revision': 1, 'seller_type': seller_type}]),
        fetchval=AsyncMock(return_value=None), execute=AsyncMock(),
    )

    @asynccontextmanager
    async def transaction(pool):
        yield tx

    monkeypatch.setattr(postgres, 'unit_of_work', transaction)
    monkeypatch.setattr(postgres, 'lock_order', AsyncMock(return_value=order))
    custody = postgres.PostgresCustody(None, SimpleNamespace(for_command=AsyncMock(return_value=facts)))
    with pytest.raises(CustodyError, match='^stale$'):
        await custody.execute(CONTEXT, command('buyer_receipt', proof=proof()) | {'subject_id': order_id})
    assert tx.fetchrow.await_count == 2
    assert 'l13_order_quotes' in tx.fetchrow.await_args.args[0]
    tx.execute.assert_awaited_once()
    assert 'pg_advisory_xact_lock' in tx.execute.await_args.args[0]
