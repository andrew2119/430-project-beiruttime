import asyncio
from contextlib import asynccontextmanager
from inspect import getmodule
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from bt_contracts.orders.journal.v3 import PayoutTransferBinding, VerifiedPayoutRecipient
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover

from service_app.current_sources import CustodySources, SourcePorts


MODULES = Path(os.environ.get('BT_MODULES_PATH', Path(__file__).resolve().parents[2] / 'modules'))


def load(module_id, reference):
    return next(module for module in discover(MODULES) if module.id == module_id).load(reference)


def test_custody_authority_is_bound_to_selected_handoff_without_proof_details(monkeypatch):
    from service_app import current_sources

    facts_type = load('L24.custody', 'domain.py:Facts')
    postgres = getmodule(load('L24.custody', 'postgres.py:PostgresCustody'))
    order_id, buyer, seller, watch, quote = [uuid4() for _ in range(5)]
    row = dict(watch_id=watch, quote_id=quote, buyer_id=buyer, seller_id=seller, watch_revision=2,
               quote_revision=4, order_kind='sale', organization_id=None, seller_type='private',
               snapshot={'policy_revision': 3}, body=None)
    monkeypatch.setattr(current_sources, 'command_binding', AsyncMock(return_value=row))
    order = {'id': order_id, 'watch_id': watch}
    monkeypatch.setattr(current_sources, 'lock_order', AsyncMock(return_value=order))
    locked = AsyncMock(return_value={'watch_revision': 2, 'payment_operation_id': uuid4()})
    monkeypatch.setattr(current_sources, 'locked_facts', locked)
    facts = facts_type(str(order_id), str(watch), 2, 6, str(quote), 4, 3, 'private', str(buyer),
                      str(seller), str(seller), (str(buyer),), (), 'condition', 'approved address', 'operator')
    from dataclasses import asdict

    transport = SimpleNamespace(read=AsyncMock(return_value=asdict(facts)))
    monkeypatch.delenv('BT_ORDERS_CUSTODY_SOURCE_PORTS', raising=False)
    provider = CustodySources(SourcePorts('custody', transport), facts_type)
    context_type = load('L24.custody', 'domain.py:Context')
    tx, context = object(), context_type(str(buyer), None)
    body = dict(action='expert_receipt', operation_id='expert-receipt', expected_revision=1,
                source_revision=6, watch_revision=2, quote_id=str(quote), quote_revision=4,
                policy_revision=3, proof={'address': 'private address', 'signed_handoff': True,
                    'watch_id': str(watch), 'recipient': str(buyer), 'received_at': '2026-11-25T10:00:00Z',
                    'source': 'approved_proof'})
    bound = postgres.handoff_binding(body)
    assert 'proof' not in bound and bound['proof_digest'] == postgres.proof_digest(body['proof'])

    assert asyncio.run(postgres.current_scope(tx, provider, context, str(order_id), row, handoff=bound)) == facts
    method = transport.read.await_args.args
    assert method[:3] == (tx, 'trust', 'custody_current')
    assert method[3]['handoff'] == bound and method[3]['order']['watch_revision'] == 2
    assert method[3]['order_authority'] == locked.return_value
    locked.assert_awaited_once_with(tx, order)
    assert 'private address' not in str(method)
    assert asyncio.run(postgres.current_scope(tx, provider, context, str(order_id), row)) == facts
    assert 'handoff' not in transport.read.await_args.args[3]


def test_payout_binding_does_not_redirect_after_recipient_version_change(monkeypatch):
    boundary = load('L24.payout-recipients', 'native.py:JournalRecipients')
    native = getmodule(boundary)
    owner, operator, order_id, transfer_id = [uuid4() for _ in range(4)]
    context = SimpleNamespace(actor_id=operator, organization_id=owner)
    mock = AsyncMock(return_value={'organization_id': owner, 'seller_id': uuid4()})
    monkeypatch.setattr(native, 'lock_order', mock)
    recipient = VerifiedPayoutRecipient(id=native.recipient_key(owner, owner), owner_id=owner,
                                       organization_id=owner, revision=1, route='whish', reference='synthetic_first')
    transfer = PayoutTransferBinding(transfer_id=transfer_id, recipient=recipient)
    adapter = boundary()
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=recipient.model_dump()), execute=AsyncMock(),
                         fetchval=AsyncMock(return_value=transfer_id))
    assert asyncio.run(adapter.payout_recipient_current(tx, context, order_id, owner)) == recipient
    tx.fetchrow.side_effect = [None, recipient.model_dump()]
    assert asyncio.run(adapter.bind_transfer(tx, context, order_id, transfer)) == transfer
    assert tx.fetchval.await_args.args[1:] == (transfer_id, order_id, recipient.id, 1, recipient.model_dump_json())

    changed = recipient.model_copy(update={'revision': 2, 'reference': 'synthetic_replaced'})
    tx.fetchrow.side_effect = None
    tx.fetchrow.return_value = changed.model_dump()
    assert asyncio.run(adapter.payout_recipient_current(tx, context, order_id, owner)) == changed
    tx.fetchrow.return_value = recipient.model_dump()
    tx.fetchval.reset_mock()
    assert asyncio.run(adapter.bind_transfer(tx, context, order_id, transfer)) == transfer
    tx.fetchval.assert_not_awaited()
    redirected = transfer.model_copy(update={'recipient': changed})
    tx.fetchrow.side_effect = [recipient.model_dump(), changed.model_dump()]
    tx.fetchval.return_value = None  # The immutable transfer already has a different binding.
    with pytest.raises(PermissionError, match='payout_transfer_binding_conflict'):
        asyncio.run(adapter.bind_transfer(tx, context, order_id, redirected))


