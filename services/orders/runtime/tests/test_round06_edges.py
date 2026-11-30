import asyncio
import json
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from bt_runtime.modules import discover
from service_app import job_release_fence, sale_delivery_terms
from service_app.source_policy import ChargesPolicy, Qualification
from service_app.locked_facts import CUSTODY_FIELDS, project

MODULES = Path(__file__).resolve().parents[2] / 'modules'
NOW = datetime(2026,11,25,12,tzinfo=timezone.utc)


def load(module_id, name):
    return next(module for module in discover(MODULES) if module.id==module_id).load(name)


@pytest.mark.parametrize('address', ['Expert declared Beirut address', None])
def test_expert_receipt_uses_only_the_declared_order_destination(address):
    order, listing, watch, quote, buyer, seller, expert, organization, operator, operation = [uuid4() for _ in range(10)]
    local = {'order_id':order,'watch_id':watch,'quote_id':quote,'quote_revision':3,'policy_revision':2,
             'buyer_id':buyer,'seller_id':seller,'organization_id':None,'seller_kind':'private','custody':None}
    terms = dict(order_id=order,watch_id=watch,quote_id=quote,quote_revision=3,policy_revision=2,listing_id=listing,
                 listing_revision=10,authorized_recipient=buyer,operation_id=operation,address='Buyer address',accepted_window_hours=72)
    declared = sale_delivery_terms.Listing(listing_id=listing,watch_id=watch,revision=10,condition='As agreed',accessories=[])
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value={'command':terms,'buyer_id':buyer,'accepted_listing':declared.model_dump(),
        'source_revision':1}),fetchval=AsyncMock(return_value=address))
    port = SimpleNamespace(implementation=None,read=AsyncMock(return_value=declared),transport=SimpleNamespace(read=AsyncMock()))
    actor = Qualification(actor_id=expert,organization_id=organization,actor_is_currently_qualified=True,
        qualified_through=NOW+timedelta(seconds=5),operator_id=operator,expert_id=expert,assignment_revision=4,proof_revision=None)
    bind = {'order_authority':local,'context':{},'handoff':{'action':'expert_receipt'}}
    if address:
        actual = asyncio.run(sale_delivery_terms.resolve(port,tx,bind,actor))
        assert (actual.address,actual.recipients)==(address,(expert,))
        assert tx.fetchval.await_args.args[1:]==(order,watch,expert,4)
        domain = load('L24.custody','domain.py:transition').__globals__
        proof = {'watch_id':str(watch),'recipient':str(expert),'condition':'As agreed','accessories':[],
                 'location':'intake','address':actual.address,'received_at':NOW.isoformat(),'signed_handoff':True,'source':'approved_proof'}
        facts = domain['Facts'](str(order),str(watch),4,1,str(quote),3,2,'private',str(buyer),str(seller),str(seller),
            tuple(map(str,actual.recipients)),(),actual.condition,actual.address,str(operator),expert_id=str(expert),
            paid_held_at=(NOW-timedelta(hours=1)).isoformat(),expert_independent=True,assignment_revision=4,
            approved_proof_operation='expert-receipt',approved_proof_digest=domain['proof_digest'](proof))
        result = domain['transition']({'operation_id':'expert-receipt','action':'expert_receipt','actor_id':str(expert),
            'expected_revision':0,'proof':proof},facts,None,NOW)
        assert (result['state'],result['from_actor'],result['to_actor'])==('expert_received',str(seller),str(expert))
    else:
        with pytest.raises(ConnectionError,match='expert_destination_unavailable'):
            asyncio.run(sale_delivery_terms.resolve(port,tx,bind,actor))
    port.transport.read.assert_not_awaited()


@pytest.mark.parametrize('receiver,approved', [(True,True),(1,False),('true',False),(False,False)])
def test_only_strict_boolean_acknowledges_ordered_auction_event(monkeypatch,receiver,approved):
    relay = load('L24.owned-watch','auction_support_delivery.py:deliver_one')
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value={'delivery':{'retained':'event'},'event_id':uuid4()}),execute=AsyncMock())
    @asynccontextmanager
    async def uow(_):
        yield tx
    monkeypatch.setitem(relay.__globals__,'unit_of_work',uow)
    asyncio.run(relay(None,SimpleNamespace(request_json=AsyncMock(return_value={'accepted':receiver}))))
    assert ('SET delivered_at=' in tx.execute.await_args.args[0])==approved


