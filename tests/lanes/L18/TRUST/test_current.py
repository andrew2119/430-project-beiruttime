"""Pure command and projection checks; no connected services."""
import importlib.util
import json
import sys
import types
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace as Box
from uuid import UUID

import httpx
import pytest
from fastapi import HTTPException
from bt_contracts_core.errors import PublicError, AccessDenied
from bt_runtime.principal import CurrentPrincipal

ROOT = Path(__file__).resolve().parents[4]
ACTOR = UUID('10000000-0000-4000-8000-000000000001')
OTHER = UUID('10000000-0000-4000-8000-000000000002')
CASE = UUID('20000000-0000-4000-8000-000000000001')


def package(name, path):
    module = types.ModuleType(name)
    module.__path__ = [str(path)]
    sys.modules[name] = module


package('bt_contracts', ROOT / 'packages')
package('bt_contracts.trust', ROOT / 'packages/contracts-trust')
package('bt_contracts.trust.moderation', ROOT / 'packages/contracts-trust/moderation')
package('l18_moderation', ROOT / 'services/trust/modules/moderation')


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


routes = load('l18_moderation.routes', 'services/trust/modules/moderation/routes.py')
workspace = load('l18_workspace', 'services/communications/modules/operator-workspace/routes.py')


def principal(permissions=('moderation.assign',)):
    return CurrentPrincipal(actor={'subject_id': ACTOR, 'session_id': 'synthetic'}, permissions=list(permissions))


def request():
    return Box(headers={'Idempotency-Key': 'stable-reference', 'If-Match': '2', 'Authorization': 'Bearer synthetic'},
               url=Box(path=f'/v1/moderation/cases/{CASE}/follow-up'),
               app=Box(state=Box(pool=None)), state=Box(request_id='synthetic'))


class Transaction:
    def __init__(self):
        self.row = {'id': CASE, 'subject_id': OTHER, 'reporter_id': OTHER,
                    'revision': 2, 'status': 'appealed', 'assigned_to': None,
                    'responsible_operator': OTHER, 'next_action': 'Confirm source application'}
        self.receipt = None
        self.writes = []
        self.previous_reviewer = False
        self.duty_operator = OTHER

    async def fetchrow(self, sql, *args):
        return self.receipt if 'moderation_operations' in sql else self.row

    async def fetchval(self, sql, *args):
        if 'moderation_duty_operators' in sql:
            assert 'operator_id<>$1 AND operator_id<>$2' in sql
            return self.duty_operator
        return self.previous_reviewer

    async def execute(self, sql, *args):
        self.writes.append((sql, args))
        if 'INSERT INTO moderation_operations' in sql:
            self.receipt = {'request_hash': args[2], 'result': args[3]}


@pytest.mark.asyncio
async def test_follow_up_retry_stale_conflict_and_no_evidence_grant(monkeypatch):
    tx = Transaction()

    @asynccontextmanager
    async def work(*args, **kwargs):
        yield tx

    monkeypatch.setattr(routes, 'unit_of_work', work)
    body = routes.FollowUp(reason='Reviewer unavailable', next_action='Arrange independent coverage')
    result = await routes.follow_up(CASE, body, request(), principal())
    assert result['responsible_operator'] == str(ACTOR)
    assert result['revision'] == 3
    assert 'evidence' not in json.dumps(result)
    assert not any('assigned_to=' in sql for sql, _ in tx.writes)
    tx.row['revision'] = 3
    assert await routes.follow_up(CASE, body, request(), principal()) == result
    assert len(tx.writes) == 3
    with pytest.raises(PublicError):
        await routes.follow_up(CASE, routes.FollowUp(reason='Changed reason', next_action='Different action'), request(), principal())
    tx.receipt = None
    with pytest.raises(PublicError):
        await routes.follow_up(CASE, body, request(), principal())
    assert len(tx.writes) == 3


@pytest.mark.asyncio
async def test_follow_up_denied_self_review_and_permission(monkeypatch):
    tx = Transaction()

    @asynccontextmanager
    async def work(*args, **kwargs):
        yield tx

    monkeypatch.setattr(routes, 'unit_of_work', work)
    body = routes.FollowUp(reason='Current follow-up', next_action='Arrange coverage')
    with pytest.raises(AccessDenied):
        await routes.follow_up(CASE, body, request(), principal(()))
    tx.row['reporter_id'] = ACTOR
    with pytest.raises(AccessDenied):
        await routes.follow_up(CASE, body, request(), principal())
    assert not tx.writes


