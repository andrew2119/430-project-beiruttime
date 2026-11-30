import asyncio
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from bt_runtime.modules import discover
from bt_contracts_core.errors import PublicError

from service_app.auction_support_events import record
from service_app.carried_custody import initial_state
from service_app.assessment_return import fee_view


MODULES = Path(__file__).resolve().parents[2] / 'modules'


def load(module_id, reference):
    return next(module for module in discover(MODULES) if module.id == module_id).load(reference)


def test_carried_repair_has_no_buyer_handoff_and_later_receipt_names_previous_custodian():
    domain = load('L24.custody', 'domain.py:transition').__globals__
    ids = [str(uuid4()) for _ in range(8)]
    order, watch, quote, buyer, seller, assessor, technician, org = ids
    now = datetime(2026, 11, 25, 12, tzinfo=timezone.utc)
    carried = {'custodian_id':assessor,'assessment_incident_revision':0,'received_at':(now-timedelta(hours=3)).isoformat()}
    authorization = domain['JobAuthorization']('job',assessor,5)
    facts = domain['Facts'](order,watch,6,3,quote,4,5,'job',buyer,seller,assessor,(assessor,technician),(),
        'accepted condition','accepted address','operator',paid_held_at=(now-timedelta(hours=1)).isoformat(),
        job_organization_id=org,intake_recipient=assessor,job_authorization=authorization,carried_custody=carried)
    physical = initial_state(facts)
    assert physical['custodian']==assessor and physical['receipt_id'] is None and 'from_actor' not in physical
    proof = {'watch_id':watch,'recipient':assessor,'condition':'accepted condition','accessories':[],
             'location':'workbench','address':'accepted address','received_at':now.isoformat(),
             'signed_handoff':True,'source':'approved_proof'}
    command = {'operation_id':'handoff','expected_revision':0,'action':'job_intake','proof':proof,
               'actor_id':assessor,'organization_id':org}
    facts = replace(facts,approved_proof_operation='handoff',approved_proof_digest=domain['proof_digest'](proof))
    with pytest.raises(domain['CustodyError']) as caught:
        domain['transition'](command,facts,physical,now)
    assert caught.value.code=='denied'
    proof = proof | {'recipient':technician}
    facts = replace(facts,intake_recipient=technician,job_authorization=domain['JobAuthorization']('job',technician,5),
                    approved_proof_digest=domain['proof_digest'](proof))
    result = domain['transition'](command | {'proof':proof,'actor_id':technician},facts,physical,now)
    assert (result['from_actor'],result['to_actor'])==(assessor,technician)
    assert 'carried_custody' not in result and result['receipt_id']=='handoff'


@pytest.mark.parametrize('phase,transferred,returned,incident,attempts,posted', [
    ('unpaid', False, False, None, [], None),
    (None, False, False, None, ['held'], None),
    ('paid_before_dispatch', False, False, None, ['confirmed'], 'paid'),
    (None, True, False, None, ['confirmed'], 'paid'),
    ('verified_return', True, True, None, ['confirmed'], 'paid'),
    ('resolved_incident', True, False, 'original-incident', ['confirmed'], 'paid'),
])
def test_d24_does_not_replace_missing_payment_or_return_proof(phase,transferred,returned,incident,attempts,posted):
    classify = load('L13.cancellations','native.py:classify')
    local = {'money_reconciliation':False,'work_held':False,'dispute_held':False,'active_release_operation_id':None,
             'refund_reserved_minor':0,'refunded_minor':0,'commitment_current':True,
             'payment_operation_id':posted,'paid_held':bool(posted)}
    assert classify(local,attempts,transferred=transferred,verified_return=returned,resolved_incident=incident,
                    authorized_job=False,assessment=False,repair=False)[0]==phase


@pytest.mark.parametrize('unknown, previous, sent', [(True, None, True),(True, True, False),(False, True, True),(False,None,False)])
def test_auction_transition_uses_the_order_not_an_individual_attempt(unknown,previous,sent):
    order, auction, buyer, watch, listing = [uuid4() for _ in range(5)]
    current = {'payment_unknown':unknown,'revision':10,'auction_id':str(auction),'buyer_id':buyer,'watch_id':watch,'listing_id':listing}
    original = None if previous is None else {'payment_unknown':previous,'financial_revision':9}
    tx = SimpleNamespace(fetchrow=AsyncMock(side_effect=[current,original]),execute=AsyncMock())
    asyncio.run(record(tx,{'id':order,'order_kind':'sale'}))
    assert bool(tx.execute.await_count)==sent
    if sent:
        assert tx.execute.await_args.args[3:5]==(10,unknown)


@pytest.mark.parametrize('review,posting,settlement,expected', [(True,None,None,'reconciliation_required'),
    (False,None,None,'outstanding'),(False,'paid',None,'collected_held'),(False,'paid','confirmed','settled')])