def test_work_hold_replay_is_scoped_to_service_and_original_command(monkeypatch):
    hold = load('L24.service-work', 'native.py:hold')
    native = getmodule(hold)
    operation, actor, subject, watch, organization, quote, order_id = [uuid4() for _ in range(7)]
    command = native.HoldCommand(schema_version='authorized-work.v1', kind='loss', operation_id=operation,
                                 actor_id=actor, subject_id=subject, watch_id=watch, organization_id=organization,
                                 quote_id=quote, scope_revision=4, assignment_revision=2, source_revision=1,
                                 quote_revision=3, policy_revision=2, note='reported loss',
                                 expected_revision=0, line_ids=(), parts=(), readings=(),
                                 observed_at='2026-11-25T10:00:00Z', next_actor=actor,
                                 next_action='review the held loss', next_review_at='2026-11-26T10:00:00Z')
    stored = None

    async def record(sql, *args):
        nonlocal stored
        if 'INSERT INTO l24_service_work_holds' in sql:
            assert args[:2] == (operation, order_id)
            stored = {'request_digest': args[2], 'receipt': args[4]}

    tx = SimpleNamespace(execute=AsyncMock(side_effect=record), fetchval=AsyncMock(side_effect=[False, 1]),
                         fetchrow=AsyncMock(side_effect=lambda *args: stored))

    @asynccontextmanager
    async def unit_of_work(pool, lock_key):
        assert lock_key == 'service-work-hold:' + str(operation)
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', unit_of_work)
    monkeypatch.setattr(native, 'load_job', AsyncMock(return_value=(
        {'id': order_id}, {'watch_id': watch, 'quote_id': quote, 'quote_revision': 3},
        {'policy_revision': 2}, {'expected_revision': 4},
    )))
    authenticate = []
    monkeypatch.setattr(native, 'service', lambda request, caller: authenticate.append(caller))
    authority = AsyncMock(return_value={'allowed': True})
    monkeypatch.setattr(native, 'actor_authority', authority)
    decode = AsyncMock(return_value=command)
    monkeypatch.setattr(native, 'command_body', decode)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None)))

    first = asyncio.run(hold(request, str(operation)))
    assert b'"payout_held":true' in first.body and b'"invalidates_quality":true' in first.body
    assert asyncio.run(hold(request, str(operation))).body == first.body
    authority.assert_awaited_once()
    assert authority.await_args.kwargs['hold']['operation_id'] == str(operation)
    assert authority.await_args.kwargs['hold']['note'] == 'reported loss'
    assert b'reported loss' not in first.body
    assert tx.execute.await_count == 2  # One hold and one financial revision.
    decode.return_value = command.model_copy(update={'note': 'different submission'})
    with pytest.raises(PublicError) as changed:
        asyncio.run(hold(request, str(operation)))
    assert (changed.value.status, changed.value.code) == (409, 'operation_conflict')
    assert authenticate == ['service-operations'] * 3


@pytest.mark.parametrize('later_sale', [False, True])
def test_owned_watch_rechecks_latest_purchase_after_serialization(monkeypatch, later_sale):
    native = getmodule(load('L24.owned-watch', 'native.py:ownership'))
    old_order, later_order, buyer, watch_id = [uuid4() for _ in range(4)]
    fake_order = {'id': old_order, 'buyer_id': buyer, 'watch_id': watch_id, 'state': 'paid_held', 'currency': 'USD'}
    watch = {'source_id': old_order, 'status': 'reserved', 'revision': 2}
    reread = AsyncMock(side_effect=[old_order, later_order if later_sale else old_order])
    lock = AsyncMock(return_value=fake_order)
    monkeypatch.setattr(native, 'latest_purchase', reread)
    monkeypatch.setattr(native, 'lock_order', lock)
    monkeypatch.setattr(native, 'lock_watch', AsyncMock(return_value=watch))
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=None), fetchval=AsyncMock(return_value=None))
    with pytest.raises(PublicError) as rejected:
        asyncio.run(native.ownership(tx, buyer, watch_id, 2))
    assert rejected.value.status == 403
    lock.assert_awaited_once_with(tx, old_order)
    assert reread.await_count == 2
    if later_sale:
        tx.fetchrow.assert_not_awaited()
    else:
        tx.fetchrow.assert_awaited_once()  # A purchase without an actual receipt still cannot bind the watch.


