import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4, uuid5

import pytest
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover
from pydantic import ValidationError

from service_app import assessment_return, current_sources, job_release_fence


MODULES = Path(__file__).resolve().parents[2] / 'modules'
NOW = datetime(2026,11,25,12,tzinfo=timezone.utc)


def load(module, name):
    return next(m for m in discover(MODULES) if m.id==module).load(name)


@pytest.mark.parametrize('version',[True,1.0,'1',0,2])
def test_auction_snapshot_accepts_only_integer_v1(version):
    shape = load('L24.service-work','auction_financial.py:Snapshot')
    auction,watch = uuid4(),uuid4()
    orders = [{'order_id':uuid4(),'auction_id':auction,'watch_id':watch} for _ in range(51)]
    assert len(shape(schema_version=1,orders=orders).orders)==51
    with pytest.raises(ValidationError):
        shape(schema_version=version,orders=orders)


def test_auction_bulk_rejects_answer_that_outlasts_the_end_to_end_budget(monkeypatch):
    snapshot = load('L24.service-work','auction_financial.py:snapshot')
    shape = snapshot.__globals__['Order']
    order = shape(order_id=uuid4(),auction_id=uuid4(),watch_id=uuid4())
    row = {'id':order.order_id,'auction_id':str(order.auction_id),'watch_id':order.watch_id,'revision':4,
           'state':'awaiting_payment','reconciling':False,'money_pending':False,'attempt_unconfirmed':False,
           'released':False,'posted':False,'unpaid_released':False}
    db = SimpleNamespace(fetch=AsyncMock(return_value=[row]))
    @asynccontextmanager
    async def acquire():
        yield db
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=SimpleNamespace(acquire=acquire))))
    now = iter((10.1,10.401))
    monkeypatch.setitem(snapshot.__globals__,'monotonic',lambda:next(now))
    with pytest.raises(PublicError) as failure:
        asyncio.run(snapshot(request,[order],timeout=.34,cutoff=10.4))
    assert failure.value.status==503
    assert db.fetch.await_count==1 and 'pending_movements AS' in db.fetch.await_args.args[0]


@pytest.mark.parametrize('seen_origin',[True,False])
def test_d24_does_not_price_a_linked_repair_until_carried_custody_is_returned(monkeypatch,seen_origin):
    check = load('L13.cancellations','native.py:inputs')
    subject,watch,buyer,seller,assessor,orig = [uuid4() for _ in range(6)]
    order = {'id':subject,'order_kind':'service_job','buyer_id':buyer,'seller_id':seller}
    local = {'custody':None,'watch_id':watch,'watch_revision':9,'payment_operation_id':uuid4(),'paid_held':True,
             'money_reconciliation':False,'work_held':False,'dispute_held':False,'active_release_operation_id':None,
             'refund_reserved_minor':0,'refunded_minor':0,'commitment_current':True}
    db = SimpleNamespace(fetch=AsyncMock(return_value=[{'state':'confirmed'}]),
                         fetchval=AsyncMock(side_effect=[None,1,1]))
    monkeypatch.setitem(check.__globals__,'locked_facts',AsyncMock(return_value=local))
    monkeypatch.setitem(check.__globals__,'return_instruction',AsyncMock(return_value=None))
    origin = {'assessment_receipt_id':str(orig),'custodian_id':str(assessor),'repair_watch_revision':9} if seen_origin else None
    carried = AsyncMock(return_value=origin)
    monkeypatch.setitem(check.__globals__,'carried_custody',carried)
    _,_,phase,reason,*_ = asyncio.run(check(db,order,None,priced_job=True))
    assert phase is None and reason==('return_pending' if seen_origin else 'source_review')
    carried.assert_awaited_once_with(db,subject,watch,9)