@pytest.mark.asyncio
async def test_appeal_requires_another_decision_maker():
    tx = Transaction()
    await routes.appeal_independence(tx, tx.row, ACTOR)
    tx.previous_reviewer = True
    with pytest.raises(PublicError):
        await routes.appeal_independence(tx, tx.row, ACTOR)
    tx.row['status'] = 'assigned'
    await routes.appeal_independence(tx, tx.row, ACTOR)


@pytest.mark.parametrize('value', [' ', '\n', 'ab'])
def test_next_action_requires_meaningful_text(value):
    with pytest.raises(ValueError):
        routes.FollowUp(reason='Current reason', next_action=value)


@pytest.mark.asyncio
@pytest.mark.parametrize('status,expected', [(200,'ready'), (403,'denied'), (503,'unavailable')])
async def test_source_queue_scopes_pagination_and_private_projection(monkeypatch,status,expected):
    calls = []

    class Client:
        async def request(self, method, path, **kwargs):
            calls.append(path)
            return httpx.Response(status, json={'items': [{'id':str(CASE),'revision':2,'status':'appealed',
                'evidence':'PRIVATE','reason':'PRIVATE','responsible_operator':str(ACTOR),'next_action':'Arrange coverage'}],
                'total':1000,'next_offset':100})

    monkeypatch.setattr(workspace, 'clients', lambda app: {'trust':Client()})
    result = await workspace.read_queue('moderation', request(), principal(('moderation.review',)), 50)
    assert result['state'] == expected
    assert calls == ['/v1/moderation/cases?offset=50']
    assert 'PRIVATE' not in json.dumps(result)
    if status == 200:
        assert result['total'] == 1000 and result['next_offset'] == 100
        assert result['items'][0]['responsible_operator'] == str(ACTOR)
    else:
        assert result['items'] == [] and result['total'] is None


@pytest.mark.asyncio
async def test_unavailable_prerequisites_and_denied_never_call_source(monkeypatch):
    monkeypatch.setattr(workspace, 'clients', lambda app: pytest.fail('Unexpected source call'))
    denied = await workspace.read_queue('moderation', request(), principal(()))
    assert denied['state'] == 'denied'
    missing = await workspace.read_queue('quality', request(), principal(('quality.review',)))
    assert missing['state'] == 'awaiting_prerequisite'
    assert missing['commands'] is False and missing['items'] == []


@pytest.mark.asyncio
async def test_invalid_source_and_expired_access(monkeypatch):
    class Client:
        response = httpx.Response(200, json={'items':[{'id':str(CASE),'revision':True}]})
        async def request(self,*args,**kwargs):
            return self.response
    client = Client()
    monkeypatch.setattr(workspace,'clients',lambda app:{'trust':client})
    assert (await workspace.read_queue('moderation',request(),principal(('moderation.review',))))['state']=='unavailable'
    client.response = httpx.Response(401)
    with pytest.raises(HTTPException) as caught:
        await workspace.read_queue('moderation',request(),principal(('moderation.review',)))
    assert caught.value.status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize('kind,action,destination', [('listing','hide','catalog'),('user','suspend','identity'),('message','hide','communications')])
async def test_dispatch_receipt_lost_response_and_reordered_revision(monkeypatch,kind,action,destination):
    tx = Transaction()
    tx.row.update(status='assigned', assigned_to=ACTOR, target_kind=kind, target_id=CASE)
    events = []

    @asynccontextmanager
    async def work(*args,**kwargs):
        yield tx

    async def enqueue(transaction,event,destinations):
        events.append((event,destinations))

    monkeypatch.setattr(routes,'unit_of_work',work)
    monkeypatch.setattr(routes,'enqueue',enqueue)
    body = routes.Decision(action=action,reason='Review confirms a restriction is needed')
    p = principal(('moderation.review','moderation.decide'))
    result = await routes.decide(CASE,body,request(),p)
    from bt_contracts.trust.moderation.v2 import OperationResult
    OperationResult.model_validate(result)
    assert result['delivery']=='pending' and result['state']=='decided'
    assert result['expected_revision']==2 and result['revision']==3
    assert events[0][1]==[destination]
    assert set(events[0][0].data)=={'case_id','target_kind','target_id','action','revision','preserve_transaction_duties'}
    tx.row['revision']=3
    assert await routes.decide(CASE,body,request(),p)==result
    assert len(events)==1
    tx.receipt=None
    with pytest.raises(PublicError):
        await routes.decide(CASE,body,request(),p)
    assert len(events)==1


