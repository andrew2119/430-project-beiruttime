"""Retain the exact intake once the signed fee and handoff both exist."""

import json
from types import SimpleNamespace
from uuid import uuid4

import asyncpg
import pytest
from bt_contracts.orders.journal.v2 import AcceptedMoney
from bt_contracts.orders.journal.v3 import Movement, MovementCallback
from bt_contracts.orders.payments import PaymentCallback
from bt_contracts.orders.payments.signatures import sign
from bt_contracts_core.errors import PublicError
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from bt_runtime.modules import discover


@pytest.fixture
def job_money():
    return AcceptedMoney(
        order_kind='service_job', currency='USD', price_minor=4000, buyer_fee_minor=0,
        seller_commission_minor=200, seller_net_minor=3800, shipping_minor=0, tax_minor=0,
        payable_minor=4000, refundable_max_minor=4000,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize('upgrade', [False, True])
async def test_job_fee_evidence_while_intake_is_current(database_access, monkeypatch, upgrade, job_money):
    settings = Settings(service_name='orders')
    modules = {module.id: module for module in discover(settings.modules_path)}
    journal, payment, custody = (modules[key] for key in ('L13.journal', 'L13.payments', 'L24.custody'))
    settle = journal.load('movements.py:settle')
    evidence = journal.load('reads.py:evidence')
    process = payment.load('processor.py:process_receipt')
    verify = payment.load('processor.py:verify')
    repository = custody.load('postgres.py:PostgresCustody')
    facts_type = custody.load('domain.py:Facts')
    context_type = custody.load('domain.py:Context')
    proof_digest = custody.load('domain.py:proof_digest')
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-current-intake-secret-fixture')
    watch, listing, seller, buyer, order, quote, method, organization, job, attempt = (uuid4() for _ in range(10))
    checkout = PaymentCallback(
        event_id=uuid4(), attempt_id=attempt, order_id=order, buyer_id=buyer, quote_id=quote, quote_revision=1,
        currency='USD', total_minor=job_money.payable_minor, route='card', reference='SIM-' + str(attempt), outcome='confirmed', sequence=1,
    )
    movement = Movement(
        operation_id=uuid4(), order_id=order, watch_id=watch, actor_id=seller, organization_id=None,
        expected_revision=1, quote_id=quote, quote_revision=1, source_id=job, source_revision=7,
        kind='job_fee', amount_minor=200, recipient_id=seller,
        method={'id': method, 'payer_id': seller, 'organization_id': None,
                'route': 'card', 'reference': 'SIM-METHOD-' + str(method)},
    )
    pool = await asyncpg.create_pool(database_access.runtime_url, min_size=1, max_size=1)
    try:
        async with pool.acquire() as tx, tx.transaction():
            await tx.execute(
                "INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode) VALUES($1,$2,$3,1,'fixed')",
                watch, listing, seller,
            )
            await tx.execute(
                """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor,
                                          deadline,organization_id,order_kind)
                   VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment','USD',$7,now()+interval '1 hour',$8,'service_job')""",
                order, watch, listing, buyer, seller, quote, job_money.payable_minor, organization,
            )
            await tx.execute(
                """INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)
                   VALUES($1,$2,1,1,'dealer',$3::jsonb)""",
                order, quote, json.dumps(job_money.model_dump() | {'policy_revision': 1}),
            )
            await tx.execute(
                """INSERT INTO l21_brand_jobs(id,order_id,watch_id,quote_id,quote_revision,assignee_id,source_revision,binding)
                   VALUES($1,$2,$3,$4,1,$5,7,jsonb_build_object('organization_id',$6::text))""",
                job, order, watch, quote, str(seller), str(organization),
            )
            await tx.execute(
                'INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)',
                order, uuid4(),
            )
            await tx.execute(
                """INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,route,reference)
                   VALUES($1,$2,$3,$4,1,'USD',$5,'card',$6)""",
                attempt, order, buyer, quote, checkout.total_minor, checkout.reference,
            )
            raw = checkout.model_dump_json().encode()
            assert (await process(tx, verify(raw, sign(raw)), 'test-current-intake'))['code'] == 'confirmed'
            await tx.execute(
                """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)
                   VALUES($1,$2,'job_fee',$3::jsonb,$4::jsonb,200,200,$5)""",
                movement.operation_id, order, movement.model_dump_json(), job_money.model_dump_json(), seller,
            )
            raw = MovementCallback(event_id=uuid4(), request=movement, outcome='confirmed',
                                   sequence=1).model_dump_json().encode()
            assert (await settle(tx, raw, sign(raw)))['state'] == 'confirmed'
            received_at = await tx.fetchval('SELECT clock_timestamp()')

        operation = 'test-current-intake'
        proof = dict(watch_id=str(watch), recipient='test-job-intake', condition='accepted', accessories=[],
                     location='test-workshop', address='test-workshop', received_at=received_at.isoformat(),
                     signed_handoff=True, source='approved_proof')
        command = dict(
            schema_version='custody.v1', operation_id=operation, subject_id=str(order), watch_id=str(watch),
            actor_id=str(seller), organization_id=str(organization), expected_revision=0, source_revision=1,
            quote_id=str(quote), quote_revision=1, policy_revision=1, watch_revision=1, action='job_intake', proof=proof,
        )

        async def current(tx, context, order_id):
            custodian = str(seller) if context.actor_id == str(seller) else proof['recipient']
            return facts_type(
                order_id, str(watch), 1, 1, str(quote), 1, 1, 'job', str(buyer), str(seller), custodian,
                (str(buyer),), (), 'accepted', 'test-workshop', 'test-operator', permitted_actions=('job_intake',),
                job_organization_id=str(organization), intake_recipient=proof['recipient'],
                approved_proof_operation=operation, approved_proof_digest=proof_digest(proof),
            )

        result = await repository(pool, current).execute(context_type(str(seller), str(organization)), command)
        assert result['state'] == 'job_received'
        revision = await pool.fetchval('SELECT revision+financial_revision FROM l08_orders WHERE id=$1', order)
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool, custody_current_reader=current)))
        actor = SimpleNamespace(actor=SimpleNamespace(subject_id=buyer, organization_id=None))
        evidence_args = (order, request, [movement.operation_id], revision, actor)
        if upgrade:
            # Restore the exact current snapshot that the earlier write produced.
            old = {key: value for key, value in result.items()
                   if key not in {'job_id', 'job_assignee_id', 'job_source_revision'}}
            await pool.execute('UPDATE l24_custody_records SET body=$1 WHERE order_id=$2', json.dumps(old), str(order))
            with pytest.raises(PublicError, match='operation_provenance_unverified'):
                await evidence(*evidence_args, expected_custody_revision=1)
            owner = await asyncpg.connect(database_access.owner_url)
            try:
                await owner.execute('DELETE FROM migration_ledger WHERE step_id=$1',
                                    'L24.custody/L24_0005_finalize_current_job_intake.sql')
            finally:
                await owner.close()
            await db.migrate(database_access.owner_url)

        response = await evidence(*evidence_args, expected_custody_revision=1)
        assert response.status_code == 200
        body = json.loads(response.body)
        assert body['connected'] is True
        for section in ('receipts', 'journal', 'custody'):
            entry, = body[section]
            assert entry['operation_id'] == str(movement.operation_id)
            assert entry['custody_reference'] == operation
            assert entry['receipt_revision'] == 1
        assert body['journal'][0]['effect_count'] == 1
        assert body['custody'][0]['current_receipt_reference'] == operation
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('timing', ['fee_first', 'intake_first', 'migration'])
async def test_job_fee_retains_only_the_exact_intake(database_access, monkeypatch, timing, job_money):
    settings = Settings(service_name='orders')
    journal = next(module for module in discover(settings.modules_path) if module.id == 'L13.journal')
    settle = journal.load('movements.py:settle')
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET', 'test-job-fee-custody-secret-fixture')
    watch, listing, seller, buyer, order, quote, method = (uuid4() for _ in range(7))
    movement = Movement(
        operation_id=uuid4(), order_id=order, watch_id=watch, actor_id=seller,
        organization_id=None, expected_revision=1, quote_id=quote, quote_revision=1,
        source_id=uuid4(), source_revision=7, kind='job_fee', amount_minor=200,
        recipient_id=seller, method={'id': method, 'payer_id': seller, 'organization_id': None,
                                     'route': 'card', 'reference': 'SIM-METHOD-' + str(method)},
    )
    if timing == 'migration':
        owner = await asyncpg.connect(database_access.owner_url)
        try:
            await owner.execute("""
                DROP TRIGGER l24_job_fee_confirmation ON l13_movement_origins;
                DROP TRIGGER l24_job_fee_intake ON l24_custody_origins;
                DROP FUNCTION l24_bind_job_fee_on_confirmation(), l24_bind_job_fee_on_intake();
                DROP FUNCTION l24_bind_job_fee_receipt(uuid);
                DROP TABLE l24_job_fee_receipts;
                DELETE FROM migration_ledger WHERE step_id='L24.custody/L24_0004_job_fee_receipts.sql';
            """)
        finally:
            await owner.close()

    runtime = await asyncpg.connect(database_access.runtime_url)
    try:
        await runtime.execute(
            "INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode) VALUES($1,$2,$3,1,'fixed')",
            watch, listing, seller,
        )
        await runtime.execute(
            """INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,quote_id,state,currency,total_minor,deadline,order_kind)
               VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment','USD',$7,now()+interval '1 hour','service_job')""",
            order, watch, listing, buyer, seller, quote, job_money.payable_minor,
        )
        await runtime.execute(
            """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,next_actor)
               VALUES($1,$2,'job_fee',$3::jsonb,$4::jsonb,200,200,$5)""",
            movement.operation_id, order, movement.model_dump_json(), job_money.model_dump_json(), seller,
        )

        async def confirm():
            raw = MovementCallback(event_id=uuid4(), request=movement, outcome='confirmed',
                                   sequence=1).model_dump_json().encode()
            async with runtime.transaction():
                assert (await settle(runtime, raw, sign(raw)))['state'] == 'confirmed'

        async def handoff(action, revision, quote_revision, state):
            receipt_id = str(uuid4())
            result = dict(operation_id=receipt_id, receipt_id=receipt_id, job_intake_receipt_id=receipt_id,
                          revision=revision, state=state, held=False, watch_id=str(watch), quote_id=str(quote),
                          quote_revision=quote_revision, from_actor=str(buyer), to_actor=str(seller),
                          custodian=str(seller), last_receipt_at='2026-11-01T12:00:00+00:00')
            async with runtime.transaction():
                await runtime.execute(
                    """INSERT INTO l24_custody_operations(operation_id,order_id,revision,request,result)
                       VALUES($1,$2,$3,$4,$5)""",
                    receipt_id, str(order), revision, json.dumps({'action': action}), json.dumps(result),
                )
                await runtime.execute('INSERT INTO l24_custody_origins VALUES($1)', receipt_id)
            return receipt_id

        binding = 'SELECT custody_operation_id,custody_revision FROM l24_job_fee_receipts WHERE operation_id=$1'
        await handoff('job_intake', 1, 2, 'job_received')
        if timing == 'fee_first':
            await confirm()
            assert await runtime.fetchrow(binding, movement.operation_id) is None
        intake = await handoff('job_intake', 2, 1, 'job_received')
        if timing != 'fee_first':
            if timing == 'intake_first':
                assert await runtime.fetchrow(binding, movement.operation_id) is None
            await confirm()
        if timing == 'migration':
            await db.migrate(database_access.owner_url)
        assert tuple(await runtime.fetchrow(binding, movement.operation_id)) == (intake, 2)
        await handoff('buyer_receipt', 3, 1, 'received')
        assert tuple(await runtime.fetchrow(binding, movement.operation_id)) == (intake, 2)
        assert await runtime.fetchval(
            'SELECT count(*) FROM l13_journal_postings WHERE movement_id=$1', movement.operation_id,
        ) == 1
    finally:
        await runtime.close()