def test_job_source_owns_scope_not_financial_or_commitment_authority(monkeypatch):
    from service_app import current_sources
    from bt_contracts.orders.brand_jobs.contract import SourceScope
    order_id, buyer, watch, org, quote, payment = [uuid4() for _ in range(6)]
    narrow = SourceScope(str(buyer), str(watch), str(org), 2, str(quote), 4, 3, 'USD', 10000, 500,
                         True, True, False, False, False, 'assignee', True,
                         'assessor', '', 'quality', '', 5, 'accepted-scope')
    source = SimpleNamespace(implementation=None, read=AsyncMock(return_value=narrow))
    job = current_sources.JobSources(None, source)
    order = {'id': order_id}
    local = {'order_id': order_id, 'commitment_current': False, 'paid_held': True,
             'payment_operation_id': payment, 'payment_revision': 7}
    monkeypatch.setattr(current_sources, 'locked_facts', AsyncMock(return_value=local))
    command = SimpleNamespace(kind='repair')
    result = asyncio.run(job.recovery_scope(object(), command, order, {'retained': 'allocation'}))
    assert result.order_id == str(order_id) and result.payment_operation_id == str(payment)
    assert result.payment_revision == 7 and result.paid_held is True and result.allocation_current is False
    assert source.read.await_args.args[:2] == ('job_recovery_scope', SourceScope)
    assert source.read.await_args.kwargs['binding']['order_authority'] == local


def test_replay_binding_is_separate_from_the_original_handoff(monkeypatch):
    from service_app import current_sources
    facts_type = load('L24.custody', 'domain.py:Facts')
    context_type = load('L24.custody', 'domain.py:Context')
    order_id, buyer, seller, watch, quote = [uuid4() for _ in range(5)]
    row = dict(watch_id=watch, quote_id=quote, buyer_id=buyer, seller_id=seller, watch_revision=2,
               quote_revision=4, order_kind='sale', organization_id=None, seller_type='private',
               snapshot={'policy_revision': 3}, body={'revision': 2, 'custodian': str(buyer), 'state': 'received'})
    monkeypatch.setattr(current_sources, 'command_binding', AsyncMock(return_value=row))
    monkeypatch.setattr(current_sources, 'lock_order', AsyncMock(return_value={'id': order_id}))
    monkeypatch.setattr(current_sources, 'locked_facts', AsyncMock(return_value={'watch_revision': 2}))
    facts = facts_type(str(order_id), str(watch), 2, 6, str(quote), 4, 3, 'private', str(buyer),
                       str(seller), str(buyer), (str(buyer),), (), 'agreed', 'agreed address', 'operator')
    src = SimpleNamespace(implementation=None, read=AsyncMock(return_value=facts))
    provider = CustodySources(src, facts_type)
    context = context_type(str(buyer), None)
    original = {'action': 'buyer_receipt', 'operation_id': 'received', 'expected_revision': 1,
                'source_revision': 6, 'watch_revision': 2, 'quote_id': str(quote), 'quote_revision': 4,
                'policy_revision': 3, 'proof_digest': None, 'receipt_claim': None}
    asyncio.run(provider.for_command(object(), context, str(order_id), original | {'handoff_replay': True}))
    query = src.read.await_args.kwargs['binding']
    assert query['handoff_replay'] is True and query['handoff'] == original
    assert query['custody']['revision'] == 2 and query['handoff']['expected_revision'] == 1


def test_checkout_confirmation_cannot_rebind_an_outside_receipt(monkeypatch):
    from service_app import outside_watch

    order_id, watch_id, buyer, brand, request_id, receipt_id = [uuid4() for _ in range(6)]
    order = {'id': order_id, 'order_kind': 'customization_job', 'watch_id': watch_id,
             'buyer_id': buyer, 'organization_id': brand}
    row = {'request_id': request_id, 'request_revision': 1, 'watch_id': watch_id,
           'buyer_id': buyer, 'brand_id': brand, 'receipt_id': receipt_id,
           'receipt_revision': 1, 'confirmation_revision': 2}

    transport = SimpleNamespace(request_fence=AsyncMock(return_value={
        'state': 'confirmed', 'receipt_id': str(receipt_id), 'receipt_revision': 1, 'confirmation_revision': 2,
    }), close=AsyncMock())
    monkeypatch.setattr(outside_watch, 'AuthorityTransport', lambda: transport)
    tx = SimpleNamespace(fetchval=AsyncMock(side_effect=['owned_job', {'request_id': str(request_id),
                                                                      'request_revision': 1}]),
                         fetchrow=AsyncMock(return_value=row))
    asyncio.run(outside_watch.confirm_order(tx, order))
    assert transport.request_fence.await_args.args[1:3] == ('catalog', '/internal/v1/customization-watch-confirmation/hold')
    tx.fetchval.side_effect = ['owned_job', {'request_id': str(request_id), 'request_revision': 1}]
    transport.request_fence.return_value['receipt_id'] = str(uuid4())
    with pytest.raises(PermissionError, match='outside_confirmation_changed'):
        asyncio.run(outside_watch.confirm_order(tx, order))
    assert transport.close.await_count == 2