@pytest.mark.parametrize('exchanged', [(True,4),(True,True),(False,4)])
def test_assessment_fee_read_uses_the_named_service_operations_intake_scope(monkeypatch,exchanged):
    accepted = load('L24.owned-watch','assessment_fee_link.py:accepted')
    order,actor,org,receipt,watch = [uuid4() for _ in range(5)]
    scope = {'id':order,'organization_id':org,'watch_id':watch}
    accepted_fee = accepted.__globals__['AssessmentOffer'](state='accepted',operation_id=uuid4(),request_id=uuid4(),
        request_revision=2,buyer_id=uuid4(),organization_id=org,offer_id=uuid4(),offer_revision=4,policy_revision=2,
        amount_minor=3000,currency='USD',decided_at=NOW)
    monkeypatch.setitem(accepted.__globals__,'service',lambda _,svc: svc=='service-operations')
    monkeypatch.setitem(accepted.__globals__,'lock_order',AsyncMock(return_value=scope))
    monkeypatch.setitem(accepted.__globals__,'fee_scope',AsyncMock(return_value=(
        {'receipt_id':receipt,'received_by':actor},accepted_fee)))
    db = SimpleNamespace(fetchrow=AsyncMock(return_value=None),execute=AsyncMock())
    @asynccontextmanager
    async def uow(_):
        yield db
    monkeypatch.setitem(accepted.__globals__,'unit_of_work',uow)
    access, revision = exchanged
    authority = AsyncMock(return_value=SimpleNamespace(result={'allowed':access,'assignment_revision':revision},
                                                       held_until=NOW+timedelta(seconds=4)))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None,
        intake_authority=SimpleNamespace(transport=SimpleNamespace(request_fence=authority)))))
    if access is True and type(revision) is int:
        assert asyncio.run(accepted(request,actor,org,order,receipt)).status_code==200
    else:
        with pytest.raises(PublicError) as error:
            asyncio.run(accepted(request,actor,org,order,receipt))
        assert error.value.status==403
    assert authority.await_args.args[1:3]==('service-operations','/internal/v1/orders-authority')
    assert authority.await_args.kwargs=={'method':'orders_intake_access','receipt':True}
    assert authority.await_args.args[3]=={'actor_id':str(actor),'organization_id':str(org),'order_id':str(order),
        'watch_id':str(watch),'permission':'assess'}
    assert db.execute.await_count==int(access is True and type(revision) is int)


@pytest.mark.parametrize('change',[None,'unverified_origin','wrong_request','wrong_acceptance','wrong_handback_request'])
def test_assessment_settlement_attests_distinct_return_and_original_collection(monkeypatch,change):
    subject,buyer,org,operator,watch,offer,request,acceptance,attempt,posting,handback=[uuid4() for _ in range(11)]
    order = {'id':subject,'watch_id':watch,'buyer_id':buyer,'organization_id':org}
    movement = SimpleNamespace(source_id=handback,quote_id=offer,quote_revision=3,amount_minor=2000)
    money = object()
    accepted = assessment_return.AssessmentOffer(state='accepted',operation_id=acceptance,request_id=request,
        request_revision=2,buyer_id=buyer,organization_id=org,offer_id=offer,offer_revision=3,
        policy_revision=4,amount_minor=2000,currency='USD',decided_at=NOW)
    fee = {'snapshot':{'policy_revision':4,'assessment_fee_acceptance':accepted.model_dump(mode='json')},
        'request_id':request,'request_revision':3 if change=='wrong_request' else 2,'quote_id':offer,
        'order_quote_id':offer,'quote_revision':3,'buyer_id':buyer,'organization_id':org,'watch_id':watch,
        'total_minor':2000,'currency':'USD','attempt_id':attempt,'posting_id':posting,'fee_minor':2000,
        'confirmation_event_id':None if change=='unverified_origin' else uuid4(),
        'reservation_command':{'fee_acceptance_operation_id':str(uuid4() if change=='wrong_acceptance' else acceptance),
            'request_id':str(request),'request_revision':2,'quote_id':str(offer),'quote_revision':3,
            'organization_id':str(org),'watch_id':str(watch)}}
    return_record = {'operation_id':str(handback),'request_id':str(request),
                     'request_revision':3 if change=='wrong_handback_request' else 2}
    monkeypatch.setattr(assessment_return,'handback_projection',AsyncMock(return_value=return_record))
    source = SimpleNamespace(read=AsyncMock(return_value=True))
    tx = object()
    call = assessment_return.settlement_proof(tx,order,movement,money,fee,source)
    if change:
        with pytest.raises(PermissionError,match='assessment_collection_changed' if change=='unverified_origin'
                           else 'assessment_fee_scope_changed'):
            asyncio.run(call)
        source.read.assert_not_awaited()
    else:
        asyncio.run(call)
        bound = source.read.await_args.kwargs['binding']
        assert bound=={'movement':movement,'money':money,'handback_id':handback,'accepted_offer':accepted,
                       'payment_operation_id':attempt,'posted_fee_minor':2000}


def test_job_return_claim_preserves_the_actual_mode_in_the_native_proof_digest():
    bind = load('L24.custody','postgres.py:handoff_binding')
    command = {'action':'buyer_receipt','operation_id':str(uuid4()),'expected_revision':3,'source_revision':1,
               'watch_revision':9,'quote_id':str(uuid4()),'quote_revision':2,'policy_revision':3}
    proof = {'watch_id':str(uuid4()),'recipient':str(uuid4()),'received_at':NOW.isoformat(),
             'source':'buyer_acknowledgement','address':'Agreed location'}
    sale = bind(command | {'proof':proof})
    collect = bind(command | {'proof':proof | {'return_mode':'collect','return_address':'Agreed location'}})
    deliver = bind(command | {'proof':proof | {'return_mode':'deliver','return_address':'Agreed location'}})
    assert 'return_mode' not in sale['receipt_claim'] and 'return_address' not in sale['receipt_claim']
    assert collect['receipt_claim']['return_mode']=='collect' and deliver['receipt_claim']['return_mode']=='deliver'
    assert collect['receipt_claim']['return_address']=='Agreed location'
    assert len({sale['proof_digest'],collect['proof_digest'],deliver['proof_digest']})==3