@pytest.mark.parametrize('change', [None,'cutoff','reviewed_intake','held'])
def test_job_release_fences_exact_real_work_and_original_reviewed_intake(monkeypatch,change):
    order, watch, quote, buyer, org, actor, job, payment, intake, handback, case, line, quality, operation = [uuid4() for _ in range(14)]
    local = {'order_id':order,'watch_id':watch,'watch_revision':5,'quote_id':quote,'quote_revision':3,
        'policy_revision':2,'buyer_id':buyer,'organization_id':org,'order_kind':'service_job','payment_operation_id':payment,
        'commitment_current':True,'work_held':change=='held','dispute_held':False,
        'allocation':{'operation_key':'repair','actor_id':buyer,'organization_id':org,'order_id':order,'watch_id':watch,
            'expected_revision':3,'source_id':case,'source_revision':7,'quote_id':quote,'quote_revision':3,'policy_revision':2,
            'order_kind':'service_job','buyer_id':buyer,'request_id':uuid4(),'request_revision':1,'assessment_id':uuid4(),
            'assessment_revision':9,'consent_revision':1,'grant_id':uuid4(),'grant_revision':1,'accepted_terms_revision':1,
            'accepted_line_ids':[line],'total_minor':12000},
        'custody':{'receipt_id':str(handback),'state':'received','incident_revision':0}}
    receipt = {'receipt_id':str(handback),'state':'received','watch_revision':5,'quote_id':str(quote),
        'quote_revision':3,'policy_revision':2,'incident_revision':0,'to_actor':str(buyer),'custodian':str(buyer),
        'from_actor':str(actor),'proof':{'address':'Agreed delivery address','return_address':'Agreed delivery address',
                                          'return_mode':'deliver'}}
    local['original_receipt'] = project(receipt,CUSTODY_FIELDS)
    assert 'proof' not in local['original_receipt']
    jobrow = {'id':job,'watch_id':watch,'quote_id':quote,'quote_revision':3,'source_revision':9,
              'receipt':{'state':'authorized','job_id':str(job),'payment_operation_id':str(payment),'expected_revision':7}}
    monkeypatch.setattr(job_release_fence,'current_terms',AsyncMock(return_value={'recipient_id':str(buyer),'address':'Agreed delivery address','mode':'deliver'}))
    monkeypatch.setattr(job_release_fence,'job_intake',AsyncMock(return_value={'receipt_source_id':str(intake),'revision':2}))
    monkeypatch.setattr(job_release_fence,'transaction_deadline',AsyncMock(return_value=NOW))
    source = {'order_id':order,'job_id':job,'organization_id':org,'actor_id':actor,'watch_id':watch,'quote_id':quote,
        'quote_revision':3,'policy_revision':2,'scope_revision':7,'source_revision':9,'assignment_revision':2,'work_revision':12,
        'quality_operation_id':quality,'quality_revision':3,'custody_receipt_id':handback if change=='reviewed_intake' else intake,
        'custody_revision':2,'observation_digests':{line:'a'*64}}
    policy = dict.fromkeys(('quality_current','quality_pass','quality_actual_tests','quality_fit_checked','quality_returned_parts_checked'),True)
    policy |= {'assessor_id':uuid4(),'approver_id':uuid4(),'quality_reviewer_id':uuid4(),'responsible_operator_id':actor,
               'responsibility_revision':2,'work_held':False}
    transport = SimpleNamespace(request_json=AsyncMock(return_value=source),request_fence=AsyncMock(return_value=SimpleNamespace(
        held_until=NOW if change=='cutoff' else NOW+timedelta(seconds=1),binding_hash='c'*64,result=policy)))
    tx = SimpleNamespace(fetchrow=AsyncMock(return_value=jobrow),fetchval=AsyncMock(side_effect=[None,receipt]),execute=AsyncMock())
    authorize = job_release_fence.authorize
    scope = SimpleNamespace(actor_id=actor)
    if change is None:
        answer = asyncio.run(authorize(tx,scope,local,transport,operation_id=operation))
        assert answer.quality_pass is True
        wire = transport.request_fence.await_args.args[3]
        assert wire['release_operation_id']==operation and wire['custody_receipt_id']==intake and wire['actor_id']==actor
        assert transport.request_json.await_args.args[2]=='/internal/v1/service-job-release-bindings'
        assert 'JOIN l24_custody_origins' in tx.fetchval.await_args.args[0]
        assert tx.fetchval.await_args.args[1:]==(str(order),str(handback))
        assert set(wire['observation_digests'])=={line} and transport.request_fence.await_args.kwargs=={'receipt':True}
        assert any('l24_job_release_fence_receipts' in call.args[0] for call in tx.execute.await_args_list)
    else:
        with pytest.raises(PermissionError):
            asyncio.run(authorize(tx,scope,local,transport,operation_id=operation))
        tx.execute.assert_not_awaited()