def test_suspension_blocks_new_fixed_reservation_but_not_original_lookup(monkeypatch):
    from bt_contracts_core.errors import AccessDenied

    reserve = load('L13.allocation', 'routes.py:reserve_exact')
    native = getmodule(reserve)
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=uuid4(), organization_id=None), roles=['buyer'],
                            permissions=['marketplace.activity.suspended'])
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=object())),
                              state=SimpleNamespace(request_id='request'))
    submitted = SimpleNamespace(model_dump=lambda: {'watch_id': str(uuid4())})
    previous = AsyncMock(return_value=None)
    monkeypatch.setattr(native, 'operation', previous)
    with pytest.raises(AccessDenied):
        asyncio.run(reserve(submitted, request, actor, 'original'))

    original = {'status': 'succeeded', 'order': {'id': str(uuid4())}}
    previous.return_value = original
    handler = AsyncMock(return_value=original)
    monkeypatch.setattr(native, 'command', handler)
    assert asyncio.run(reserve(submitted, request, actor, 'original')) == original
    handler.assert_awaited_once()


def test_execution_grant_uses_locked_payment_and_allocation_before_redemption(monkeypatch):
    from service_app import current_sources

    allocation = SimpleNamespace(request_id=uuid4(), request_revision=1, buyer_id=uuid4(), organization_id=uuid4())
    scope = SimpleNamespace(order_id=str(uuid4()), source_revision=3)
    command = SimpleNamespace(execution_grant_id=str(uuid4()), operation_id='authorize-physical-job')
    local = {'order_id': scope.order_id, 'payment_operation_id': uuid4(), 'paid_held': True,
             'allocation': allocation, 'commitment_current': True, 'watch_revision': 4}
    source = SimpleNamespace(implementation=None, read=AsyncMock(return_value=True))
    job = current_sources.JobSources(source, None)
    monkeypatch.setattr(current_sources, 'require_consent_scope', AsyncMock())
    monkeypatch.setattr(current_sources, 'lock_order', AsyncMock(return_value={'id': scope.order_id}))
    monkeypatch.setattr(current_sources, 'locked_facts', AsyncMock(return_value=local))
    redeem = AsyncMock()
    monkeypatch.setattr(current_sources, 'redeem', redeem)

    assert asyncio.run(job.consume(object(), command, scope, allocation)) is True
    assert source.read.await_args.args[0] == 'authorize_orders_execution_grant'
    assert source.read.await_args.kwargs['binding']['order_authority'] == local
    assert source.read.await_args.kwargs['binding']['execution_watch_revision'] == 4
    redeem.assert_awaited_once()
    source.read.return_value = False
    assert asyncio.run(job.consume(object(), command, scope, allocation)) is False
    redeem.assert_awaited_once()


@pytest.mark.parametrize('kind', ['sale', 'service_job'])
def test_composed_custody_keeps_native_policy_revision_and_controlled_return(monkeypatch, kind):
    from datetime import datetime, timezone
    from service_app import current_sources
    from service_app.source_policy import CustodyPolicy, CustodyTerms, JobCustodyPolicy, Qualification

    order, buyer, seller, watch, quote, operator, expert, org, collection = [uuid4() for _ in range(9)]
    facts_type = load('L24.custody', 'domain.py:Facts')
    body = {'revision': 4, 'custodian': str(expert), 'state': 'expert_received' if kind == 'sale' else 'job_received'}
    binding = dict(watch_id=watch, quote_id=quote, buyer_id=buyer, seller_id=seller, watch_revision=2,
                   quote_revision=4, order_kind=kind, organization_id=org, seller_type='private', snapshot={}, body=body)
    local = binding | {'order_id': order, 'seller_kind': 'private', 'policy_revision': 3, 'custody': body,
                       'work_held': False, 'original_expert_receipt': {'receipt_id': 'original-expert'}}
    monkeypatch.setattr(current_sources, 'command_binding', AsyncMock(return_value=binding))
    monkeypatch.setattr(current_sources, 'lock_order', AsyncMock(return_value={'id': order}))
    monkeypatch.setattr(current_sources, 'locked_facts', AsyncMock(return_value=local))
    monkeypatch.setattr(current_sources, 'retained_policy_revision', AsyncMock(return_value=3))
    monkeypatch.setattr(current_sources, 'active_hold', AsyncMock(return_value=False))
    monkeypatch.setattr(current_sources, 'qualify_sale', AsyncMock(return_value=Qualification(actor_id=operator,
        organization_id=None, operator_id=operator, expert_id=expert, assignment_revision=2, proof_revision=4,
        actor_is_currently_qualified=True, qualified_through=datetime.now(timezone.utc))))
    recipient = seller if kind=='sale' else buyer
    instruction = uuid4()
    shared = dict(source_revision=2, permitted_actions=['return_receipt'], recipients=[recipient], accessories=[],
                  condition='Agreed condition', address='Agreed address', accepted_window_hours=168,
                  approved_return={'operation_id': str(instruction), 'revision': 3, 'recipient': str(recipient)})
    monkeypatch.setattr(current_sources,'job_return_terms',AsyncMock(return_value={
        'mode':'deliver','address':'Agreed address','accepted_window_hours':168,'recipient_id':str(buyer)}))
    monkeypatch.setattr(current_sources,'cancellation_return',AsyncMock(return_value={
        'instruction_id':instruction,'instruction_revision':3,'recipient_id':buyer}))
    result = (CustodyPolicy(inspection='failed', inspection_current=True, inspection_revision=8) if kind == 'sale' else
              JobCustodyPolicy(**shared, operator_id=operator, intake_recipient=expert))
    source = SimpleNamespace(implementation=None, read=AsyncMock(return_value=result))
    terms = SimpleNamespace(read=AsyncMock(return_value=CustodyTerms(**shared, return_instruction=True)))
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=operator), fetchrow=AsyncMock(return_value={'id': collection, 'revision': 9}))
    provider = CustodySources(source, facts_type, qualification=object(), terms=terms)
    command = {'action':'return_receipt'}
    if kind=='service_job':
        command['receipt_claim']={'return_mode':'deliver','return_address':'Agreed address'}
    actual = asyncio.run(provider.for_command(tx,SimpleNamespace(actor_id=str(operator),organization_id=None),str(order),command))
    assert actual.policy_revision == 3 and actual.approved_return.operation_id == str(instruction)
    if kind == 'sale':
        assert (actual.collection_operation_id, actual.collection_revision) == (str(collection), 9)
        assert actual.collection_confirmed and actual.return_instruction
        assert tx.fetchrow.await_args.args[1:] == (order, '8')
    else:
        assert not actual.collection_confirmed
        assert actual.approved_return.recipient==str(buyer)
        bound = source.read.await_args.kwargs['binding']
        assert bound['return_instruction']=={'operation_id':str(instruction),'revision':3,'recipient':str(buyer)}
        assert bound['job_delivery_terms']['recipient_id']==str(buyer)
        tx.fetchrow.assert_not_awaited()


