import asyncio
import json
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from bt_contracts_core.errors import PublicError
from bt_runtime.modules import discover

MODULES = Path(__file__).resolve().parents[2] / 'modules'
NOW = datetime(2026,11,25,12,tzinfo=timezone.utc)


def load(module, name):
    return next(m for m in discover(MODULES) if m.id==module).load(name)


@pytest.mark.parametrize('kind,action,case',[
    ('service_job','buyer_receipt','ready'), ('service_job','buyer_receipt','no_longer_ready'),
    ('service_job','return_receipt','no_longer_ready'), ('service_job','buyer_receipt','scope_denied'),
    ('service_job','buyer_receipt','action_denied'), ('service_job','job_intake','no_longer_ready'),
    ('customization_job','buyer_receipt','no_longer_ready'), ('sale','buyer_receipt','no_longer_ready'),
    ('sale','return_receipt','no_longer_ready'), ('sale','buyer_receipt','scope_denied'),
    ('sale','buyer_receipt','action_denied'), ('sale','buyer_receipt','wrong_actor'),
    ('sale','buyer_receipt','wrong_org'), ('sale','buyer_receipt','wrong_order'),
])
def test_receipt_lookup_sends_the_original_handoff_only_for_repair_handbacks(monkeypatch,kind,action,case):
    route = load('L24.custody','native_routes.py:lookup')
    repository = load('L24.custody','postgres.py:PostgresCustody')
    space = repository.lookup.__globals__
    buyer,other,order,op,watch,quote,org = [str(uuid4()) for _ in range(7)]
    command = {'schema_version':'custody.v1','operation_id':op,'subject_id':order,'actor_id':buyer,'organization_id':None,
               'action':action,'watch_id':watch,'watch_revision':1,'quote_id':quote,'quote_revision':2,'policy_revision':1,
               'expected_revision':0,'source_revision':1,'proof':{'return_mode':'deliver','return_address':'Originally agreed'}}
    result = {'operation_id':op,'receipt_id':op,'state':'received','custodian':buyer,'watch_id':watch,'watch_revision':1}
    current_revision = 1 if case=='ready' else 2
    def fetchrow(sql,*scope):
        if 'l24_custody_operations' in sql:
            assert 'request::jsonb' in sql
            return {'request':command,'result':dict(result)} if scope==(op,order,buyer,None) else None
        if 'l13_order_quotes' in sql:
            return {'quote_revision':2,'seller_type':'brand','snapshot':{'price_minor':100,'seller_commission_minor':5}}
        assert 'l13_journal_groups' in sql
        return {'posted_at':NOW} if case=='ready' else None
    db = SimpleNamespace(fetchrow=AsyncMock(side_effect=fetchrow),execute=AsyncMock())
    @asynccontextmanager
    async def uow(_):
        yield db
    monkeypatch.setitem(space,'unit_of_work',uow)
    monkeypatch.setitem(space,'lock_order',AsyncMock(return_value={
        'watch_id':watch,'quote_id':quote,'order_kind':kind,'state':'paid_held' if case=='ready' else 'returned',
        'currency':'USD','buyer_id':buyer,'organization_id':org,
    }))
    monkeypatch.setitem(space,'financial_readiness',AsyncMock(return_value={
        'state':'paid_held' if case=='ready' else 'returned','movement_status':None,
    }))
    facts = load('L24.custody','domain.py:Facts')(
        order_id=order,watch_id=watch,watch_revision=current_revision,source_revision=1,quote_id=quote,
        quote_revision=2,policy_revision=1,route='brand' if kind=='sale' else 'job',buyer_id=buyer,seller_id=other,
        custodian=buyer,recipients=(buyer,),accessories=(),condition='Agreed',address='Agreed',operator_id=other,
        permitted_actions=(action,) if case!='action_denied' else ('incident',),job_organization_id=org,
    )
    repair_handback = kind=='service_job' and action in ('buyer_receipt','return_receipt')
    async def ordinary(*args):
        if case=='scope_denied':
            raise PermissionError
        # The ordinary job view does not offer a fresh handback after return.
        return replace(facts,permitted_actions=('incident',)) if repair_handback else facts
    async def for_command(tx,context,order_id,handoff):
        if case=='scope_denied' or (kind=='sale' and handoff['watch_revision']!=current_revision):
            raise PermissionError
        assert handoff['handoff_replay'] is True and handoff['operation_id']==op and handoff['watch_revision']==1
        return facts
    provider = AsyncMock(side_effect=ordinary)
    provider.for_command = AsyncMock(side_effect=for_command)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=None,custody_current_reader=provider)))
    actor = SimpleNamespace(actor=SimpleNamespace(subject_id=other if case=='wrong_actor' else buyer,
                                                organization_id=other if case=='wrong_org' else None))
    response = asyncio.run(route(other if case=='wrong_order' else order,op,request,actor))
    if case in ('ready','no_longer_ready'):
        assert response.status_code==200
        value = json.loads(response.body)['result']
        assert all(value[k]==v for k,v in result.items())
        if kind=='sale':
            # Same-key POST also recovers the original without reasserting its old generation.
            context = load('L24.custody','domain.py:Context')(buyer,None)
            assert asyncio.run(repository(None,provider).execute(context,command))['watch_revision']==1
            assert len(db.execute.await_args_list)==1 and 'advisory_xact_lock' in db.execute.await_args.args[0]
    else:
        assert response.status_code==404
    calls = 0 if case.startswith('wrong_') else 2 if kind=='sale' and case=='no_longer_ready' else 1
    assert provider.for_command.await_count==calls*int(repair_handback)
    assert provider.await_count==calls*int(not repair_handback)
    assert db.execute.await_count==int(calls==2)