def test_returned_assessment_fee_has_its_own_state(review,posting,settlement,expected):
    order, operator = [uuid4() for _ in range(2)]
    row = {'fee_minor':4000,'posting_id':posting,'review':review,'uncertain':False,'settlement_state':settlement,
        'assessment_order_id':order,'recovery_operator_id':operator,'release_operation_id':None,
        'next_review_at':datetime(2026,11,26,tzinfo=timezone.utc)}
    actual = fee_view(row)
    assert actual['state']==expected and actual['fee_minor']==4000 and actual['assessment_order_id']==str(order)


@pytest.mark.parametrize('carried,handed_back,held,ok', [(False,False,False,True),(True,False,False,True),
    (True,True,False,False),(False,False,True,False)])
def test_finish_fence_checks_real_assessment_and_carried_watch(monkeypatch,carried,handed_back,held,ok):
    verify = load('L24.service-work','intake.py:finish_custody')
    port = verify.__globals__
    order, successor, receipt, buyer, watch, org, assessor = [uuid4() for _ in range(7)]
    binding = port['FinishCustodyBinding'](assessment_order_id=order,assessment_receipt_id=receipt,
        assessment_receipt_revision=2,assessment_watch_revision=4,assessment_incident_revision=0,
        watch_id=watch,buyer_id=buyer,organization_id=org)
    predecessor = {'id':order,'watch_id':watch,'buyer_id':buyer,'commitment_successor_id':successor if carried else None,
                   'buyer_returned_at': datetime.now(timezone.utc) if handed_back else None}
    latest = {'id':successor,'watch_id':watch,'buyer_id':buyer,'buyer_returned_at':None}
    monkeypatch.setitem(port,'local_order',AsyncMock(side_effect=[predecessor,latest]))
    monkeypatch.setitem(port,'lock_watch',AsyncMock(return_value={'status':'reserved','source_id':successor if carried else order,
                                                                 'revision':5 if carried else 4}))
    monkeypatch.setitem(port,'physical_receipt',AsyncMock(return_value={'receipt_id':receipt,'receipt_revision':2,
                                                                      'watch_revision':4,'incident_revision':0}))
    monkeypatch.setitem(port,'carried_custody',AsyncMock(return_value={'assessment_receipt_id':str(receipt),'custodian_id':str(assessor)}))
    monkeypatch.setitem(port,'active_hold',AsyncMock(return_value=held))
    monkeypatch.setitem(port,'dispute_held',AsyncMock(return_value=False))
    tx = SimpleNamespace(fetchval=AsyncMock(return_value=None))
    if ok:
        assert asyncio.run(verify(tx,binding)) is None
    else:
        with pytest.raises(PublicError) as result:
            asyncio.run(verify(tx,binding))
        assert result.value.status==409


@pytest.mark.parametrize('unrelated,approved', [(False,True),(True,False)])
def test_reviewed_refund_recovers_through_its_own_delivery_review(monkeypatch,unrelated,approved):
    settle = load('L13.journal','movements.py:settle')
    native = settle.__globals__
    order,actor,operation,event = [uuid4() for _ in range(4)]
    request = SimpleNamespace(order_id=order,operation_id=operation,actor_id=actor,kind='refund',amount_minor=500)
    callback = SimpleNamespace(event_id=event,request=request,outcome='confirmed',sequence=1,model_dump_json=lambda:'callback')
    reserved = {'id':operation,'state':'pending','sequence':0}
    posted = reserved | {'state':'confirmed','sequence':1}
    monkeypatch.setitem(native,'verify_payload',lambda *args:callback)
    monkeypatch.setitem(native,'lock_order',AsyncMock(return_value={'id':order,'order_kind':'sale'}))
    monkeypatch.setitem(native,'original',AsyncMock(return_value=reserved))
    monkeypatch.setitem(native,'unrelated_refund_reconciliation',AsyncMock(return_value=unrelated))
    authority = AsyncMock(return_value=(SimpleNamespace(responsible_actor_id=actor,permitted_refund_minor=500,
                                                         valid_until='fenced'),None))
    advance = AsyncMock(return_value=posted)
    monkeypatch.setitem(native,'authority',authority)
    monkeypatch.setitem(native,'advance',advance)
    monkeypatch.setitem(native,'result',lambda row:{'state':row['state']})
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=None),fetchval=AsyncMock(side_effect=[True,'dispute',False,False]),
                         execute=AsyncMock())
    if approved:
        assert asyncio.run(settle(tx,b'body','signature',reader=object()))=={'state':'confirmed'}
        advance.assert_awaited_once_with(tx,reserved,callback,'money-result',policy_deadline='fenced')
        authority.assert_awaited_once()
    else:
        with pytest.raises(PublicError) as caught:
            asyncio.run(settle(tx,b'body','signature',reader=object()))
        assert caught.value.status==503
        authority.assert_not_awaited()
        advance.assert_not_awaited()
