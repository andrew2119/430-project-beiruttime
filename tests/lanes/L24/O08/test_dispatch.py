import json
from contextlib import asynccontextmanager, nullcontext
from unittest.mock import AsyncMock, Mock
from datetime import datetime, timedelta, timezone

import pytest
from bt_contracts.orders.journal.v3 import Movement, MovementCallback
from bt_contracts.orders.payments.signatures import verify_payload

from refunds import dispatch
from .test_refunds import command, facts


@pytest.mark.asyncio
@pytest.mark.parametrize('previous_sequence', [0, 4])
async def test_dispatch_reuses_signed_original_refund_after_interruption(monkeypatch, previous_sequence):
    from types import SimpleNamespace
    from uuid import uuid4

    selected = command()
    buyer = facts().buyer_id
    recipient, attempt = uuid4(), uuid4()
    movement = Movement(
        operation_id=selected.operation_id, order_id=selected.subject_id, watch_id=selected.watch_id,
        actor_id=selected.actor_id, organization_id=selected.organization_id,
        expected_revision=selected.expected_revision, quote_id=selected.quote_id,
        quote_revision=selected.quote_revision, source_id=selected.basis_id,
        source_revision=selected.source_revision, kind='refund', amount_minor=selected.amount_minor,
        recipient_id=buyer, original_payment_attempt_id=attempt,
        destination={'id': recipient, 'owner_id': buyer, 'organization_id': None, 'revision': 1,
                     'route': 'card', 'reference': 'SIM-RECIPIENT-' + str(recipient)},
    )
    progress = {}
    confirmed = set()
    second = movement.model_copy(update={'operation_id': uuid4()})
    now = datetime.now(timezone.utc)
    restored = False

    async def fetch(sql):
        assert 'd.next_attempt_at<=clock_timestamp()' in sql
        assert 'm.sequence=0' not in sql
        return [{'request': value.model_dump_json(), 'sequence': previous_sequence} for value in (movement, second)
                if value.operation_id not in confirmed and (
                    value.operation_id not in progress or (
                        now >= progress[value.operation_id][1]
                    )
                )]

    async def write(sql, operation_id, attempts, review_id):
        progress[operation_id] = attempts, now + timedelta(seconds=300 if review_id else 5), review_id

    async def eligible(sql, operation_id, sequence):
        assert 'm.sequence=$2' in sql and sequence == previous_sequence
        attempts, _, review_id = progress.get(operation_id, (0, None, None))
        return {'id': operation_id, 'attempts': attempts, 'review_event_id': review_id}

    pool = SimpleNamespace(fetch=fetch)
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=True), fetchrow=eligible, execute=write,
                         transaction=nullcontext)
    callbacks = []

    @asynccontextmanager
    async def transaction(selected_pool):
        assert selected_pool is pool
        yield tx

    async def settle(tx, raw, signature, request_id):
        callback = verify_payload(raw, signature, MovementCallback)
        assert callback.outcome == 'confirmed' and callback.sequence == previous_sequence + 1
        assert request_id == str(callback.request.operation_id)
        callbacks.append((callback.request.operation_id, raw, signature))
        if callback.request == movement and not restored:
            raise TimeoutError
        confirmed.add(callback.request.operation_id)

    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-refund-dispatch-signing-secret')
    monkeypatch.setattr(dispatch, 'unit_of_work', transaction)
    monkeypatch.setattr(dispatch, 'lock_order', AsyncMock())
    monkeypatch.setattr(dispatch, 'settle', settle)
    review = AsyncMock()
    monkeypatch.setattr(dispatch, 'mark_reconciliation', review)

    for _ in range(4):
        await dispatch.dispatch(pool)
        now += timedelta(seconds=5)

    originals = [entry for entry in callbacks if entry[0] == movement.operation_id]
    assert len(originals) == 3 and len(set(originals)) == 1
    assert callbacks[1][0] == second.operation_id
    assert confirmed == {second.operation_id}
    review.assert_awaited_once()
    assert review.await_args.args[1]['id'] == movement.operation_id
    assert progress[movement.operation_id][2] == review.await_args.args[2]

    now += timedelta(minutes=5)
    await dispatch.dispatch(pool)
    review.assert_awaited_once()
    restored = True
    now += timedelta(minutes=5)
    await dispatch.dispatch(pool)
    assert confirmed == {movement.operation_id, second.operation_id}
    assert [entry for entry in callbacks if entry[0] == movement.operation_id] == [originals[0]] * 5


def test_exhausted_delivery_reports_pending_reconciliation():
    from refunds.journal import project

    original = command().model_dump(mode='json')
    row = dict(state='pending', revision=1, next_review_at=datetime.now(timezone.utc), delivery_review=True)
    result = project(original, row)
    assert str(result.operation_id) == original['operation_id']
    assert result.state == 'pending'
    assert result.pending_reason == 'reconciliation'
    assert result.amount_minor == original['amount_minor']


