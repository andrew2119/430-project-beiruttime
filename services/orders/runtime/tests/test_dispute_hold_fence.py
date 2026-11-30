from datetime import datetime, timedelta, timezone
from inspect import getmodule
import json
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import asyncpg
import pytest
from bt_contracts.orders.journal.dispute_holds_v1 import DisputeHoldBinding
from bt_contracts.orders.journal.v3 import CurrentAuthority, Movement, MovementCallback
from bt_contracts.orders.payments.signatures import sign
from bt_contracts_core.errors import PublicError
from bt_runtime.app.settings import Settings
from bt_runtime.modules import discover


@pytest.mark.asyncio
@pytest.mark.parametrize('original_outcome', ['confirmed', 'declined', 'refund', 'refund_after_decline'])
async def test_acknowledged_dispute_fences_original_signed_payout(database_url, monkeypatch, original_outcome):
    settings = Settings(service_name='orders', database_url=database_url)
    modules = {module.id: module for module in discover(settings.modules_path)}
    module = modules['L13.journal']
    acknowledge = module.load('dispute_routes.py:acknowledge')
    settle = module.load('movements.py:settle')
    movements = getmodule(settle)
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-dispute-signing-secret-fixture')
    deadline = AsyncMock(return_value=datetime.now(timezone.utc) + timedelta(minutes=10))
    monkeypatch.setattr(movements, 'release_policy_deadline', deadline)
    if original_outcome != 'refund_after_decline':
        monkeypatch.setattr(movements, 'release_decline_deadline', deadline)
    order, watch, listing, buyer, seller, operator, quote, destination, attempt, receipt = (uuid4() for _ in range(10))
    received = datetime.now(timezone.utc) - timedelta(hours=204)
    closing = received + timedelta(hours=192)
    binding_deadline = received + timedelta(hours=168) if original_outcome == 'declined' else closing
    movement = Movement(
        operation_id=uuid4(), order_id=order, watch_id=watch, actor_id=operator, organization_id=None,
        expected_revision=1, quote_id=quote, quote_revision=1, source_id=receipt, source_revision=1,
        kind='release', amount_minor=1030, recipient_id=seller,
        destination={'id': destination, 'owner_id': seller, 'revision': 1, 'route': 'card', 'organization_id': None,
                     'reference': 'SIM-RECIPIENT-' + str(destination)},
        release_amounts={'gross_minor': 1030, 'business_fee_minor': 50, 'buyer_fee_minor': 30,
                         'shipping_minor': 0, 'tax_minor': 0, 'transfer_minor': 950},
    )
    handoff = json.dumps(dict(
        receipt_id=str(receipt), watch_id=str(watch), quote_id=str(quote), quote_revision=1, policy_revision=1,
        operation_id=str(receipt), revision=1, watch_revision=1, held=False, state='received', to_actor=str(buyer), from_actor=str(seller),
        custodian=str(buyer), buyer_received_at=received.isoformat(), last_receipt_at=received.isoformat(),
        accepted_window_hours=192, dispute_deadline=closing.isoformat(),
    ))
    open_intent = dict(
        subject_id=str(order), watch_id=str(watch), actor_id=str(buyer), buyer_id=str(buyer),
        seller_id=str(seller), organization_id=None, reviewer_id=str(operator), business_responders=[],
        responsible_operator_id=str(operator), revision=1, assignment_revision=1, ready=True, amount_minor=0,
        kind='open', operation_id='test-open', financial_operation_id='dispute_test-open', hold_operation_id=None,
        request_hash='1' * 64, received_at=received.isoformat(), closing_at=binding_deadline.isoformat(),
        receipt_id=str(receipt), quote_id=str(quote), quote_revision=1, policy_revision=1, payment_revision=1,
        principal_minor=1000, buyer_fee_minor=30, business_fee_minor=50, recipient_id=str(destination),
    )

    def binding(raw):
        return DisputeHoldBinding.model_validate(raw | {'binding_hash': DisputeHoldBinding.digest(raw)})

    current = AsyncMock(return_value=True)
    economics = dict(currency='USD', price_minor=1000, buyer_fee_minor=30, seller_commission_minor=50,
                     seller_net_minor=950, shipping_minor=0, tax_minor=0, payable_minor=1030,
                     return_fee_minor=None)

    async def payout_authority(tx, request, producer):
        return CurrentAuthority(
            request=request, money=economics | {'order_kind': 'sale', 'refundable_max_minor': 1000},
            valid_until=await tx.fetchval('SELECT clock_timestamp()') + timedelta(minutes=1),
            permitted=True, responsible_actor_id=operator, permitted_refund_minor=1000, release_ready=True,
            hold=request.kind == 'release' and await movements.dispute_held(tx, order),
            received_at=received, window_ends_at=closing,
        )

    tx = await asyncpg.connect(database_url)
    try:
        async with tx.transaction():
            await tx.execute(
                """INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode)
                   VALUES($1,$2,$3,1,'fixed')""", watch, listing, seller,
            )
            await tx.execute(
                """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor,
                                          financial_revision)
                   VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment','USD',1030,1)""", order, watch, listing, buyer, seller, quote,
            )
            await tx.execute(
                """INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)
                   VALUES($1,$2,1,1,'dealer',$3)""", order, quote,
                json.dumps(economics | {'policy_revision': 1}),
            )
            await tx.execute(
                'INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)',
                order, operator,
            )
            await tx.execute(
                """INSERT INTO l13_payment_attempts
                   (id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,route,reference,state)
                   VALUES($1,$2,$3,$4,1,'USD',1030,'card','test-payment','confirmed')""", attempt, order, buyer, quote,
            )
            await tx.execute(
                """INSERT INTO l13_journal_postings(id,order_id,attempt_id,currency,total_minor,posted_at)
                   VALUES($1,$2,$1,'USD',1030,$3)""", attempt, order, received - timedelta(hours=1),
            )
            await tx.execute(
                """INSERT INTO l13_journal_entries VALUES($1,'buyer_held',-1030),($1,'simulated_clearing',1030)""", attempt,
            )
            await tx.execute("UPDATE l08_orders SET state='paid_held' WHERE id=$1", order)
            await tx.execute('INSERT INTO l24_custody_records VALUES($1,$2)', str(order), handoff)
            await tx.execute('INSERT INTO l24_custody_operations VALUES($1,$2,1,$3,$4)', str(receipt), str(order), '{}', handoff)
            if original_outcome in {'confirmed', 'declined'}:
                await tx.execute(
                    """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)
                       VALUES($1,$2,'release',$3,'{}',1030,50,$4)""",
                    movement.operation_id, order, movement.model_dump_json(), operator,
                )

        if original_outcome in {'refund', 'refund_after_decline'}:
            # Sign the current paid revision before any release reservation advances it.
            open_intent['payment_revision'] = await tx.fetchval(
                'SELECT revision+financial_revision FROM l08_orders WHERE id=$1', order,
            )
        opening = binding(open_intent)
        refund_recipient = AsyncMock(return_value=movement.destination.model_copy(update={'owner_id': buyer}))

        async def apply(intent, source=current):
            async with tx.transaction():
                return await acknowledge(
                    tx, intent, source, 'test-dispute',
                    money_policy=payout_authority, refund_recipient=refund_recipient,
                )

        async def recover(reader=None):
            async with tx.transaction():
                locked = await movements.lock_order(tx, order)
                await movements.recover_release(
                    tx, movement, locked, actor_id=operator, reader=reader, release_guard=None, request_id='test-dispute',
                )

        assert (await apply(opening, None))['state'] == 'pending'
        assert (await apply(opening))['state'] == 'denied'
        assert not await tx.fetchval('SELECT 1 FROM l13_dispute_hold_receipts WHERE order_id=$1', order)
        await tx.execute('INSERT INTO l24_custody_origins(operation_id) VALUES($1)', str(receipt))
        early = binding(open_intent | {'closing_at': (received + timedelta(hours=169)).isoformat()})
        assert (await apply(early))['state'] == 'denied'

        if original_outcome == 'refund_after_decline':
            async with tx.transaction():
                reserved = await movements.reserve(tx, movement, payout_authority, producer='trust')
            assert reserved['state'] == 'pending'
            assert reserved['operation_id'] == str(movement.operation_id)

        expected = {'binding_hash': opening.binding_hash, 'state': 'confirmed'}
        assert await apply(opening) == expected
        assert await apply(opening) == expected
        assert (await apply(binding(open_intent | {'request_hash': '2' * 64})))['state'] == 'denied'
        if original_outcome in {'refund', 'refund_after_decline'}:
            revision = await tx.fetchval('SELECT revision+financial_revision FROM l08_orders WHERE id=$1', order)
            refund_intent = open_intent | dict(
                kind='refund', amount_minor=1000, actor_id=str(operator),
                operation_id='test-refund', financial_operation_id='dispute_test-refund',
                hold_operation_id='dispute_test-open', payment_revision=revision,
            )
            decision = binding(refund_intent)
            assert await apply(decision) == {'state': 'denied', 'binding_hash': decision.binding_hash}
            assert await movements.dispute_held(tx, order)
            assert not await tx.fetchval(
                "SELECT 1 FROM l13_money_operations WHERE order_id=$1 AND kind='refund'", order,
            )
            refund_recipient.assert_not_awaited()
            return_id = str(uuid4())
            returned = json.loads(handoff) | dict(
                state='returned', revision=2, receipt_id=return_id, operation_id=return_id,
                from_actor=str(buyer), to_actor=str(seller), custodian=str(seller),
                last_receipt_at=(received + timedelta(hours=1)).isoformat(),
                approved_return_operation_id='test-approved-return', approved_return_revision=1,
            )
            async with tx.transaction():
                await tx.execute('UPDATE l24_custody_records SET body=$2 WHERE order_id=$1',
                                 str(order), json.dumps(returned))
                await tx.execute('INSERT INTO l24_custody_operations VALUES($1,$2,2,$3,$4)',
                                 return_id, str(order), '{}', json.dumps(returned))
            assert (await apply(decision))['state'] == 'denied'
            await tx.execute('INSERT INTO l24_custody_origins(operation_id) VALUES($1)', return_id)
            assert (await apply(binding(refund_intent | {'hold_operation_id': 'dispute_wrong'})))['state'] == 'denied'
            assert (await apply(decision, AsyncMock(return_value=False)))['state'] == 'denied'
            if original_outcome == 'refund_after_decline':
                assert await apply(decision) == {'state': 'pending', 'binding_hash': decision.binding_hash}
                decline = MovementCallback(event_id=uuid4(), request=movement, outcome='declined', sequence=1)
                decline_raw = decline.model_dump_json().encode()
                async with tx.transaction():
                    retained = await settle(tx, decline_raw, sign(decline_raw), reader=payout_authority)
                    assert retained['state'] == 'pending'
                await recover(payout_authority)
                await recover(payout_authority)
                assert await movements.dispute_held(tx, order)
                assert await tx.fetchval(
                    'SELECT state FROM l13_money_operations WHERE id=$1', movement.operation_id,
                ) == 'declined'
                assert not await tx.fetchval(
                    'SELECT 1 FROM l13_journal_postings WHERE movement_id=$1', movement.operation_id,
                )
                assert not await tx.fetchval(
                    'SELECT 1 FROM l13_money_reconciliations_active WHERE order_id=$1', order,
                )
                replacement = movement.model_copy(update={'operation_id': uuid4()})
                with pytest.raises(PublicError, match='release_prerequisites_required'):
                    async with tx.transaction():
                        await movements.reserve(tx, replacement, payout_authority, producer='trust')
                assert (await apply(binding(refund_intent | {'payment_revision': revision - 1})))['state'] == 'denied'
            pending = await apply(decision)
            assert pending['state'] == 'pending'
            assert await apply(decision) == pending
            refund_recipient.assert_awaited_once_with(tx, decision, attempt)
            assert (await apply(binding(refund_intent | {'amount_minor': 900})))['state'] == 'denied'
            assert await movements.dispute_held(tx, order)
            assert not await tx.fetchval(
                'SELECT 1 FROM l13_dispute_hold_receipts WHERE operation_id=$1', decision.financial_operation_id,
            )
            refund = Movement.model_validate_json(await tx.fetchval(
                "SELECT request FROM l13_money_operations WHERE order_id=$1 AND kind='refund'", order,
            ))
            assert pending['refund_operation_id'] == str(refund.operation_id)
            assert refund.original_payment_attempt_id == attempt
            assert (str(refund.source_id), refund.source_revision) == (return_id, 2)
            assert not await tx.fetchval(
                'SELECT 1 FROM l24_refund_bindings WHERE operation_id=$1', refund.operation_id,
            )
            worker = getmodule(modules['L24.refunds'].load('dispatch.py:dispatch'))
            monkeypatch.setattr(worker, 'sign', Mock(side_effect=ConnectionError))
            async with asyncpg.create_pool(database_url, min_size=1, max_size=1) as pool:
                await worker.dispatch(pool)
                assert await tx.fetchval(
                    'SELECT attempts FROM l24_refund_delivery WHERE operation_id=$1', refund.operation_id,
                ) == 1
                assert await apply(decision) == pending
                assert await movements.dispute_held(tx, order)
                assert not await tx.fetchval(
                    'SELECT 1 FROM l13_journal_postings WHERE movement_id=$1', refund.operation_id,
                )
                await tx.execute(
                    'UPDATE l24_refund_delivery SET next_attempt_at=clock_timestamp() WHERE operation_id=$1',
                    refund.operation_id,
                )
                sign_retry = Mock(wraps=sign)
                monkeypatch.setattr(worker, 'sign', sign_retry)
                await worker.dispatch(pool)
                await worker.dispatch(pool)
            sign_retry.assert_called_once()
            refund_raw, = sign_retry.call_args.args
            async with tx.transaction():
                assert (await settle(tx, refund_raw, sign(refund_raw)))['state'] == 'confirmed'
            assert await tx.fetchval(
                'SELECT count(*) FROM l13_money_callbacks WHERE operation_id=$1', refund.operation_id,
            ) == 1
            assert await apply(decision) == pending | {'state': 'confirmed'}
            assert not await movements.dispute_held(tx, order)
            assert await tx.fetchval(
                'SELECT resolves_operation_id FROM l13_dispute_hold_receipts WHERE operation_id=$1',
                decision.financial_operation_id,
            ) == opening.financial_operation_id
            entries = await tx.fetch('SELECT account,amount_minor FROM l13_journal_entries WHERE group_id=$1',
                                     refund.operation_id)
            assert dict(map(tuple, entries)) == {'buyer_held': 1030, 'simulated_clearing': -1000, 'fee_income': -30}
            return

        callback = MovementCallback(event_id=uuid4(), request=movement, outcome=original_outcome, sequence=1)
        raw = callback.model_dump_json().encode()
        signature = sign(raw)
        async with tx.transaction():
            assert (await settle(tx, raw, signature))['state'] == 'pending'
        if original_outcome == 'declined':
            deadline.return_value = None
        await recover()
        if original_outcome == 'declined':
            deadline.assert_awaited_once()
            deadline.reset_mock()
        deadline.assert_not_awaited()
        assert not await tx.fetchval('SELECT 1 FROM l13_journal_postings WHERE movement_id=$1', movement.operation_id)

        revision = await tx.fetchval('SELECT revision+financial_revision FROM l08_orders WHERE id=$1', order)
        resolution = open_intent | dict(
            kind='release', actor_id=str(operator), operation_id='test-resolve', payment_revision=revision,
            financial_operation_id='dispute_test-resolve', hold_operation_id='dispute_test-open',
        )
        wrong_hold = binding(resolution | {'hold_operation_id': 'dispute_wrong'})
        assert (await apply(wrong_hold))['state'] == 'denied'
        assert (await apply(binding(resolution), AsyncMock(return_value=False)))['state'] == 'denied'
        assert (await apply(binding(resolution | {'recipient_id': str(uuid4())})))['state'] == 'denied'
        deadline.assert_not_awaited()

        resolved = {
            'binding_hash': binding(resolution).binding_hash, 'state': 'pending',
            'hold_state': 'resolved', 'release_operation_id': None,
        }
        assert await apply(binding(resolution)) == resolved
        assert not await movements.dispute_held(tx, order)
        assert not await tx.fetchval('SELECT 1 FROM l13_journal_postings WHERE movement_id=$1', movement.operation_id)
        assert await apply(binding(resolution)) == resolved
        assert (await apply(binding(resolution), AsyncMock(return_value=False)))['state'] == 'pending'
        assert await apply(opening) == expected
        deadline.return_value = datetime.now(timezone.utc) + timedelta(minutes=10)
        await recover()
        await recover()
        deadline.assert_awaited_once()
        assert await tx.fetchval(
            'SELECT state FROM l13_money_operations WHERE id=$1', movement.operation_id,
        ) == original_outcome
        payout = movement
        if original_outcome == 'declined':
            assert await apply(binding(resolution)) == resolved
            payout = movement.model_copy(update={'operation_id': uuid4()})
            async with tx.transaction():
                reserved = await movements.reserve(tx, payout, payout_authority, producer='trust')
            assert reserved['state'] == 'pending'
            assert await apply(binding(resolution)) == resolved
            replacement_callback = MovementCallback(event_id=uuid4(), request=payout, outcome='confirmed', sequence=1)
            replacement_raw = replacement_callback.model_dump_json().encode()
            async with tx.transaction():
                settled = await settle(tx, replacement_raw, sign(replacement_raw), reader=payout_authority)
            assert settled['state'] == 'confirmed'
            assert await tx.fetchval(
                'SELECT state FROM l13_money_operations WHERE id=$1', movement.operation_id,
            ) == 'declined'
            assert not await tx.fetchval('SELECT 1 FROM l13_journal_postings WHERE movement_id=$1', movement.operation_id)

        assert await apply(binding(resolution)) == {
            'binding_hash': binding(resolution).binding_hash, 'state': 'confirmed',
            'hold_state': 'resolved', 'release_operation_id': str(payout.operation_id),
        }
        entries = await tx.fetch('SELECT amount_minor FROM l13_journal_entries WHERE group_id=$1', payout.operation_id)
        assert sorted(row['amount_minor'] for row in entries) == [-950, -80, 1030]
    finally:
        await tx.close()