@pytest.mark.asyncio
async def test_decision_denied_after_reassignment_and_revocation(monkeypatch):
    tx=Transaction()
    tx.row.update(status='assigned',assigned_to=OTHER)

    @asynccontextmanager
    async def work(*args,**kwargs):
        yield tx

    monkeypatch.setattr(routes,'unit_of_work',work)
    body=routes.Decision(action='dismiss',reason='Reasoned review')
    for p in (principal(()),principal(('moderation.review','moderation.decide'))):
        with pytest.raises(AccessDenied):
            await routes.decide(CASE,body,request(),p)
    assert not tx.writes


def test_operation_receipt_and_deterministic_fixtures():
    from bt_contracts.trust.moderation.v2 import OperationResult
    fixture=json.loads((ROOT/'packages/contracts-trust/moderation/fixtures.json').read_text())
    assert fixture['synthetic'] is True
    assert {row['name'] for row in fixture['cases']}=={'success','denied','stale','lost_response','duplicate','reordered'}
    receipt=OperationResult(id=CASE,operation_id='stable-reference',actor_id=ACTOR,subject_id=CASE,
                            expected_revision=2,state='decided',revision=3,pending_reason='application_pending')
    assert receipt.watch_id is None and receipt.organization_id is None


@pytest.mark.asyncio
async def test_missing_held_owner_blocks_decision(monkeypatch):
    tx=Transaction()
    tx.row.update(status='assigned',assigned_to=ACTOR,target_kind='listing',target_id=CASE,responsible_operator=None)

    @asynccontextmanager
    async def work(*args,**kwargs):
        yield tx

    monkeypatch.setattr(routes,'unit_of_work',work)
    with pytest.raises(PublicError) as caught:
        await routes.decide(CASE,routes.Decision(action='hide',reason='Reviewed content'),request(),principal(('moderation.review','moderation.decide')))
    assert caught.value.code=='held_operator_required'
    assert not tx.writes


def test_fixture_responses_match_published_schema():
    from bt_contracts.trust.moderation.v2 import OperationResult
    from bt_contracts_core.errors import ErrorEnvelope
    fixtures=json.loads((ROOT/'packages/contracts-trust/moderation/fixtures.json').read_text())
    for row in fixtures['cases']:
        response=row['response']
        if response is None:
            assert row['recovery']['request']==row['request']
            response=row['recovery']['response']
        if response['status']==200:
            result=OperationResult.model_validate(response['body'])
            assert result.operation_id==row['request']['headers']['Idempotency-Key']
            assert result.expected_revision==int(row['request']['headers']['If-Match'])
        else:
            ErrorEnvelope.model_validate(response['body'])


@pytest.mark.asyncio
@pytest.mark.parametrize('kind,source,payload', [
    ('listing','catalog',{'id':str(CASE),'seller_id':str(OTHER)}),
    ('user','identity',{'subject_id':str(CASE)}),
    ('message','communications',{'id':str(CASE),'sender_id':str(OTHER)})])
async def test_report_source_binding_duplicate_and_private_context(monkeypatch,kind,source,payload):
    tx=Transaction()
    calls=[]

    @asynccontextmanager
    async def work(*args,**kwargs):
        yield tx

    class Client:
        async def request(self,method,path,**kwargs):
            if path.startswith('/internal/v1/moderation-coverage/'):
                return httpx.Response(200,json={'operator_id':str(OTHER),'current':True,'permissions':['moderation.assign']})
            calls.append((method,path))
            return httpx.Response(200,json=payload)

    monkeypatch.setattr(routes,'unit_of_work',work)
    monkeypatch.setattr(routes,'clients',lambda app:{source:Client(),'identity':Client()})
    body=routes.Report(target_kind=kind,target_id=CASE,category='harassment',evidence='Private synthetic context')
    result=await routes.report(body,request(),principal(()))
    assert result['state']=='open' and result['revision']==1
    assert result['responsible_operator']==str(OTHER)
    assert result['next_action']
    insertion=next(args for sql,args in tx.writes if 'INSERT INTO moderation_cases' in sql)
    assert insertion[-2:]==(OTHER,result['next_action'])
    assert len(calls)==1
    assert await routes.report(body,request(),principal(()))==result
    assert len(calls)==1
    assert 'Private synthetic context' not in json.dumps(result)