@pytest.mark.asyncio
@pytest.mark.parametrize('independent_review', [False, True])
async def test_confirmed_delivery_clears_only_its_review(database_url, monkeypatch, independent_review):
    from inspect import getmodule
    from uuid import uuid4

    import asyncpg
    from bt_contracts.orders.payments.signatures import sign
    from bt_contracts.orders.payments import PaymentCallback
    from bt_runtime.app.settings import Settings
    from bt_runtime.modules import discover

    settings = Settings(service_name='orders', database_url=database_url)
    modules = {module.id: module for module in discover(settings.modules_path)}
    worker = getmodule(modules['L24.refunds'].load('dispatch.py:deliver'))
    readiness = getmodule(worker.settle).financial_readiness
    process = modules['L13.payments'].load('processor.py:process')
    verify = modules['L13.payments'].load('processor.py:verify')
    order, watch, listing, buyer, seller, quote, destination, other, operator = (uuid4() for _ in range(9))
    movement = Movement(
        operation_id=uuid4(), order_id=order, watch_id=watch, actor_id=buyer, organization_id=None,
        expected_revision=1, quote_id=quote, quote_revision=1, source_id=uuid4(), source_revision=1,
        kind='refund', amount_minor=500, recipient_id=buyer, original_payment_attempt_id=uuid4(),
        destination={'id': destination, 'owner_id': buyer, 'organization_id': None, 'revision': 1,
                     'route': 'card', 'reference': 'SIM-RECIPIENT-' + str(destination)},
    )
    money = {
        'order_kind': 'sale', 'currency': 'USD', 'price_minor': 1000, 'buyer_fee_minor': 50,
        'seller_commission_minor': 50, 'seller_net_minor': 950, 'shipping_minor': 0, 'tax_minor': 0,
        'payable_minor': 1050, 'return_fee_minor': 0, 'refundable_max_minor': 1000,
    }
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-refund-delivery-secret-fixture')
    monkeypatch.setattr(worker, 'sign', Mock(side_effect=ConnectionError))
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=1)
    try:
        async with pool.acquire() as tx, tx.transaction():
            await tx.execute(
                """INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode)
                   VALUES($1,$2,$3,1,'fixed')""", watch, listing, seller,
            )
            await tx.execute(
                """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor,deadline)
                   VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment','USD',1050,now()+interval '1 hour')""",
                order, watch, listing, buyer, seller, quote,
            )
            await tx.execute(
                'INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)',
                order, operator,
            )
            attempt = movement.original_payment_attempt_id
            payment = PaymentCallback(event_id=uuid4(), attempt_id=attempt, order_id=order, buyer_id=buyer,
                               quote_id=quote, quote_revision=1, currency='USD', total_minor=1050,
                               route='card', reference='SIM-' + str(attempt), outcome='confirmed', sequence=1)
            await tx.execute(
                """INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,route,reference)
                   VALUES($1,$2,$3,$4,1,'USD',1050,'card',$5)""", attempt, order, buyer, quote, payment.reference,
            )
            raw = payment.model_dump_json().encode()
            result = await process(tx, verify(raw, sign(raw)), 'test-refund-payment')
            assert result['code'] == 'confirmed'
            await tx.execute(
                """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)
                   VALUES($1,$2,'refund',$3,$4,500,0,$5)""",
                movement.operation_id, order, movement.model_dump_json(), json.dumps(money), operator,
            )
            await tx.execute(
                "INSERT INTO l24_refund_bindings(operation_id,command) VALUES($1,'{}')", movement.operation_id,
            )
        for _ in range(3):
            await worker.dispatch(pool)
            await pool.execute(
                'UPDATE l24_refund_delivery SET next_attempt_at=clock_timestamp() WHERE operation_id=$1',
                movement.operation_id,
            )
        review = await pool.fetchval(
            'SELECT review_event_id FROM l24_refund_delivery WHERE operation_id=$1', movement.operation_id,
        )
        assert review is not None
        async with pool.acquire() as tx, tx.transaction():
            assert (await readiness(tx, order))['movement_status'] == 'reconciliation'
            if independent_review:
                row = await tx.fetchrow('SELECT * FROM l13_money_operations WHERE id=$1', movement.operation_id)
                await worker.mark_reconciliation(tx, row, other, 'test-independent-review')

        monkeypatch.setattr(worker, 'sign', sign)
        await worker.dispatch(pool)
        await worker.dispatch(pool)
        async with pool.acquire() as tx, tx.transaction():
            state = await readiness(tx, order)
            assert state['movement_status'] == ('reconciliation' if independent_review else 'refunded')
            assert state['reserved_minor'] == 0
            entries = await tx.fetch(
                'SELECT amount_minor FROM l13_journal_entries WHERE group_id=$1', movement.operation_id,
            )
            assert sorted(entry['amount_minor'] for entry in entries) == [-500, 500]
            callbacks = await tx.fetch(
                'SELECT result FROM l13_money_callbacks WHERE operation_id=$1', movement.operation_id,
            )
            callback, = callbacks
            confirmed = json.loads(callback['result'])
            assert confirmed['state'] == 'confirmed'
            assert confirmed['journal_group_id'] == str(movement.operation_id)
            assert confirmed['pending_reason'] == ('reconciliation_required' if independent_review else None)
            assert await tx.fetchval(
                'SELECT 1 FROM l13_money_reconciliations WHERE event_id=$1', review,
            ) == 1
            active = await tx.fetch(
                'SELECT event_id FROM l13_money_reconciliations_active WHERE order_id=$1', order,
            )
            assert [row['event_id'] for row in active] == ([other] if independent_review else [])
    finally:
        await pool.close()
