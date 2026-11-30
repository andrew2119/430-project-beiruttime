import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import asyncpg
import pytest
from bt_contracts.orders.journal.v3 import VerifiedPayoutRecipient
from bt_contracts.orders.payments import PaymentCallback, StartPayment
from bt_contracts_core.errors import PublicError
from pydantic_core import to_jsonable_python
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import discover

from service_app import assessment_return, current_sources
from service_app.orders_kernel import lock_order


MODULES = Path(__file__).resolve().parents[1]


def load(module_id, target):
    return next(module for module in discover(MODULES) if module.id == module_id).load(target)


async def returned_assessment(tx, *, case):
    now = datetime.now(timezone.utc)
    order, buyer, seller, organization, watch, listing, offer, accepted, request, receipt, handback, instruction, operator = (
        uuid4() for _ in range(13)
    )
    accepted_fee = assessment_return.AssessmentOffer(state='accepted', operation_id=accepted, request_id=request,
        request_revision=2, buyer_id=buyer, organization_id=organization, offer_id=offer, offer_revision=3,
        policy_revision=4, amount_minor=2000, currency='USD', decided_at=now-timedelta(days=2))
    snapshot = {'order_kind':'service_job', 'currency':'USD', 'price_minor':2000, 'buyer_fee_minor':0,
        'seller_commission_minor':100, 'seller_net_minor':1900, 'shipping_minor':0, 'tax_minor':0,
        'payable_minor':2000, 'refundable_max_minor':2000, 'policy_revision':4,
        'assessment_fee_acceptance':accepted_fee.model_dump(mode='json')}
    command = {'fee_acceptance_operation_id':str(uuid4() if case=='wrong_acceptance' else accepted),
        'request_id':str(request), 'request_revision':3 if case=='wrong_request' else 2,
        'organization_id':str(organization), 'watch_id':str(watch), 'quote_id':str(offer), 'quote_revision':3}
    await tx.execute('''INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode,status)
        VALUES($1,$2,$3,$4,1,'fixed','buyer_owned')''', watch, listing, seller, organization)
    await tx.execute('''INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,organization_id,quote_id,state,
        currency,total_minor,deadline,buyer_returned_at,order_kind) VALUES($1,$2,$3,$4,$5,$6,$7,'payment_unknown',
        'USD',2000,$8,$9,'service_job')''', order,watch,listing,buyer,seller,organization,offer,
        now-timedelta(days=1),now-timedelta(hours=1))
    await tx.execute('INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot) '
        "VALUES($1,$2,3,1,'brand',$3::jsonb)",order,offer,json.dumps(snapshot))
    await tx.execute('INSERT INTO l24_maintenance_assessments VALUES($1,$2,$3,$4,$5,1,$6::jsonb)',
        order,uuid4(),request,command['request_revision'],organization,json.dumps(command))
    await tx.execute('INSERT INTO l24_maintenance_assessment_receipts VALUES($1,$2,$3,2,1,0,$4,\'{}\')',
        receipt,order,uuid4(),now-timedelta(days=1))
    await tx.execute('INSERT INTO l24_unrepaired_returns VALUES($1,NULL,$2,1,\'repair_quote\',\'{}\')',order,instruction)
    observation = {'kind':'unrepaired_handback','operation_id':str(handback),'order_id':str(order),
        'request_id':str(request),'request_revision':3 if case in ('wrong_request','wrong_handback_request') else 2,
        'watch_id':str(watch),'buyer_id':str(buyer),'organization_id':str(organization)}
    await tx.execute('''INSERT INTO l24_assessment_handoffs VALUES($1,$2,$3,$4,$5,1,$6,$7::jsonb,$8::jsonb)''',
        order,receipt,handback,buyer,instruction,now-timedelta(hours=1),
        json.dumps(observation | {'original_receipt_id':str(receipt)}),json.dumps(observation))
    await tx.execute('INSERT INTO l24_assessment_fee_closures(assessment_order_id,fee_minor,recovery_operator_id) '
        'VALUES($1,2000,$2)',order,operator)
    await tx.execute('INSERT INTO l13_payment_recovery_assignments VALUES($1,$2)',order,operator)
    await tx.execute("INSERT INTO l24_saved_assessment_payment_routes VALUES($1,'whish',$2)",buyer,order)
    return SimpleNamespace(order=order,buyer=buyer,organization=organization,operator=operator,offer=accepted_fee,handback=handback)