def test_native_release_without_recipient_keeps_a_preview(monkeypatch):
    from datetime import datetime, timezone
    from service_app import current_sources
    from service_app.source_policy import BusinessAssurance, Qualification
    from bt_contracts.orders.releases.v1 import Context
    from fastapi.encoders import jsonable_encoder

    order, buyer, seller, watch, quote, operator, org, payment = [uuid4() for _ in range(8)]
    local = dict(organization_id=org, policy_revision=3, custody={}, original_receipt=None, seller_kind='dealer',
                 order_kind='sale', order_revision=2, dispute_held=False, work_held=False, seller_id=seller,
                 buyer_id=buyer, watch_id=watch, watch_revision=2, quote_id=quote, quote_revision=4, paid_held=True,
                 payment_operation_id=payment, payment_revision=2, refunded_minor=0, refund_reserved_minor=0,
                 commitment_current=True, active_release_operation_id=None,
                 money=dict(price_minor=10000, buyer_fee_minor=0, seller_commission_minor=500,
                            shipping_minor=0, tax_minor=0, payable_minor=10000))
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=operator))
    context = Context(actor_id=operator, organization_id=org)
    monkeypatch.setattr(current_sources, 'qualify_sale', AsyncMock(return_value=Qualification(actor_id=operator,
        organization_id=org, operator_id=operator, expert_id=None, assignment_revision=None, proof_revision=None,
        actor_is_currently_qualified=True, qualified_through=datetime.now(timezone.utc))))
    provider = current_sources.ReleaseSources(None, None, qualification=object(),
        assurance=SimpleNamespace(read=AsyncMock(return_value=BusinessAssurance(assurance_current=True))))
    monkeypatch.setattr(provider, 'payout_recipient', AsyncMock(return_value=None))
    result = asyncio.run(provider.compose_snapshot(tx, context, order, 'trust', {'order_authority': local}))
    assert not result.recipient_verified and result.receipt is None and result.assurance_current
    assert result.payment_state == 'paid_held' and result.active_release_operation_id is None
    assert all(jsonable_encoder(result)[key] is None for key in ('recipient_id', 'recipient_revision', 'recipient_owner_id'))
    conditions = load('L24.releases', 'policy.py:conditions')
    assert {'recipient_unverified', 'receipt_required'} <= set(conditions(result, datetime.now(timezone.utc)))
    provider.payout_recipient.side_effect = ConnectionError('unavailable')
    with pytest.raises(ConnectionError, match='unavailable'):
        asyncio.run(provider.compose_snapshot(tx, context, order, 'trust', {'order_authority': local}))