@pytest.mark.asyncio
async def test_release_replay_acknowledges_resolved_hold_and_reports_posted_payout(monkeypatch):
    from types import SimpleNamespace

    settings = Settings(service_name='orders', database_url='postgresql://unused/unused')
    module = next(module for module in discover(settings.modules_path) if module.id == 'L13.journal')
    acknowledge = module.load('dispute_routes.py:acknowledge')
    routes = getmodule(acknowledge)
    order_id, watch_id, buyer_id, seller_id, quote_id, release_id = (uuid4() for _ in range(6))
    order = dict(id=order_id, watch_id=watch_id, buyer_id=buyer_id, seller_id=seller_id,
                 organization_id=None, quote_id=quote_id)
    decision = SimpleNamespace(
        subject_id=str(order_id), watch_id=str(watch_id), buyer_id=str(buyer_id),
        seller_id=str(seller_id), organization_id=None, quote_id=str(quote_id),
        financial_operation_id='dispute_test-resolution', binding_hash='1' * 64, kind='release',
    )
    prior = dict(order_id=order_id, binding_hash=decision.binding_hash)
    tx = SimpleNamespace(execute=AsyncMock(), fetchrow=AsyncMock(side_effect=[prior, None] * 3))
    monkeypatch.setattr(routes, 'lock_order', AsyncMock(return_value=order))
    posted = AsyncMock(side_effect=[None, str(release_id)])
    monkeypatch.setattr(routes, 'confirmed_transfer', posted)
    source = AsyncMock(return_value=True)
    assert await acknowledge(tx, decision, source, 'test-dispute') == {
        'binding_hash': decision.binding_hash, 'state': 'pending',
        'hold_state': 'resolved', 'release_operation_id': None,
    }
    assert await acknowledge(tx, decision, source, 'test-dispute') == {
        'binding_hash': decision.binding_hash, 'state': 'confirmed',
        'hold_state': 'resolved', 'release_operation_id': str(release_id),
    }
    source.return_value = False
    assert await acknowledge(tx, decision, source, 'test-dispute') == {
        'binding_hash': decision.binding_hash, 'state': 'pending',
    }
    assert posted.await_count == 2
