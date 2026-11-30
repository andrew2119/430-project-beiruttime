import asyncio
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from bt_runtime.modules import discover
from service_app.carried_custody import initial_state
from service_app.source_policy import JobCustodyPolicy, job_facts

MODULES = Path(__file__).resolve().parents[2]/'modules'
NOW = datetime(2026,11,25,11,tzinfo=timezone.utc)


def load(module,target):
    return next(m for m in discover(MODULES) if m.id==module).load(target)


@pytest.mark.parametrize('kind',['outside_intake','platform_transfer','seller_base'])
def test_customization_native_handoff_starts_from_the_actual_custodian(kind):
    buyer,seller,brand,watch,quote,order,receiver,approver,qa = [uuid4() for _ in range(9)]
    policy = JobCustodyPolicy(source_revision=2,permitted_actions=['buyer_receipt','job_intake'],operator_id=approver,
        intake_recipient=receiver,recipients=[buyer],accessories=[],condition='Unworn',address='Agreed location',
        accepted_window_hours=168,quality_current_pass=True,quality_revision=2,quality_reviewer_id=qa,
        assessor_id=receiver,approver_id=approver)
    custody_type = load('L24.custody','domain.py:Facts')
    transition = load('L24.custody','domain.py:transition')
    CustodyError = load('L24.custody','domain.py:CustodyError')
    authorization = load('L24.custody','domain.py:JobAuthorization')
    digest = load('L24.custody','domain.py:proof_digest')
    locked = dict(order_id=order,watch_id=watch,watch_revision=5,quote_id=quote,quote_revision=3,
                  policy_revision=4,custody=None,buyer_id=buyer,seller_id=seller,organization_id=brand,work_held=False)
    custodian = {'outside_intake':receiver,'platform_transfer':buyer,'seller_base':seller}[kind]
    anchor = {'kind':kind,'custodian_id':str(custodian)}
    if kind=='outside_intake':
        anchor |= {'receipt_id':str(uuid4()),'receipt_revision':1,'received_at':(NOW-timedelta(hours=3)).isoformat()}
    facts = job_facts(locked,policy,custody_type,customization=anchor,return_mode='deliver')
    facts = replace(facts,paid_held=True,paid_held_at=(NOW-timedelta(hours=1)).isoformat())
    initial = initial_state(facts)
    assert initial['custodian']==str(custodian)
    assert initial['state']==('job_received' if kind=='outside_intake' else 'awaiting_prerequisites')
    assert initial['job_intake_receipt_id'] is None
    buyer_operation = str(uuid4())
    intake_operation = str(uuid4())
    proof = {'watch_id':str(watch),'recipient':str(buyer),'condition':'Unworn','accessories':[],
             'location':'Agreed location','address':'Agreed location','received_at':NOW.isoformat(),
             'signed_handoff':True,'source':'buyer_acknowledgement','return_mode':'deliver','return_address':'Agreed location'}
    handback = {'action':'buyer_receipt','actor_id':str(buyer),'operation_id':buyer_operation,'expected_revision':0,'proof':proof}
    staff_proof = {key:v for key,v in proof.items() if key not in ('return_mode','return_address')}
    staff_proof |= {'recipient':str(receiver),'source':'approved_proof'}
    intake = {'action':'job_intake','actor_id':str(receiver),'operation_id':intake_operation,
              'organization_id':str(brand),'expected_revision':0,'proof':staff_proof}
    verified_intake = replace(facts,approved_proof_operation=intake_operation,approved_proof_digest=digest(staff_proof),
                              job_authorization=authorization(str(uuid4()),str(receiver),1))
    if kind=='outside_intake':
        with pytest.raises(CustodyError,match='denied'):
            transition(intake,verified_intake,initial,NOW)
        final = transition(handback,facts,initial,NOW)
    else:
        with pytest.raises(CustodyError,match='denied'):
            transition(handback,facts,initial,NOW)
        arrived = transition(intake,verified_intake,initial,NOW)
        assert arrived['from_actor']==str(custodian) and arrived['to_actor']==str(receiver)
        assert 'customization_custody' not in arrived
        final = transition(handback | {'expected_revision':1},replace(facts,job_intake_receipt_id=intake_operation),
                           arrived,NOW,job_intake=arrived)
    assert final['state']=='received' and final['from_actor']==str(receiver) and final['to_actor']==str(buyer)


@pytest.mark.parametrize('anchor',['outside_intake','platform_transfer','seller_base',None])
@pytest.mark.parametrize('paid',[False,True])
def test_d24_uses_verified_c09_origin_and_owned_terms(monkeypatch,anchor,paid):
    inputs = load('L13.cancellations','native.py:inputs')
    scope = inputs.__globals__
    order,buyer,watch,seller = [uuid4() for _ in range(4)]
    record = {'id':order,'buyer_id':buyer,'seller_id':seller,'order_kind':'customization_job','revision':7}
    terms = {'recipient_id':str(buyer),'mode':'collect','address':'Verified brand'}
    local = {'custody':None,'watch_id':watch,'watch_revision':5,'work_held':False,'dispute_held':False,
        'active_release_operation_id':None,'refund_reserved_minor':0,'refunded_minor':0,'commitment_current':True,
        'money_reconciliation':False,'payment_operation_id':uuid4() if paid else None,'paid_held':paid}
    monkeypatch.setitem(scope,'locked_facts',AsyncMock(return_value=local))
    monkeypatch.setitem(scope,'custody_operation',AsyncMock(return_value=None))
    monkeypatch.setitem(scope,'return_instruction',AsyncMock(return_value=None))
    monkeypatch.setitem(scope,'incident_exception',AsyncMock(return_value=None))
    monkeypatch.setitem(scope,'current_terms',AsyncMock(side_effect=AssertionError('repair terms are not C09 terms')))
    custom = AsyncMock(return_value=({'terms':terms},{'kind':anchor}) if anchor else None)
    monkeypatch.setitem(scope,'customization_return',custom)
    tx = SimpleNamespace(fetch=AsyncMock(return_value=[{'state':'confirmed'}] if paid else []),
                         fetchval=AsyncMock(return_value=None),execute=AsyncMock())
    _,_,phase,reason,_,_ = asyncio.run(inputs(tx,record,None))
    if anchor=='outside_intake':
        assert phase is None and reason=='return_pending'
        apply = load('L13.cancellations','native.py:apply')
        command = SimpleNamespace(operation_id=uuid4())
        asyncio.run(apply(tx,record,command,SimpleNamespace()))
        write = tx.execute.await_args.args
        assert 'INSERT INTO l24_d24_return_instructions' in write[0] and write[1]==order and write[3:]==(7,buyer)
        operation,instruction = str(uuid4()),write[2]
        actual = {'state':'returned','receipt_id':operation,'revision':1,'held':False,'to_actor':str(buyer),
                  'approved_return_operation_id':str(instruction),'approved_return_revision':1,'watch_revision':5,
                  'proof':{'return_mode':'deliver','return_address':'Verified brand','address':'Verified brand'}}
        local['custody'] = actual
        scope['custody_operation'].return_value = actual
        scope['return_instruction'].return_value = {'instruction_id':instruction,'instruction_revision':1,'recipient_id':buyer}
        assert asyncio.run(inputs(tx,record,None))[2:4] == (None,'return_pending')
        actual['proof']['return_mode'] = 'collect'
        assert asyncio.run(inputs(tx,record,None))[2:4] == ('verified_return' if paid else 'unpaid',None)
    elif anchor:
        assert (phase,reason)==('paid_before_dispatch' if paid else 'unpaid',None)
    else:
        assert phase is None and reason=='source_review'