@pytest.mark.parametrize('party,accepted', [('seller',True),('buyer',False)])
def test_current_trust_return_wire_reuses_the_retained_party_address(party,accepted):
    order, listing, watch, quote, buyer, seller, operator, op = [uuid4() for _ in range(8)]
    local = {'order_id':order,'watch_id':watch,'quote_id':quote,'quote_revision':3,'policy_revision':2,
             'buyer_id':buyer,'seller_id':seller,'organization_id':None,'seller_kind':'private','custody':None}
    terms = {'order_id':order,'watch_id':watch,'quote_id':quote,'quote_revision':3,'policy_revision':2,'listing_id':listing,
             'listing_revision':10,'authorized_recipient':buyer,'operation_id':op,'address':'Buyer address','accepted_window_hours':72}
    listing = sale_delivery_terms.Listing(listing_id=listing,watch_id=watch,revision=10,condition='As agreed',accessories=[],
                                          seller_return_address='Original seller address')
    tx = SimpleNamespace(fetchrow=AsyncMock(side_effect=[{'command':terms,'buyer_id':buyer,'accepted_listing':listing.model_dump(),
                                                          'source_revision':1},None]))
    response = {'operation_id':str(uuid4()),'revision':2,'recipient_id':str(seller),'recipient_party':party}
    transport = SimpleNamespace(read=AsyncMock(return_value=response))
    port = SimpleNamespace(implementation=None,read=AsyncMock(return_value=listing),transport=transport)
    scope = Qualification(actor_id=seller,organization_id=None,actor_is_currently_qualified=True,qualified_through=NOW,
                          operator_id=operator,expert_id=None,assignment_revision=None,proof_revision=None)
    command = {'order_authority':local,'context':{},'handoff':{'action':'return_receipt'}}
    call = sale_delivery_terms.resolve(port,tx,command,scope)
    if accepted:
        result = asyncio.run(call)
        assert result.address=='Original seller address' and result.approved_return.operation_id==response['operation_id']
    else:
        with pytest.raises(ConnectionError,match='accepted_return_address_unavailable'):
            asyncio.run(call)


@pytest.mark.parametrize('disposition,revision,allowed', [('settle_as_charged',7,True),('refund_in_remedy',7,False),
    ('settle_as_charged',8,False)])
def test_current_trust_charge_wire_never_settles_a_refund_disposition(disposition,revision,allowed):
    movement = SimpleNamespace(operation_id=uuid4(),order_id=uuid4(),quote_id=uuid4(),quote_revision=7)
    money = SimpleNamespace(shipping_minor=2000,tax_minor=300)
    response = ChargesPolicy(operation_id=movement.operation_id,order_id=movement.order_id,accepted_quote_id=movement.quote_id,
        accepted_quote_revision=revision,reasoned_decision_id=uuid4(),transport_minor=2000,tax_minor=300,disposition=disposition)
    assert response.authorizes(movement,money)==allowed


def test_auction_maximum_snapshot_reads_a_set_in_one_query():
    source = load('L24.service-work','auction_financial.py:snapshot')
    sql = source.__globals__
    auction, watch = uuid4(),uuid4()
    ids = [uuid4() for _ in range(4096)]
    scope = sql['Snapshot'](schema_version=1,orders=[{'auction_id':auction,'watch_id':watch,'order_id':i} for i in ids])
    tx = SimpleNamespace(fetch=AsyncMock(return_value=[{'id':i,'watch_id':watch,'auction_id':str(auction),'revision':n+1,
        'state':'awaiting_payment','reconciling':False,'money_pending':False,'attempt_unconfirmed':False,
        'released':False,'posted':False,'unpaid_released':False} for n,i in enumerate(ids)]))
    @asynccontextmanager
    async def acquire():
        yield tx
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=SimpleNamespace(acquire=acquire))))
    result = asyncio.run(source(request,scope.orders,timeout=.4))
    assert len(result.body)<=896*1024 and len(json.loads(result.body)['items'])==4096
    assert tx.fetch.await_count==1 and tx.fetch.await_args.args[1]==ids
