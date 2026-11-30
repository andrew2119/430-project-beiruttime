from datetime import timedelta
from inspect import getmodule
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import asyncpg
import pytest
from bt_contracts.orders.journal.evidence_v1 import EvidenceSelection, OperationBinding
from bt_contracts.orders.journal.v2 import AcceptedMoney
from bt_contracts.orders.journal.v3 import Movement, MovementCallback
from bt_contracts.orders.payments import PaymentCallback
from bt_contracts.orders.payments.signatures import sign
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from bt_runtime.modules import discover
from service_app.recipients import refund_recipient, saved


async def release_deadline(tx, *args, **kwargs):
    return await tx.fetchval('SELECT clock_timestamp()') + timedelta(minutes=1)


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['failed_authentication', 'refund', 'job_fee', 'release'])
async def test_upgrade_does_not_infer_movement_origins_from_callback_results(database_access, monkeypatch, kind):
    settings = Settings(service_name='orders')
    modules = {module.id: module for module in discover(settings.modules_path)}
    payment = modules['L13.payments']
    journal = modules['L13.journal']
    settle = journal.load('movements.py:settle')
    collection_return = journal.load('reads.py:collection_return')
    if kind == 'release':
        monkeypatch.setattr(getmodule(settle), 'release_policy_deadline', AsyncMock(side_effect=release_deadline))
    verify_origins = journal.load('provenance.py:verify_origins')
    verify = payment.load('processor.py:verify')
    process = payment.load('processor.py:process_receipt')
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-checkout-origin-secret-fixture')
    watch, listing, seller, buyer, order, quote, attempt = (uuid4() for _ in range(7))
    job = kind == 'job_fee'
    money = AcceptedMoney(
        order_kind='service_job' if job else 'sale', currency='USD',
        price_minor=1000 if job else 971, buyer_fee_minor=0 if job else 29,
        seller_commission_minor=50 if job else 49, seller_net_minor=950 if job else 922,
        shipping_minor=0, tax_minor=0, payable_minor=1000,
        refundable_max_minor=1000 if job else 971,
        return_fee_minor=251 if kind == 'failed_authentication' else None,
    )
    callback = PaymentCallback(
        event_id=uuid4(), attempt_id=attempt, order_id=order, buyer_id=buyer,
        quote_id=quote, quote_revision=1, currency='USD', total_minor=1000,
        route='card', reference='SIM-' + str(attempt), outcome='confirmed', sequence=1,
    )
    method = uuid4()
    recipient = buyer if kind == 'refund' else seller
    destination = dict(id=method, owner_id=recipient, organization_id=None, revision=1,
                       route='card', reference='SIM-RECIPIENT-' + str(method))
    payment_binding = (
        {'destination': destination, 'original_payment_attempt_id': attempt} if kind == 'refund'
        else {'destination': destination, 'release_amounts': {
            'gross_minor': money.payable_minor, 'business_fee_minor': money.seller_commission_minor,
            'buyer_fee_minor': money.buyer_fee_minor, 'shipping_minor': 0, 'tax_minor': 0,
            'transfer_minor': money.seller_net_minor,
        }} if kind == 'release'
        else {'method': {'id': method, 'payer_id': seller, 'organization_id': None,
                         'route': 'card', 'reference': 'SIM-METHOD-' + str(method)}}
    )
    movement = Movement(
        operation_id=uuid4(), order_id=order, watch_id=watch, actor_id=seller,
        organization_id=None, expected_revision=1, quote_id=quote, quote_revision=1,
        source_id=uuid4(), source_revision=1, kind=kind,
        amount_minor={'job_fee': money.seller_commission_minor, 'release': money.payable_minor}.get(kind, 300),
        recipient_id=recipient, **payment_binding,
    )
    confirmation = uuid4()
    runtime = await asyncpg.connect(database_access.runtime_url)
    try:
        async with runtime.transaction():
            await runtime.execute(
                """INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode)
                   VALUES($1,$2,$3,1,'fixed')""", watch, listing, seller,
            )
            await runtime.execute(
                """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor,deadline,order_kind)
                   VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment','USD',1000,now()+interval '1 hour',$7)""",
                order, watch, listing, buyer, seller, quote, money.order_kind,
            )
            await runtime.execute(
                'INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)',
                order, uuid4(),
            )
            await runtime.execute(
                """INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,route,reference)
                   VALUES($1,$2,$3,$4,1,'USD',1000,'card',$5)""", attempt, order, buyer, quote, callback.reference,
            )
            target = SimpleNamespace(subject_id=order)
            with pytest.raises(PermissionError):
                await refund_recipient(runtime, target, attempt)
            for event, code in [(callback, 'confirmed'),
                                (callback.model_copy(update={'event_id': uuid4(), 'sequence': 2}), 'already_reconciled')]:
                raw = event.model_dump_json().encode()
                result = await process(runtime, verify(raw, sign(raw)), 'test-checkout-origin')
                assert result['code'] == code
            assert await refund_recipient(runtime, target, attempt) == saved(attempt, buyer, None, callback.route)
            with pytest.raises(PermissionError):
                await refund_recipient(runtime, target, uuid4())
            await runtime.execute(
                '''INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)
                   VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8)''',
                movement.operation_id, order, kind, movement.model_dump_json(), money.model_dump_json(),
                movement.amount_minor, money.seller_commission_minor, seller,
            )
        for sequence, outcome, event_id in [(1, 'pending', uuid4()), (2, 'confirmed', confirmation),
                                            (3, 'confirmed', uuid4())]:
            raw = MovementCallback(event_id=event_id, request=movement, outcome=outcome,
                                   sequence=sequence).model_dump_json().encode()
            async with runtime.transaction():
                result = await settle(runtime, raw, sign(raw), 'test-collection-origin')
            assert result['state'] == outcome
        revision = result['revision']
        assert await runtime.fetchval(
            'SELECT confirmation_event_id FROM l13_movement_origins WHERE operation_id=$1', movement.operation_id,
        ) == confirmation
        posting = await runtime.fetchval('SELECT id FROM l13_journal_groups WHERE attempt_id=$1', attempt)

        owner = await asyncpg.connect(database_access.owner_url)
        try:
            async with owner.transaction():
                # Reproduce the retained records and ledger just before the backfill.
                await owner.execute('TRUNCATE l13_payment_origins, l13_movement_origins')
                # For these kinds, retain only the terminal echo as confirmation evidence.
                if kind in {'failed_authentication', 'refund'}:
                    await owner.execute('ALTER TABLE l13_money_callbacks DISABLE TRIGGER l13_money_callback_immutable')
                    await owner.execute('DELETE FROM l13_money_callbacks WHERE event_id=$1', confirmation)
                    # Validate the deferred foreign key before altering the callback table.
                    await owner.execute('SET CONSTRAINTS l13_movement_origins_confirmation_event_id_fkey IMMEDIATE')
                    await owner.execute('ALTER TABLE l13_money_callbacks ENABLE TRIGGER l13_money_callback_immutable')
                await owner.execute(
                    'DELETE FROM migration_ledger WHERE step_id=$1',
                    'L13.payments/L13_0009_backfill_payment_origins.sql',
                )
                await owner.execute(
                    'DELETE FROM migration_ledger WHERE step_id=ANY($1::text[])',
                    ['L13.payments/L13_0010_backfill_collection_origins.sql',
                     'L13.payments/L13_0014_backfill_movement_origins.sql'],
                )
        finally:
            await owner.close()

        # Bind a new return to the exact historical operation and final revision.
        receipt = str(uuid4())
        body = json.dumps(dict(state='returned', receipt_id=receipt, collection_revision=revision,
                               collection_operation_id=str(movement.operation_id)))
        await runtime.execute(
            'INSERT INTO l24_custody_operations(operation_id,order_id,revision,request,result) VALUES($1,$2,2,$3,$4)',
            receipt, str(order), '{}', body,
        )
        await runtime.execute('INSERT INTO l24_custody_records(order_id,body) VALUES($1,$2)', str(order), body)
        await runtime.execute('INSERT INTO l24_custody_origins(operation_id) VALUES($1)', receipt)
        if kind == 'failed_authentication':
            found = await collection_return(runtime, order, movement.operation_id, revision)
            assert found['receipt_id'] == receipt
            assert await collection_return(runtime, order, movement.operation_id, revision - 1) is None
        selection = EvidenceSelection(
            order_id=order, order_revision=1, current_custody_operation_id=receipt, current_custody_revision=2,
            operations=(OperationBinding(operation_id=movement.operation_id, operation_revision=revision,
                                         custody_operation_id=receipt, custody_revision=2),),
        )
        assert not await verify_origins(runtime, selection, current_operation_id=receipt, current_receipt_revision=2)
        for _ in range(2):
            await db.migrate(database_access.owner_url)
            rows = await runtime.fetch('SELECT posting_id,confirmation_event_id FROM l13_payment_origins')
            assert [tuple(row) for row in rows] == [(posting, callback.event_id)]
            movement_origins = await runtime.fetch(
                'SELECT operation_id,operation_revision,confirmation_event_id FROM l13_movement_origins',
            )
            assert movement_origins == []
            assert not await verify_origins(runtime, selection, current_operation_id=receipt, current_receipt_revision=2)
        assert await runtime.fetchval(
            'SELECT count(*) FROM l13_journal_postings WHERE movement_id=$1', movement.operation_id,
        ) == 1
        assert await runtime.fetchval('SELECT count(*) FROM l13_journal_groups WHERE attempt_id=$1', attempt) == 1
    finally:
        await runtime.close()