@pytest.mark.parametrize('fresh,held,mode,observation',[(True,False,'collect','collect'),(True,False,'deliver','deliver'),
    (True,True,'deliver','deliver'),(True,False,'deliver','collect'),(True,False,'deliver',None),(False,False,'deliver',None)])
def test_finished_repair_receipt_retains_its_own_lease_and_never_consumes_during_mutation(monkeypatch,fresh,held,mode,observation):
    oid,wid,quote,buyer,seller,org,operator,job,operation = [uuid4() for _ in range(9)]
    external = {'watch_id':wid,'watch_revision':9,'quote_id':quote,'quote_revision':3,'buyer_id':buyer,'seller_id':seller,
                'organization_id':org,'order_kind':'service_job','seller_type':'brand','snapshot':{},'body':None}
    locked = external | {'order_id':oid,'policy_revision':2,'custody':None,'work_held':False}
    monkeypatch.setattr(current_sources,'command_binding',AsyncMock(return_value=external))
    monkeypatch.setattr(current_sources,'retained_policy_revision',AsyncMock(return_value=2))
    monkeypatch.setattr(current_sources,'lock_order',AsyncMock(return_value={'id':oid}))
    monkeypatch.setattr(current_sources,'locked_facts',AsyncMock(return_value=locked))
    monkeypatch.setattr(current_sources,'carried_custody',AsyncMock(return_value=None))
    monkeypatch.setattr(current_sources,'custody_attestation',AsyncMock(return_value=None))
    monkeypatch.setattr(current_sources,'active_hold',AsyncMock(return_value=False))
    monkeypatch.setattr(current_sources,'cancellation_requested',AsyncMock(return_value=None))
    terms = {'mode':mode,'address':'Agreed return address','accepted_window_hours':168,'recipient_id':str(buyer)}
    monkeypatch.setattr(current_sources,'job_return_terms',AsyncMock(return_value=terms))
    monkeypatch.setattr(job_release_fence,'transaction_deadline',AsyncMock(return_value=NOW))
    response = {'source_revision':1,'permitted_actions':['buyer_receipt'],'operator_id':str(operator),
        'intake_recipient':None,'recipients':[str(buyer)],'accessories':[],'condition':'Agreed condition','address':terms['address'],
        'accepted_window_hours':168,'quality_current_pass':fresh,'quality_revision':4 if fresh else None}
    transfer = {'state':'authorized','job_id':str(job)}
    tx = SimpleNamespace(fetchval=AsyncMock(side_effect=[transfer,operator]),execute=AsyncMock())
    receipt = SimpleNamespace(result=response,binding_hash='a'*64,held_until=NOW if held else NOW+timedelta(seconds=1))
    transport = SimpleNamespace(request_fence=AsyncMock(return_value=receipt),request_json=AsyncMock())
    ordinary = AsyncMock(return_value=current_sources.JobCustodyPolicy.model_validate(response))
    source = SimpleNamespace(implementation=None,transport=transport,read=ordinary)
    provider = current_sources.CustodySources(source,load('L24.custody','domain.py:Facts'),qualification=object())
    handoff = {'action':'buyer_receipt','operation_id':str(operation),'handoff_replay':not fresh,
               'receipt_claim':None if observation is None else {'return_mode':observation,'return_address':terms['address']}}
    command = provider.for_command(tx,SimpleNamespace(actor_id=str(buyer),organization_id=None),str(oid),handoff)
    if held:
        with pytest.raises(ConnectionError,match='job_handoff_fence_short'):
            asyncio.run(command)
        tx.execute.assert_not_awaited()
    elif fresh and mode!=observation:
        with pytest.raises(PermissionError,match='job_delivery_observation_changed'):
            asyncio.run(command)
        tx.execute.assert_not_awaited()
    else:
        result = asyncio.run(command)
        assert result.quality_current_pass is fresh and result.job_return_mode==mode
        if fresh:
            actual = tx.execute.await_args.args
            assert actual[1:4]==(oid,org,job)
            assert actual[4]==uuid5(job_release_fence.HANDOFF_NAMESPACE,str(operation))
            assert actual[5:]==('a'*64,receipt.held_until,str(operation))
        else:
            tx.execute.assert_not_awaited()
    assert transport.request_fence.await_count==int(fresh) and ordinary.await_count==int(not fresh)
    transport.request_json.assert_not_awaited()