async def put_bad_origin(tx, subject, case):
    attempt, other, posting, event = [uuid4() for _ in range(4)]
    for attempt_id, state in ((other,'declined'),(attempt,'confirmed')):
        await tx.execute('''INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,
            total_minor,route,reference,state) VALUES($1,$2,$3,$4,3,'USD',2000,'whish',$5,$6)''',
            attempt_id,subject.order,subject.buyer,subject.offer.offer_id,'SIM-'+str(attempt_id),state)
    projected = load('L13.payments','processor.py:project')(await tx.fetchrow('SELECT * FROM l13_payment_attempts WHERE id=$1',attempt))
    if case=='wrong_callback_binding':
        projected['quote_revision']=4
    outcome = {'status':'succeeded','code':'confirmed','paid':True,'attempt':projected}
    if case=='unconfirmed_event':
        outcome.update(status='pending',code='reconciliation_required',paid=False)
    await tx.execute('INSERT INTO l13_journal_groups(id,order_id,attempt_id,currency,total_minor) VALUES($1,$2,$3,\'USD\',2000)',
        posting,subject.order,attempt)
    await tx.executemany('INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)',
        [(posting,'simulated_clearing',2000),(posting,'buyer_held',-2000)])
    await tx.execute("UPDATE l08_orders SET state='paid_held' WHERE id=$1",subject.order)
    await tx.execute('INSERT INTO l13_payment_callbacks(event_id,attempt_id,digest,outcome) VALUES($1,$2,$3,$4::jsonb)',
        event, other if case=='wrong_event_attempt' else attempt,'a'*64,json.dumps(outcome))
    if case!='missing_origin':
        await tx.execute('INSERT INTO l13_payment_origins(posting_id,confirmation_event_id) VALUES($1,$2)',posting,event)
    return attempt


@pytest.mark.asyncio
async def test_returned_assessment_without_opening_collects_and_settles_once(database_url, monkeypatch):
    monkeypatch.setenv('BT_SIMULATED_PAYMENT_SECRET','fixture-signing-secret-for-simulated-payment')
    pool = await asyncpg.create_pool(database_url,min_size=1,max_size=1)
    try:
        async with unit_of_work(pool) as tx:
            subject = await returned_assessment(tx,case=None)
            assert assessment_return.fee_view(await assessment_return.current_fee(tx,subject.order))['state']=='outstanding'
        source_receipts = []
        async def source(_tx, destination, method, binding):
            assert (destination,method)==('service-operations','assessment_fee_settlement')
            assert binding['accepted_offer']==subject.offer and str(binding['handback_id'])==str(subject.handback)
            source_receipts.append(to_jsonable_python(binding))
            return True
        destination = VerifiedPayoutRecipient(id=uuid4(),owner_id=subject.organization,organization_id=subject.organization,
            revision=1,route='whish',reference='synthetic_assessment_wallet')
        recipient = SimpleNamespace(payout_recipient=AsyncMock(return_value=destination),
            bind_transfer=AsyncMock(return_value=True),reserved_transfer_current=AsyncMock(return_value=True))
        wiring = current_sources.compose(SimpleNamespace,object(),SimpleNamespace(read=source),recipients=recipient)
        # Only the external fence responses are substituted; use the native custody, payment and release journals.
        monkeypatch.setattr(current_sources,'transaction_deadline',AsyncMock(side_effect=lambda _tx:
            datetime.now(timezone.utc)+timedelta(seconds=4)))
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool,money_policy_reader=wiring.money_policy_reader,
            release_current_provider=recipient)),state=SimpleNamespace(request_id='assessment-settlement'))
        buyer = SimpleNamespace(actor=SimpleNamespace(subject_id=subject.buyer,organization_id=None),roles=['buyer'])
        recoverer = SimpleNamespace(actor=SimpleNamespace(subject_id=subject.operator,organization_id=subject.organization))
        start = load('L13.payments','routes.py:start')
        settle = load('L24.owned-watch','assessment_fees.py:settlement')
        process = load('L13.payments','processor.py:process_receipt')
        payment = await start(subject.order,StartPayment(expected_revision=1,route='whish',quote_revision=3,
            total_minor=2000,currency='USD'),request,buyer,'outstanding-fee')
        attempt = payment['attempt']
        assert attempt['state']=='pending' and not payment['paid']
        fields = {key:attempt[key] for key in ('order_id','buyer_id','quote_id','quote_revision','reference','route','currency','total_minor')}
        pending = PaymentCallback(attempt_id=attempt['id'],event_id=uuid4(),outcome='pending',sequence=1,**fields)
        async with unit_of_work(pool) as tx:
            assert not (await process(tx,pending,'outstanding-fee-pending'))['paid']
            assert assessment_return.fee_view(await assessment_return.current_fee(tx,subject.order))['state']=='reconciliation_required'
        with pytest.raises(PublicError,match='^assessment_collection_required$'):
            await settle(subject.order,request,recoverer)
        assert not source_receipts
        callback = PaymentCallback(attempt_id=attempt['id'],event_id=uuid4(),outcome='confirmed',sequence=2,**fields)
        for _ in range(2):
            async with unit_of_work(pool) as tx:
                result = await process(tx,callback,'outstanding-fee-confirmed')
                assert result['paid'] and result['code']=='confirmed'
                fee = await assessment_return.current_fee(tx,subject.order)
                assert assessment_return.fee_view(fee)['state']=='collected_held'
                assert fee['confirmation_event_id']==callback.event_id
        async with unit_of_work(pool) as tx:
            order = await lock_order(tx,subject.order)
            with pytest.raises(PublicError,match='^assessment_fee_unavailable$'):
                await assessment_return.outstanding_attempt(tx,order,'whish')
        with monkeypatch.context() as held:
            held.setattr(current_sources,'active_hold',AsyncMock(return_value=True))
            with pytest.raises(PublicError,match='^money_permission_denied$'):
                await settle(subject.order,request,recoverer)
        assert not source_receipts
        for _ in range(2):
            result = await settle(subject.order,request,recoverer)
            assert result.status_code==200 and json.loads(result.body)['state']=='settled'
        assert source_receipts and all(b==source_receipts[0] for b in source_receipts)
        assert all(b['payment_operation_id']==str(callback.attempt_id) and b['posted_fee_minor']==2000 for b in source_receipts)
        assert source_receipts[0]['movement']['destination']==destination.model_dump(mode='json')
        assert source_receipts[0]['movement']['release_amounts']=={'gross_minor':2000,'business_fee_minor':100,
            'buyer_fee_minor':0,'shipping_minor':0,'tax_minor':0,'transfer_minor':1900}
        assert await pool.fetchval('SELECT count(*) FROM l13_payment_attempts WHERE order_id=$1',subject.order)==1
        assert await pool.fetchval('SELECT count(*) FROM l13_journal_groups WHERE order_id=$1',subject.order)==1
        assert await pool.fetchval("SELECT count(*) FROM l13_money_operations WHERE order_id=$1 AND state='confirmed'",subject.order)==1
        assert await pool.fetchval('SELECT count(*) FROM l13_journal_postings WHERE order_id=$1',subject.order)==2
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('case',['wrong_event_attempt','unconfirmed_event','wrong_callback_binding','missing_origin',
    'wrong_request','wrong_acceptance','wrong_handback_request'])
