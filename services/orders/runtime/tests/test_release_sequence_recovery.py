from base64 import b64decode
from datetime import datetime, timedelta, timezone
from inspect import getmodule
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import asyncpg
import pytest
from bt_contracts.orders.journal.v2 import AcceptedMoney
from bt_contracts.orders.journal.v3 import Movement, MovementCallback
from bt_contracts.orders.payments.signatures import sign, verify_payload
from bt_contracts_core.errors import PublicError
from bt_runtime.app.settings import Settings
from bt_runtime.modules import discover


@pytest.mark.asyncio
@pytest.mark.parametrize(('pending_sequence', 'held_confirmation'), [
    (None, False), (1, False), (2, False),
    pytest.param(0, False, id='interrupted-before-dispatch'),
    pytest.param(2, True, id='held-confirmation-superseded-before-decline'),
])
async def test_release_dispatch_recovers_only_eligible_transfers(
    database_url, monkeypatch, pending_sequence, held_confirmation,
):
    settings = Settings(service_name='orders', database_url=database_url)
    modules = {module.id: module for module in discover(settings.modules_path)}
    journal = modules['L24.releases'].load('journal.py:Journal')
    native = getmodule(journal)
    movements = getmodule(native.settle_movement)
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-release-recovery-secret-fixture')
    deadline = AsyncMock(return_value=None, side_effect=ConnectionError if pending_sequence is None else None)
    monkeypatch.setattr(movements, 'release_decline_deadline', deadline)
    monkeypatch.setattr(movements, 'release_policy_deadline', deadline)

    order, watch, listing, buyer, seller, operator, quote, destination = (uuid4() for _ in range(8))
    money = AcceptedMoney(
        order_kind='service_job', currency='USD', price_minor=1000, buyer_fee_minor=0,
        seller_commission_minor=50, seller_net_minor=950, shipping_minor=0, tax_minor=0,
        payable_minor=1000, refundable_max_minor=1000,
    )
    movement = Movement(
        operation_id=uuid4(), order_id=order, watch_id=watch, actor_id=operator, organization_id=None,
        expected_revision=1, quote_id=quote, quote_revision=1, source_id=uuid4(), source_revision=1,
        kind='release', amount_minor=1000, recipient_id=seller,
        destination={'id': destination, 'owner_id': seller, 'revision': 1, 'route': 'card', 'organization_id': None,
                     'reference': 'SIM-RECIPIENT-' + str(destination)},
        release_amounts={'gross_minor': 1000, 'business_fee_minor': 50, 'buyer_fee_minor': 0,
                         'shipping_minor': 0, 'tax_minor': 0, 'transfer_minor': 950},
    )
    command = native.Command(
        operation_id=movement.operation_id, subject_id=order, watch_id=watch, actor_id=operator,
        organization_id=None, expected_revision=1, quote_id=quote, quote_revision=1,
        policy_revision=1, recipient_id=destination, recipient_revision=1,
    )
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=1)
    try:
        async with pool.acquire() as tx, tx.transaction():
            await tx.execute(
                """INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode)
                   VALUES($1,$2,$3,1,'fixed')""", watch, listing, seller,
            )
            await tx.execute(
                """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor,order_kind)
                   VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment','USD',1000,'service_job')""", order, watch, listing, buyer, seller, quote,
            )
            await tx.execute(
                """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)
                   VALUES($1,$2,'release',$3,$4::jsonb,1000,50,$5)""",
                movement.operation_id, order, movement.model_dump_json(), money.model_dump_json(), operator,
            )
            if pending_sequence == 0:
                receipt = native.Operation(
                    **command.model_dump(), state='pending', revision=1, missing=[],
                    pending_reason='transfer_pending', next_actor='payout_operator',
                    responsible_operator_id=operator, responsibility_revision=1,
                    next_action='reconcile_transfer', next_review_at=datetime.now(timezone.utc),
                )
                await tx.execute(
                    '''INSERT INTO l24_release_bindings(operation_id,order_id,command,result,movement_id)
                       VALUES($1,$2,$3,$4,$1)''',
                    command.operation_id, order, command.model_dump_json(), receipt.model_dump_json(),
                )
            if held_confirmation:
                await tx.execute(
                    """INSERT INTO l13_dispute_hold_receipts(operation_id,order_id,binding_hash)
                       VALUES('test-hold',$1,repeat('a',64))""", order,
                )
            outcomes = [] if pending_sequence == 0 else [('confirmed' if held_confirmation else 'declined', 1)]
            if pending_sequence:
                outcomes.append(('pending', pending_sequence))
            if held_confirmation:
                outcomes.append(('declined', 3))
            for outcome, sequence in outcomes:
                callback = MovementCallback(event_id=uuid4(), request=movement, outcome=outcome, sequence=sequence)
                raw = callback.model_dump_json().encode()
                result = await native.settle_movement(tx, raw, sign(raw))
                assert result['state'] == 'pending'
                assert result['pending_reason'] == 'reconciliation_required'
            if held_confirmation:
                assert await movements.dispute_held(tx, order)
                await tx.execute(
                    """INSERT INTO l13_dispute_hold_receipts
                       (operation_id,order_id,binding_hash,resolves_operation_id)
                       VALUES('test-resolution',$1,repeat('b',64),'test-hold')""", order,
                )
                assert not await movements.dispute_held(tx, order)

        deadline.side_effect = None
        deadline.return_value = datetime.now(timezone.utc) + timedelta(minutes=1)
        adapter = journal(pool, None)
        context = native.Context(actor_id=operator, organization_id=None)
        if pending_sequence == 0:
            source = SimpleNamespace(responsible_operator_id=operator, hold_state='clear', sources_current=True)
            monkeypatch.setattr(adapter, 'source', AsyncMock(return_value=source))
            never_reserve = Mock()
            assert (await adapter.lookup(context, command.operation_id)).state == 'pending'
            completed = await adapter.reserve(command, never_reserve)
            assert completed.state == 'paid_out'
            proof = completed.signed_completion
            callback = verify_payload(b64decode(proof.body_base64), proof.signature, MovementCallback)
            assert callback.request == movement and callback.outcome == 'confirmed'
            assert await adapter.reserve(command, never_reserve) == completed
            assert await adapter.lookup(context, command.operation_id) == completed
            never_reserve.assert_not_called()
            assert await pool.fetchval(
                'SELECT count(*) FROM l13_journal_postings WHERE movement_id=$1', command.operation_id,
            ) == 1
            assert await pool.fetchval(
                'SELECT count(*) FROM l13_release_recovery_confirmations WHERE operation_id=$1', command.operation_id,
            ) == 1
        else:
            await adapter.dispatch(movement, context)
        async with pool.acquire() as tx, tx.transaction():
            order_row = await native.lock_order(tx, order)
            await native.recover_release(
                tx, movement, order_row, actor_id=operator, reader=None, release_guard=None,
                request_id='test-release-recovery',
            )
            row = await tx.fetchrow('SELECT state,sequence FROM l13_money_operations WHERE id=$1', movement.operation_id)
            entries = await tx.fetch(
                'SELECT amount_minor FROM l13_journal_entries WHERE group_id=$1', movement.operation_id,
            )
            if held_confirmation:
                assert (row['state'], row['sequence']) == ('declined', 3)
                assert not entries
                assert await tx.fetchval(
                    'SELECT outcome_event_id FROM l13_release_recovery_resolutions WHERE outcome_event_id=$1',
                    callback.event_id,
                ) == callback.event_id
            elif pending_sequence is None:
                assert (row['state'], row['sequence']) == ('declined', 1)
                assert not entries
            elif pending_sequence == 1:
                assert (row['state'], row['sequence']) == ('pending', 0)
                assert not entries
            else:
                assert (row['state'], row['sequence']) == ('confirmed', 1 if pending_sequence == 0 else 3)
                assert sorted(entry['amount_minor'] for entry in entries) == [-950, -50, 1000]
        if pending_sequence == 0:
            evidence = modules['L13.journal'].load('reads.py:evidence')
            monkeypatch.setattr(getmodule(evidence), 'current_custody_scope', AsyncMock())
            request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool)))
            actor = SimpleNamespace(actor=SimpleNamespace(subject_id=buyer, organization_id=None))
            async with pool.acquire() as tx, tx.transaction():
                before = await native.lock_order(tx, order)
                callback = MovementCallback(event_id=uuid4(), request=movement, outcome='declined', sequence=2)
                raw = callback.model_dump_json().encode()
                result = await native.settle_movement(tx, raw, sign(raw))
                assert result['pending_reason'] == 'reconciliation_required'
                assert result['operation_id'] == str(movement.operation_id)
                assert result['state'] == 'confirmed'
                after = await native.lock_order(tx, order)
                assert after['financial_revision'] == before['financial_revision'] + 1
                assert after['revision'] == before['revision']
                retained_entries = await tx.fetch(
                    'SELECT amount_minor FROM l13_journal_entries WHERE group_id=$1', movement.operation_id,
                )
                assert sorted(entry['amount_minor'] for entry in retained_entries) == [-950, -50, 1000]
                assert await tx.fetchval(
                    'SELECT count(*) FROM l13_journal_postings WHERE movement_id=$1', movement.operation_id,
                ) == 1
            args = (order, request, [movement.operation_id])
            old_revision = before['revision'] + before['financial_revision']
            with pytest.raises(PublicError, match='stale_revision'):
                await evidence(*args, old_revision, actor)
            with pytest.raises(PublicError, match='money_reconciliation_required') as error:
                await evidence(*args, old_revision + 1, actor)
            assert error.value.status == 409
    finally:
        await pool.close()