def test_maintenance_confirmation_requires_actual_exact_precharge_receipt(monkeypatch):
    from datetime import datetime, timezone
    from service_app import maintenance_assessment as native

    request, order_id, watch, organization, receipt = [uuid4() for _ in range(5)]
    order = {'id': order_id, 'order_kind': 'service_job', 'watch_id': watch, 'organization_id': organization,
             'buyer_id': uuid4(), 'total_minor': 1000}
    now = datetime.now(timezone.utc)
    monkeypatch.setattr(native, 'assessment', AsyncMock(return_value={'request_id': request, 'request_revision': 3, 'command': {}}))
    monkeypatch.setattr(native, 'accepted_offer', AsyncMock(return_value=SimpleNamespace(offer_revision=2, amount_minor=1000, policy_revision=3)))
    monkeypatch.setattr(native, 'transaction_deadline', AsyncMock(return_value=now))
    monkeypatch.setattr(native, 'lock_watch', AsyncMock(return_value={'source_id': order_id, 'status': 'reserved', 'revision': 4}))
    monkeypatch.setattr(native, 'physical_receipt', AsyncMock(return_value={'watch_revision': 4, 'receipt_id': receipt,
        'receipt_revision': 2, 'incident_revision': 0, 'received_at': now}))
    value = dict(state='confirmed', request_id=request, organization_id=organization, watch_id=watch, order_id=order_id,
                 request_revision=3, custody_receipt_id=receipt, custody_receipt_revision=2, watch_revision=4,
                 incident_revision=0, recorded_at=now)
    source = SimpleNamespace(transport=SimpleNamespace(request_json=AsyncMock(return_value=value)))
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=None), fetchrow=AsyncMock(return_value={
        'quote_revision': 2, 'snapshot': {'policy_revision': 3}}))
    asyncio.run(native.verify_confirmation(tx, order, source))
    for change in ({'state': 'rejected'}, {'incident_revision': 1}, {'custody_receipt_id': uuid4()}):
        source.transport.request_json.return_value = value | change
        with pytest.raises(PermissionError, match='maintenance_confirmation_changed'):
            asyncio.run(native.verify_confirmation(tx, order, source))


def test_simulated_wallet_acknowledges_exact_dispatch_without_revealing_code(monkeypatch):
    import json
    from datetime import datetime, timedelta, timezone

    handler = load('L24.payout-recipients', 'wallets.py:dispatch')
    native = getmodule(handler)
    now, actor, challenge = datetime.now(timezone.utc), uuid4(), uuid4()
    exact = dict(method='whish', challenge_id=str(challenge), operation_id=str(uuid4()), actor_id=str(actor),
                 subject_id=str(actor), organization_id=None, expected_revision=0, reference='synthetic_selected',
                 expires_at=(now + timedelta(minutes=1)).isoformat(), code='123450')
    original = None

    async def insert(sql, *args):
        nonlocal original
        original = {'method': args[1], 'reference': args[2], 'request_digest': args[3]}

    tx = SimpleNamespace(fetchrow=AsyncMock(side_effect=lambda *args: original),
                         fetchval=AsyncMock(side_effect=[now, 1]), execute=AsyncMock(side_effect=insert))

    @asynccontextmanager
    async def unit_of_work(pool, lock_key):
        assert lock_key == 'wallet-confirmation:' + str(challenge)
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', unit_of_work)
    monkeypatch.setattr(native, 'service', lambda _request, caller: caller == 'identity')

    def request(value):
        async def stream():
            yield json.dumps(value).encode()
        return SimpleNamespace(stream=stream, app=SimpleNamespace(state=SimpleNamespace(pool=None)))

    first = asyncio.run(handler(request(exact)))
    assert b'123450' not in first.body and b'delivered' in first.body
    assert first.body == asyncio.run(handler(request(exact))).body
    tx.execute.assert_awaited_once()
    with pytest.raises(PublicError) as conflict:
        asyncio.run(handler(request(exact | {'reference': 'synthetic_other'})))
    assert conflict.value.status == 409


def test_resolution_lookup_rechecks_the_original_authorized_scope(monkeypatch):
    handler = load('L24.service-work', 'resolution.py:lookup')
    native = getmodule(handler)
    key, original_hold, job, order, organization, watch, actor = [uuid4() for _ in range(7)]
    command = native.Resolution(operation_id=key, hold_operation_id=original_hold, job_id=job, order_id=order,
        organization_id=organization, watch_id=watch, actor_id=actor, expected_hold_revision=3, assignment_revision=6,
        reason='Recorded scoped decision', decision={'kind': 'incident_resolved', 'resolution_id': uuid4(), 'incident_revision': 2})
    response = {'state': 'resolved', 'operation_id': str(key)}
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value={'receipt': response, 'command': command.model_dump_json()}),
                         fetchval=AsyncMock(side_effect=[actor, {'hold_revision': 3}]))

    @asynccontextmanager
    async def unit_of_work(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', unit_of_work)
    monkeypatch.setattr(native, 'service', lambda _request, caller: caller == 'service-operations')
    monkeypatch.setattr(native, 'load_job', AsyncMock(return_value=({'id': order, 'watch_id': watch}, {}, {}, {})))
    authority = AsyncMock(return_value={'allowed': True})
    monkeypatch.setattr(native, 'actor_authority', authority)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None)))
    assert asyncio.run(handler(key, request)).status_code == 200
    assert authority.await_args.args[2:4] == ('hold_resolution_lookup', actor)
    assert authority.await_args.kwargs == {'resolution': command.model_dump(mode='json'), 'original_hold': {'hold_revision': 3}}
    tx.fetchval.side_effect = [uuid4()]
    with pytest.raises(PublicError) as wrong_scope:
        asyncio.run(handler(key, request))
    assert wrong_scope.value.status == 403
    authority.assert_awaited_once()