@pytest.mark.asyncio
@pytest.mark.parametrize('status,payload,expected',[(403,{},404),(401,{},401),(503,{},503),(200,{'id':str(OTHER),'sender_id':str(OTHER)},503)])
async def test_message_report_denied_unavailable_or_mismatched_never_creates_case(monkeypatch,status,payload,expected):
    tx=Transaction()

    @asynccontextmanager
    async def work(*args,**kwargs):
        yield tx

    class Client:
        async def request(self,*args,**kwargs):
            return httpx.Response(status,json=payload)

    monkeypatch.setattr(routes,'unit_of_work',work)
    monkeypatch.setattr(routes,'clients',lambda app:{'communications':Client()})
    body=routes.Report(target_kind='message',target_id=CASE,category='other',evidence='Private context')
    with pytest.raises(HTTPException) as caught:
        await routes.report(body,request(),principal(()))
    assert caught.value.status_code==expected
    assert not any('INSERT INTO moderation_cases' in sql for sql,_ in tx.writes)
    assert tx.receipt is None


@pytest.mark.asyncio
async def test_operation_lookup_rechecks_current_assignment(monkeypatch):
    tx=Transaction()
    tx.receipt={'result':json.dumps({'id':str(CASE),'revision':2,'status':'assigned'})}

    @asynccontextmanager
    async def acquire():
        yield tx

    req=request()
    req.app.state.pool=Box(acquire=acquire)
    with pytest.raises(AccessDenied):
        await routes.lookup('stable-reference',req,principal(('moderation.review',)))
    tx.row['assigned_to']=ACTOR
    assert (await routes.lookup('stable-reference',req,principal(('moderation.review',))))['id']==str(CASE)
    with pytest.raises(AccessDenied):
        await routes.lookup('stable-reference',req,principal(()))
    tx.receipt=None
    with pytest.raises(HTTPException) as caught:
        await routes.lookup('missing-reference',req,principal(('moderation.review',)))
    assert caught.value.status_code==404


@pytest.mark.asyncio
async def test_release_only_permission_has_no_evidence_or_self_review_access(monkeypatch):
    tx=Transaction()
    tx.row.update(status='assigned',assigned_to=OTHER)

    @asynccontextmanager
    async def work(*args,**kwargs):
        yield tx

    monkeypatch.setattr(routes,'unit_of_work',work)
    result=await routes.release(CASE,routes.AssignmentRelease(reason='Unavailable reviewer'),request(),principal())
    assert result['assignment']=='awaiting_independent_reviewer'
    assert 'evidence' not in json.dumps(result)
    tx.receipt=None
    tx.row['subject_id']=ACTOR
    with pytest.raises(AccessDenied):
        await routes.release(CASE,routes.AssignmentRelease(reason='Unavailable reviewer'),request(),principal())


@pytest.mark.asyncio
async def test_application_receipt_authenticated_bound_and_recoverable(monkeypatch):
    from uuid import uuid4
    event=uuid4()
    tx=Transaction()
    tx.row.update(last_event_id=event,decision_revision=2,target_kind='message',target_id=CASE,last_action='hide')
    tx.application=None
    original_fetch=tx.fetchrow

    async def fetch(sql,*args):
        if 'moderation_applications' in sql:
            return tx.application
        return await original_fetch(sql,*args)

    original_execute=tx.execute

    async def execute(sql,*args):
        await original_execute(sql,*args)
        if 'INSERT INTO moderation_applications' in sql:
            tx.application=dict(event_id=args[0],case_id=args[1],producer=args[2],receipt=args[3],result=args[4])

    tx.fetchrow=fetch
    tx.execute=execute

    @asynccontextmanager
    async def work(*args,**kwargs):
        yield tx

    monkeypatch.setattr(routes,'unit_of_work',work)
    claims={'sub':'communications','type':'service'}
    monkeypatch.setattr(routes.jwt,'decode',lambda *args,**kwargs:claims)
    req=request()
    req.app.state.settings=Box(service_auth_public_key='synthetic-public',auth_issuer='test-issuer',service_name='trust')
    body=routes.ApplicationReceipt(schema_version='trust.moderation.application.v2',event_id=event,
        decision_revision=2,target_kind='message',target_id=CASE,action='hide',preserve_transaction_duties=True)
    for patch in ({'sub':'catalog','type':'service'},{'sub':'communications','type':'access'}):
        claims.update(patch)
        with pytest.raises(HTTPException) as caught:
            await routes.application_receipt(CASE,body,req)
        assert caught.value.status_code==403
    assert not tx.writes
    claims.update(sub='communications',type='service')
    for patch in ({'decision_revision':1},{'event_id':uuid4()},{'target_id':OTHER},{'action':'reinstate'}):
        with pytest.raises(PublicError) as caught:
            await routes.application_receipt(CASE,body.model_copy(update=patch),req)
        assert caught.value.status==409
    result=await routes.application_receipt(CASE,body,req)
    assert result['delivery']=='acknowledged'
    tx.row.update(last_event_id=uuid4(),decision_revision=5)
    assert await routes.application_receipt(CASE,body,req)==result
    assert len(tx.writes)==2
    with pytest.raises(PublicError) as caught:
        await routes.application_receipt(CASE,body.model_copy(update={'action':'reinstate'}),req)
    assert caught.value.code=='application_conflict'
    assert len(tx.writes)==2