async def test_wrong_assessment_origin_or_request_cannot_settle(database_url,case):
    pool = await asyncpg.create_pool(database_url,min_size=1,max_size=1)
    try:
        async with unit_of_work(pool) as tx:
            subject = await returned_assessment(tx,case=case)
            money_fault = case in ('wrong_event_attempt','unconfirmed_event','wrong_callback_binding','missing_origin')
            order = await lock_order(tx,subject.order)
            if not money_fault:
                with pytest.raises(PublicError,match='^assessment_fee_unavailable$'):
                    await assessment_return.outstanding_attempt(tx,order,'whish')
            # Use the exact valid origin when testing independent request/handback mismatches.
            await put_bad_origin(tx,subject,case if money_fault else None)
            with pytest.raises(PublicError,match='^assessment_fee_unavailable$'):
                await assessment_return.outstanding_attempt(tx,order,'whish')
            fee = await assessment_return.current_fee(tx,subject.order)
            assert fee['posting_id'] is not None and (fee['confirmation_event_id'] is None)==money_fault
            assert assessment_return.fee_view(fee)['state']=='reconciliation_required'
            with pytest.raises(PermissionError):
                await assessment_return.returning_callback(tx,order,{'id':uuid4()})
            movement = SimpleNamespace(source_id=subject.handback,quote_id=subject.offer.offer_id,quote_revision=3,
                                       amount_minor=2000)
            port = SimpleNamespace(read=AsyncMock())
            with pytest.raises(PermissionError,match=('assessment_collection_changed' if money_fault else
                    'assessment_handback_unavailable' if case=='wrong_handback_request' else 'assessment_fee_scope_changed')):
                await assessment_return.settlement_proof(tx,order,movement,object(),fee,port)
            port.read.assert_not_awaited()
            assert not await tx.fetchval('SELECT 1 FROM l13_money_operations WHERE order_id=$1',subject.order)
    finally:
        await pool.close()