@pytest.mark.parametrize('status,changed,expected', [('held', False, None), ('suspended', False, 403), ('held', True, 503)])
def test_marketplace_admission_binds_raw_bytes_and_deadline(monkeypatch, status, changed, expected):
    import hashlib
    import json
    from datetime import datetime, timedelta, timezone
    from bt_contracts_core.errors import AccessDenied
    from service_app import marketplace_admission as native

    cutoff = datetime.now(timezone.utc) + timedelta(seconds=1)
    monkeypatch.setattr(native, 'transaction_deadline', AsyncMock(return_value=cutoff))
    monkeypatch.setattr(native, 'delivery_headers', lambda destination: {'Authorization': destination})
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=uuid4(), session_id='session-current'), permissions=[])

    async def read(method, target, *, content, headers):
        assert (method,target) == ('POST','/internal/v1/marketplace-admission')
        assert headers['Authorization'] == 'identity'
        query = json.loads(content)
        assert query == {'actor_id': str(actor.actor.subject_id), 'session_id': actor.actor.session_id,
                         'hold_until': (cutoff + timedelta(seconds=1)).isoformat()}
        digest = hashlib.sha256(content).hexdigest()
        body = json.dumps({'binding_hash': ('a'*64 if changed else digest), 'status': status, 'held_until': query['hold_until']})
        return SimpleNamespace(content=body.encode(), status_code=200)

    monkeypatch.setattr(native, 'clients', lambda app: {'identity': SimpleNamespace(request=read)})
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=cutoff-timedelta(milliseconds=100)))
    call = native.require_admission(tx, SimpleNamespace(app=None), actor)
    if expected is None:
        asyncio.run(call)
    elif expected == 403:
        with pytest.raises(AccessDenied):
            asyncio.run(call)
    else:
        with pytest.raises(PublicError) as unavailable:
            asyncio.run(call)
        assert unavailable.value.status == 503


def test_maintenance_notice_recovery_waits_for_persisted_confirmation(monkeypatch):
    run = load('L08.allocation', 'workers.py:recover_notices')
    native = getmodule(run)
    allowed = {'id': uuid4()}
    tx = SimpleNamespace(fetch=AsyncMock(return_value=[allowed]))

    @asynccontextmanager
    async def unit_of_work(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', unit_of_work)
    notice = AsyncMock()
    monkeypatch.setattr(native, 'ensure_payment_notice', notice)
    assert asyncio.run(run(None)) == 1
    query = tx.fetch.await_args.args[0]
    assert 'l24_maintenance_assessments' in query and 'l24_assessment_checkout_approvals' in query
    notice.assert_awaited_once_with(tx, allowed, 'payment-notice-recovery')


def test_unpaid_assessment_expiry_retains_physical_watch(monkeypatch):
    from datetime import datetime, timezone

    run = load('L08.allocation', 'workers.py:expire')
    native = getmodule(run)
    order, watch, listing = [uuid4() for _ in range(3)]
    row = dict(id=order, watch_id=watch, listing_id=listing, revision=3, order_kind='service_job')
    tx = SimpleNamespace(fetch=AsyncMock(side_effect=[[row], []]),fetchrow=AsyncMock(return_value=None),
                         fetchval=AsyncMock(side_effect=[datetime.now(timezone.utc), True]), execute=AsyncMock())

    @asynccontextmanager
    async def unit_of_work(pool):
        yield tx

    monkeypatch.setattr(native, 'unit_of_work', unit_of_work)
    monkeypatch.setattr(native, 'expiry_decision', lambda *args: 'release')
    monkeypatch.setattr(native, 'lock_watch', AsyncMock(return_value={'source_id': order, 'status': 'reserved', 'revision': 2}))
    monkeypatch.setattr(native, 'audit', AsyncMock())
    monkeypatch.setattr(native, 'enqueue', AsyncMock())
    assert asyncio.run(run(None)) == 1
    tx.execute.assert_awaited_once()
    assert tx.execute.await_args.args[1:] == (order, 'expired_fenced', 4)
    assert 'l24_assessment_handoffs' in tx.fetchval.await_args.args[0]


def test_eligibility_denial_preserves_exact_digest_only_while_live(monkeypatch):
    import json
    from datetime import datetime, timedelta, timezone

    handler = load('L24.owned-watch', 'native.py:exact_fence_denial')
    now = datetime.now(timezone.utc)
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=now))
    value = SimpleNamespace(hold_until=now+timedelta(seconds=1))
    denial = asyncio.run(handler(tx, value, 'a'*64))
    assert denial.status_code == 409
    assert json.loads(denial.body) == {'detail': {'status': 'denied', 'binding_hash': 'a'*64}}
    with pytest.raises(PublicError) as expired:
        asyncio.run(handler(tx, SimpleNamespace(hold_until=now), 'a'*64))
    assert expired.value.code == 'invalid_fence_deadline'