def test_same_post_does_not_authorize_a_substituted_proof_on_the_committed_operation(monkeypatch):
    repository = load('L24.custody','postgres.py:PostgresCustody')
    boundary = repository.execute.__globals__
    op,order,watch,buyer,quote = [str(uuid4()) for _ in range(5)]
    context = load('L24.custody','domain.py:Context')(buyer,None)
    old = {'schema_version':'custody.v1','operation_id':op,'subject_id':order,'watch_id':watch,'actor_id':buyer,
           'organization_id':None,'expected_revision':0,'source_revision':1,'quote_id':quote,'quote_revision':2,
           'policy_revision':1,'watch_revision':3,'action':'buyer_receipt','proof':{'return_mode':'deliver'}}
    db = SimpleNamespace(fetchrow=AsyncMock(return_value={'request':old,'result':{'state':'received','operation_id':op}}),
                         execute=AsyncMock())
    @asynccontextmanager
    async def uow(_):
        yield db
    monkeypatch.setitem(boundary,'unit_of_work',uow)
    repo = repository(None,None)
    current = AsyncMock(return_value=SimpleNamespace(permitted_actions=['buyer_receipt'],paid_held=False))
    monkeypatch.setattr(repo,'current',current)
    assert asyncio.run(repo.execute(context,old))['state']=='received'
    with pytest.raises(boundary['CustodyError'],match='^conflict$'):
        asyncio.run(repo.execute(context,old | {'proof':{'return_mode':'collect'}}))
    assert [call.kwargs for call in current.await_args_list]==[{'command':old,'replay':True,'operation_lookup':False}]*2
    assert all('advisory_xact_lock' in call.args[0] for call in db.execute.await_args_list)


@pytest.mark.parametrize('change',[None,'custody','fee','assign','missing_scope','short_scope','expired_scope',
    'too_far','past_deadline','elapsed_during_write','reused_operation','lost_response'])