@pytest.mark.asyncio
async def test_application_receipt_missing_or_invalid_authentication(monkeypatch):
    req=request()
    req.app.state.settings=Box(service_auth_public_key='',auth_issuer='test-issuer',service_name='trust')
    body=routes.ApplicationReceipt(schema_version='trust.moderation.application.v2',event_id=CASE,
        decision_revision=2,target_kind='message',target_id=CASE,action='hide',preserve_transaction_duties=True)
    with pytest.raises(HTTPException) as caught:
        await routes.application_receipt(CASE,body,req)
    assert caught.value.status_code==503
    req.app.state.settings.service_auth_public_key='synthetic-public'
    def invalid(*args,**kwargs):
        raise routes.jwt.InvalidTokenError()
    monkeypatch.setattr(routes.jwt,'decode',invalid)
    with pytest.raises(HTTPException) as caught:
        await routes.application_receipt(CASE,body,req)
    assert caught.value.status_code==401


@pytest.mark.asyncio
async def test_report_without_independent_operator_is_unavailable(monkeypatch):
    tx=Transaction()
    tx.duty_operator=None

    @asynccontextmanager
    async def work(*args,**kwargs):
        yield tx

    class Client:
        async def request(self,*args,**kwargs):
            return httpx.Response(200,json={'id':str(CASE),'sender_id':str(OTHER)})

    monkeypatch.setattr(routes,'unit_of_work',work)
    monkeypatch.setattr(routes,'clients',lambda app:{'communications':Client()})
    with pytest.raises(PublicError) as caught:
        await routes.report(routes.Report(target_kind='message',target_id=CASE,
            category='other',evidence='Synthetic private context'),request(),principal(()))
    assert caught.value.status==503
    assert not any('INSERT INTO moderation_cases' in sql for sql,_ in tx.writes)
    assert tx.receipt is None


@pytest.mark.asyncio
@pytest.mark.parametrize('status,authority',[(503,{}),(403,{}),(200,{'operator_id':str(OTHER),'current':False,'permissions':['moderation.assign']}),(200,{'operator_id':str(ACTOR),'current':True,'permissions':['moderation.assign']}),(200,{'operator_id':str(OTHER),'current':True,'permissions':[]})])
async def test_report_requires_current_operator_authority(monkeypatch,status,authority):
    tx=Transaction()

    @asynccontextmanager
    async def work(*args,**kwargs):
        yield tx

    class Client:
        async def request(self,method,path,**kwargs):
            if path.startswith('/internal/v1/moderation-coverage/'):
                return httpx.Response(status,json=authority)
            return httpx.Response(200,json={'id':str(CASE),'sender_id':str(OTHER)})

    monkeypatch.setattr(routes,'unit_of_work',work)
    monkeypatch.setattr(routes,'clients',lambda app:{'communications':Client(),'identity':Client()})
    with pytest.raises(PublicError) as caught:
        await routes.report(routes.Report(target_kind='message',target_id=CASE,
            category='other',evidence='Synthetic private context'),request(),principal(()))
    assert caught.value.status==503
    assert not any('INSERT INTO moderation_cases' in sql for sql,_ in tx.writes)