def test_intake_custody_returns_separate_receipt_and_current_generations(monkeypatch):
    import json

    handler = load('L24.service-work', 'intake.py:intake_custody')
    native = getmodule(handler)
    actor, org, order, watch, receipt = [uuid4() for _ in range(5)]
    current = {'custody': {'incident_revision': 2}, 'work_held': False, 'dispute_held': False,
               'watch_id': watch, 'watch_revision': 8}
    original = {'receipt_id': str(receipt), 'receipt_revision': 4, 'received_at': '2026-11-25T13:00:00Z',
                'watch_id': str(watch), 'watch_revision': 8, 'incident_revision': 2}

    @asynccontextmanager
    async def unit_of_work(pool):
        yield object()

    monkeypatch.setattr(native, 'unit_of_work', unit_of_work)
    monkeypatch.setattr(native, 'service', lambda request, caller: caller == 'service-operations')
    monkeypatch.setattr(native, 'local_order', AsyncMock(return_value={'id': order, 'order_kind': 'service_job'}))
    monkeypatch.setattr(native, 'access', AsyncMock(return_value={'actor_id': str(actor), 'organization_id': str(org), 'order_id': str(order)}))
    monkeypatch.setattr(native, 'locked_facts', AsyncMock(return_value=current))
    monkeypatch.setattr(native, 'assessment', AsyncMock(return_value=None))
    monkeypatch.setattr(native, 'current_receipt', AsyncMock(return_value=original))
    query = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None)))
    okay = asyncio.run(handler(query, actor, org, order, receipt))
    assert json.loads(okay.body) == {'id': str(receipt), 'revision': 4, 'valid': True,'actor_id': str(actor),
        'organization_id': str(org), 'order_id': str(order), 'received_at': original['received_at'],
        'watch_id': str(watch), 'watch_revision': 8, 'incident_revision': 2, 'current_watch_id': str(watch),
        'current_watch_revision': 8,'current_incident_revision': 2}
    current['custody']['incident_revision'] = 3
    with pytest.raises(PublicError) as stale:
        asyncio.run(handler(query, actor, org, order, receipt))
    assert (stale.value.status, stale.value.code) == (409, 'current_receipt_required')


def test_repair_reference_requires_exact_original_paid_assessment_and_custody(monkeypatch):
    from datetime import datetime, timezone
    from service_app import repair_continuity as native

    order, repair, watch, buyer, org, request, actor, receipt, posting, quote, accepted, event = [uuid4() for _ in range(12)]
    now = datetime.now(timezone.utc)
    binding = SimpleNamespace(order_kind='service_job', order_id=repair, watch_id=watch, request_id=request,
        request_revision=4, buyer_id=buyer, organization_id=org)
    previous = dict(id=order, quote_id=quote, state='paid_held', commitment_successor_id=None, watch_id=watch,
        buyer_id=buyer, organization_id=org, currency='USD', total_minor=2000)
    offer = {'state':'accepted','operation_id':accepted,'request_id':request,'request_revision':4,'buyer_id':buyer,
        'organization_id':org,'offer_id':quote,'offer_revision':1,'policy_revision':5,'amount_minor':2000,
        'currency':'USD','decided_at':now}
    retained = {'watch_revision': 3, 'request_id':request, 'request_revision': 4, 'posted_at': now, 'received_at': now,
        'receipt_id': receipt, 'receipt_revision': 2, 'incident_revision': 1, 'received_by': actor,
        'command':{'fee_acceptance_operation_id':str(accepted)},'confirmation_event_id':event,
        'posting_id': posting, 'quote_id':quote, 'quote_revision': 1,
        'snapshot': {'policy_revision': 5,'assessment_fee_acceptance':offer},
        'confirmation': {'state': 'confirmed', 'request_id': request, 'order_id': order, 'watch_id': watch,
            'organization_id': org, 'request_revision': 4, 'custody_receipt_id': receipt, 'watch_revision': 3,
            'custody_receipt_revision': 2, 'incident_revision': 1, 'recorded_at': now}}
    monkeypatch.setattr(native, 'dispute_held', AsyncMock(return_value=False))
    monkeypatch.setattr(native, 'active_hold', AsyncMock(return_value=False))
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=None), fetchrow=AsyncMock(return_value=retained), execute=AsyncMock())
    stock = {'source_id': order, 'status': 'reserved', 'revision': 3}
    attested = asyncio.run(native.authority_binding(tx, binding, stock, previous))
    asyncio.run(native.record_transition(tx, binding, attested))
    assert attested['assessment_posting_id'] == posting and attested['assessment_fee_minor'] == 2000
    assert attested['repair_watch_revision'] == 4 and attested['assessor_id'] == actor
    assert tx.execute.await_args.args[1:5] == (order, repair, receipt, posting)
    retained['incident_revision'] = 2
    with pytest.raises(PublicError) as stale:
        asyncio.run(native.authority_binding(tx, binding, stock, previous))
    assert stale.value.code == 'assessment_confirmation_changed'