def test_opening_fence_checks_original_custody_fee_assignment_and_raw_bytes(monkeypatch,change):
    endpoint = load('L24.owned-watch','maintenance_opening.py:hold')
    envelope = endpoint.__globals__
    order,actor,org,buyer,watch,receipt,request_id,offer,fee_operation,ack = [uuid4() for _ in range(10)]
    order_record = {'id':order,'organization_id':org,'watch_id':watch,'order_kind':'service_job'}
    native = {'receipt_id':receipt,'received_by':actor,'received_at':NOW-timedelta(hours=2),'receipt_revision':1,
              'watch_revision':9,'incident_revision':0}
    bound_fee = {'order_id':str(order),'request_id':str(request_id),'request_revision':3,'buyer_id':str(buyer),'organization_id':str(org),
        'watch_id':str(watch),'receipt_id':str(receipt),'operation_id':str(fee_operation),'offer_id':str(offer),'offer_revision':2,
        'policy_revision':2,'amount_minor':3000,'currency':'USD'}
    deadline = NOW+timedelta(seconds={'too_far':6,'past_deadline':0}.get(change,4))
    payload = {'schema_version':1,'hold_until':deadline.isoformat(),
        'binding':{'operation_id':str(ack),'assignment_revision':5 if change=='assign' else 4,
                   'custody':{'id':str(receipt),'actor_id':str(actor),'organization_id':str(org),'order_id':str(order),
                              'revision':1,'received_at':native['received_at'].isoformat(),'valid':True,'watch_id':str(watch),
                              'watch_revision':9,'incident_revision':0,'current_watch_id':str(watch),
                              'current_watch_revision':10 if change=='custody' else 9,'current_incident_revision':0},
                   'retained_fee':bound_fee | ({'amount_minor':3010} if change=='fee' else {})}}
    raw = json.dumps(payload,indent=2).encode()
    async def stream():
        yield raw[:67]; yield raw[67:]
    request = SimpleNamespace(stream=stream,app=SimpleNamespace(state=SimpleNamespace(pool=None)))
    scope = {'receipt_id':receipt,'actor_id':actor,'organization_id':org,'watch_id':watch,'assignment_revision':4,
             'source_held_until':NOW+timedelta(seconds={'expired_scope':-1,'short_scope':3}.get(change,4))}
    old = {'order_id':order,'binding':{}} if change=='reused_operation' else None
    now = NOW
    cutoff = None
    def fetchrow(sql,*args):
        if 'l24_assessment_intake_scopes' in sql:
            return None if change=='missing_scope' else scope
        assert 'l24_assessment_opening_bindings' in sql
        return old
    def fetchval(sql,*args):
        nonlocal old
        if sql=='SELECT clock_timestamp()':
            return now if change!='elapsed_during_write' or cutoff is None else deadline
        assert 'INSERT INTO l24_assessment_opening_bindings' in sql
        if old is None:
            old = {'order_id':args[1],'binding':json.loads(args[2])}
            return args[0]
        return None
    def execute(sql,watch_id,digest,operation_id,held_until):
        nonlocal cutoff
        assert 'INSERT INTO l24_assessment_opening_cutoffs' in sql
        cutoff = (watch_id,digest,operation_id,held_until)
    db = SimpleNamespace(fetchrow=AsyncMock(side_effect=fetchrow),execute=AsyncMock(side_effect=execute),
                         fetchval=AsyncMock(side_effect=fetchval))
    @asynccontextmanager
    async def uow(_,**keys):
        assert keys=={'lock_key':f'maintenance-opening:{ack}'}
        yield db
    monkeypatch.setitem(envelope,'unit_of_work',uow)
    monkeypatch.setitem(envelope,'service',lambda _,caller: caller=='service-operations')
    monkeypatch.setitem(envelope,'lock_order',AsyncMock(return_value=order_record))
    monkeypatch.setitem(envelope,'physical_receipt',AsyncMock(return_value=native))
    monkeypatch.setitem(envelope,'fee_scope',AsyncMock(return_value=(native,object())))
    monkeypatch.setitem(envelope,'accepted_fee_view',lambda *args:bound_fee)
    lease = AsyncMock()
    monkeypatch.setitem(envelope,'retain_watch_fence',lease)
    digest = sha256(raw).hexdigest()
    if change in ('missing_scope','short_scope','expired_scope','too_far','past_deadline','elapsed_during_write'):
        with pytest.raises(PublicError) as error:
            asyncio.run(endpoint(request))
        assert error.value.status==503 and error.value.code=='opening_fence_unavailable'
    elif change not in (None,'lost_response'):
        result = asyncio.run(endpoint(request))
        assert result.status_code==409 and json.loads(result.body)=={'binding_hash':digest,'status':'changed'}
    else:
        expected = {'binding_hash':digest,'held_until':payload['hold_until']}
        result = asyncio.run(endpoint(request))
        assert result.status_code==200 and json.loads(result.body)==expected
        lease.assert_awaited_once_with(db,watch,digest,deadline)
        assert cutoff==(watch,digest,ack,deadline)
        if change=='lost_response':
            now = NOW+timedelta(seconds=1)
            result = asyncio.run(endpoint(request))
            assert result.status_code==200 and json.loads(result.body)==expected
            assert cutoff==(watch,digest,ack,deadline)
            old_digest = digest
            now = deadline
            with pytest.raises(PublicError) as elapsed:
                asyncio.run(endpoint(request))
            assert elapsed.value.status==503 and lease.await_count==2
            # A retry with a fresh cutoff still cannot extend the old source lease.
            renewed = now+timedelta(seconds=4)
            payload['hold_until'] = renewed.isoformat()
            raw = json.dumps(payload,indent=2).encode()
            with pytest.raises(PublicError) as short:
                asyncio.run(endpoint(request))
            assert short.value.status==503 and lease.await_count==2
            scope['source_held_until'] = renewed
            result = asyncio.run(endpoint(request))
            digest = sha256(raw).hexdigest()
            assert result.status_code==200 and digest!=old_digest
            assert json.loads(result.body)=={'binding_hash':digest,'held_until':renewed.isoformat()}
            assert lease.await_count==3 and cutoff==(watch,digest,ack,renewed)
    if change not in (None,'elapsed_during_write','lost_response'):
        lease.assert_not_awaited()
        db.execute.assert_not_awaited()
        if change!='reused_operation':
            assert old is None
