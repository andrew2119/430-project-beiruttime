"""Pure contracts, authorization boundaries and durable-receipt adapter checks."""
import asyncio
import ast
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import json
import unittest
import sys
from uuid import UUID
from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[4]

def load(path):
    spec = spec_from_file_location(path.replace('/', '_'), ROOT / path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

contract = load('packages/contracts-service/maintenance/v1.py')
lines = load('packages/contracts-service/case-lines/v1.py')
sys.modules['bt_contracts.service.maintenance.v1'] = contract
current = load('packages/contracts-service/intake/current.py')
sys.modules['bt_contracts.service.intake.current'] = current
commands = load('services/service-operations/modules/maintenance-requests/commands.py')
authority = load('services/service-operations/modules/intake/authority.py')
access = load('services/service-operations/modules/intake/access.py')


def uid(n):
    return UUID(int=n)


def request(**changes):
    body = dict(operation_id=uid(1), subject_id=uid(2), actor_id=uid(2), organization_id=uid(3),
        watch_id=uid(4), expected_revision=0, watch_revision=2, capability_revision=3, policy_revision=1,
        brand_id=uid(5), intervention='limited_maintenance', reported_symptoms='توقف ABC ⌚',
        known_modifications='', photo_refs=[], limited_assessment_permission=True)
    return contract.Request(**(body | changes))


class Provider:
    def __init__(self, **changes):
        self.facts = dict(identity_current=True, watch_owned=True, business_active=True,
            assessment_supported=True, commitment_available=True, private_refs_current=True,
            watch_revision=2, capability_revision=3, policy_revision=1) | changes

    async def current(self, body):
        return {key:getattr(body,key) for key in ('actor_id','subject_id','watch_id','organization_id','brand_id','intervention','operation_id')} | self.facts


class Store:
    def __init__(self):
        self.operations = {}
        self.writes = []

    @asynccontextmanager
    async def transaction(self, key):
        yield self

    async def fetchrow(self, sql, *args):
        return self.operations.get(args[0])

    async def execute(self, sql, *args):
        self.writes.append((sql, args))
        if 'INSERT INTO maintenance_request_operations' in sql:
            self.operations[args[0]] = {'request_hash': args[3], 'result': args[4]}


class Admission(unittest.IsolatedAsyncioTestCase):
    async def test_submission_before_payment_is_not_booking_receipt_or_work(self):
        store = Store()
        body = request()
        result = await commands.submit(body, actor_id=uid(2), provider=Provider(), transaction=store.transaction)
        self.assertEqual(result['state'], 'submitted')
        self.assertNotIn('reported_symptoms', result)
        self.assertNotIn('photo_refs', result)
        self.assertEqual(len(store.writes), 3)
        self.assertEqual(contract.Result(**result).revision, 1)
        outbox = store.writes[1][1]
        self.assertNotIn(body.reported_symptoms, str(outbox))

    async def test_lost_response_restart_replays_one_receipt(self):
        store = Store()
        body = request()
        original = await commands.submit(body, actor_id=uid(2), provider=Provider(), transaction=store.transaction)
        restarted = Store()
        restarted.operations = json.loads(json.dumps({str(k):v for k,v in store.operations.items()}))
        restarted.operations = {UUID(k):v for k,v in restarted.operations.items()}
        replay = await commands.submit(body, actor_id=uid(2), provider=Provider(), transaction=restarted.transaction)
        self.assertEqual(original, replay)
        self.assertEqual(restarted.writes, [])

    async def test_cross_actor_stale_denied_and_revoked_replay(self):
        store = Store()
        for actor, provider, expected in [(uid(8), Provider(), 'denied'),
            (uid(2), Provider(assessment_supported=False), 'denied'),
            (uid(2), Provider(capability_revision=4), 'stale'),
            (uid(2), Provider(watch_revision=3), 'stale'),
            (uid(2), Provider(private_refs_current=False), 'denied')]:
            with self.subTest(expected=expected), self.assertRaisesRegex(commands.Rejected, expected):
                await commands.submit(request(), actor_id=actor, provider=provider, transaction=store.transaction)
        self.assertEqual(store.writes, [])
        await commands.submit(request(), actor_id=uid(2), provider=Provider(), transaction=store.transaction)
        with self.assertRaisesRegex(commands.Rejected, 'denied'):
            await commands.submit(request(), actor_id=uid(2), provider=Provider(identity_current=False), transaction=store.transaction)

    async def test_committed_retry_survives_changed_source_revisions(self):
        store = Store()
        original = await commands.submit(request(), actor_id=uid(2), provider=Provider(), transaction=store.transaction)
        for changes in ({'capability_revision':4}, {'watch_revision':3}, {'policy_revision':2}):
            replay = await commands.submit(request(), actor_id=uid(2), provider=Provider(**changes), transaction=store.transaction)
            self.assertEqual(replay, original)
        self.assertEqual(len(store.writes), 3)

    async def test_conflicting_duplicate_is_rejected(self):
        store = Store()
        await commands.submit(request(), actor_id=uid(2), provider=Provider(), transaction=store.transaction)
        with self.assertRaisesRegex(commands.Rejected, 'operation_conflict'):
            await commands.submit(request(known_modifications='Changed'), actor_id=uid(2), provider=Provider(), transaction=store.transaction)
        self.assertEqual(len(store.writes), 3)

    async def test_missing_and_timeout_facts_stay_pending(self):
        class Missing:
            async def current(self, body):
                return None
        class Timeout:
            async def current(self, body):
                raise TimeoutError
        for provider in (Missing(), Timeout()):
            store = Store()
            with self.assertRaisesRegex(commands.Rejected, 'pending'):
                await commands.submit(request(), actor_id=uid(2), provider=provider, transaction=store.transaction)
            self.assertEqual(store.writes, [])


class PrivateAccess(unittest.IsolatedAsyncioTestCase):
    async def test_current_assigned_record_access_and_revocation(self):
        from fastapi import HTTPException
        from types import SimpleNamespace as N
        p = N(actor=N(subject_id=uid(2)))
        value = dict(actor_id=uid(2),organization_id=uid(3),order_id=uid(7),
            permission='read',assignment_revision=1,allowed=True)
        class Provider:
            async def record_access(self, *args):
                return value
        request = N(app=N(state=N(intake_current_authority=Provider())))
        self.assertTrue((await access.record_access(p,request,uid(3),uid(7),'read')).allowed)
        for change in ({'allowed':False},{'actor_id':uid(8)},{'organization_id':uid(8)},{'order_id':uid(8)}):
            old=value.copy();value.update(change)
            with self.assertRaises(HTTPException) as error:
                await access.record_access(p,request,uid(3),uid(7),'read')
            self.assertEqual(error.exception.status_code,403)
            value.clear();value.update(old)
        request.app.state.intake_current_authority=None
        with self.assertRaises(HTTPException) as error:
            await access.record_access(p,request,uid(3),uid(7),'read')
        self.assertEqual(error.exception.status_code,503)


def route_function(name, namespace):
    tree=ast.parse((ROOT/'services/service-operations/modules/intake/routes.py').read_text())
    function=next(node for node in tree.body if isinstance(node,ast.AsyncFunctionDef) and node.name==name)
    exec(compile(ast.Module(body=[function],type_ignores=[]),'intake_routes','exec'),namespace)
    return namespace[name]

class CurrentOpening(unittest.IsolatedAsyncioTestCase):
    async def test_historical_retry_withholds_opening_and_preserves_receipt(self):
        from types import SimpleNamespace as N
        from bt_contracts_core.errors import PublicError
        original = dict(id=str(uid(9)),revision=2,state='received',diagnosis_allowed=True)
        stored = json.dumps(original)
        class Tx:
            async def fetchrow(self,*args):
                return dict(request_hash='digest',result=stored)
        @asynccontextmanager
        async def transaction(*args,**kwargs):
            yield Tx()
        async def organization(*args):return uid(3)
        async def record_access(*args):return None
        save=route_function('save',dict(organization=organization,record_access=record_access,
            operation=lambda *args:('original-reference','digest'),PublicError=PublicError,
            unit_of_work=transaction,json=json))
        for provider in (None, N(permission=False)):
            result=await save(N(currency='USD',order_id=uid(7)),
                N(app=N(state=N(pool=None,intake_current_authority=provider))),
                N(actor=N(subject_id=uid(2))))
            self.assertEqual(result,original | {'diagnosis_allowed':False})
            self.assertEqual(json.loads(stored),original)

    async def test_customer_grant_and_accepted_fee_are_authoritative(self):
        from types import SimpleNamespace as N
        facts=dict(actor_id=uid(2),organization_id=uid(3),order_id=uid(7),receipt_id=uid(8),
            receipt_revision=2,watch_id=uid(9),watch_revision=1,incident_revision=0,
            received_at=datetime.now(timezone.utc)-timedelta(seconds=1),current=True,
            assigned=True,permission=True,customer_opening_permission=True,
            accepted_assessment_fee=True,customer_no_polish_acknowledged=True,
            consent_revision=1,accepted_terms_revision=1,quote_id=uid(10),quote_revision=1,
            accepted_fee_minor=5000,currency='USD')
        class Provider:
            async def current(self,*args):
                return facts
        request=N(app=N(state=N(intake_current_authority=Provider())))
        p=N(actor=N(subject_id=uid(2)))
        row=dict(order_id=uid(7),custody_receipt_id=uid(8),custody_revision=2)
        private=dict(currency='USD',fee_minor=5000,diagnostic_opening_permission=True,
            fee_acknowledged=True,no_polish_acknowledged=True)
        opening=route_function('current_opening',dict(asyncio=asyncio,OpeningAuthority=current.OpeningAuthority,
            datetime=datetime,timezone=timezone,diagnostic_opening_allowed=authority.diagnostic_opening_allowed))
        self.assertTrue(await opening(row,p,request,uid(3),private))
        for field in ('customer_opening_permission','accepted_assessment_fee','customer_no_polish_acknowledged','assigned','current'):
            facts[field]=False
            self.assertFalse(await opening(row,p,request,uid(3),private))
            facts[field]=True
        self.assertFalse(await opening(row,p,request,uid(3),private | {'fee_minor':0}))
        self.assertFalse(await opening(row | {'custody_revision':3},p,request,uid(3),private))

    async def test_direct_legacy_update_cannot_relabel_money(self):
        import re
        from types import SimpleNamespace as N
        from bt_contracts_core.errors import PublicError
        from fastapi import HTTPException
        class Tx:
            async def fetchrow(self,sql,*args):
                if 'technical_intake_operations' in sql:return None
                return dict(private_record=json.dumps({'currency':'LBP','fee_minor':5000}),revision=1)
        @asynccontextmanager
        async def transaction(*args,**kwargs):
            yield Tx()
        async def organization(*args):return uid(3)
        async def record_access(*args):return None
        async def receipt_for(*args):return None
        save=route_function('save',dict(organization=organization,record_access=record_access,
            operation=lambda *args:('operation-1','digest'),re=re,PublicError=PublicError,
            unit_of_work=transaction,receipt_for=receipt_for,json=json,HTTPException=HTTPException))
        with self.assertRaises(PublicError) as error:
            await save(N(currency='USD',order_id=uid(7)),N(headers={'If-Match':'1'},app=N(state=N(pool=None))),N(actor=N(subject_id=uid(2))),uid(9))
        self.assertEqual(error.exception.code,'currency_reissue_required')


class Boundaries(unittest.TestCase):
    def test_published_schemas_and_fixtures_match_models(self):
        for area,module,names in [('maintenance',contract,['Request','Result','Context','Photo','RequestAuthority']),
                ('case-lines',lines,['CaseLine','Scope','ScopeReceipt']),
                ('intake',current,['OpeningAuthority','RecordAccess','RecordListAccess'])]:
            for name in names:
                schema=json.loads((ROOT/'packages/contracts-service'/area/(name.lower()+'.schema.v1.json')).read_text())
                self.assertEqual(schema,getattr(module,name).model_json_schema())
        for area,model in [('maintenance',contract.Result),('case-lines',lines.ScopeReceipt)]:
            fixtures=json.loads((ROOT/'packages/contracts-service'/area/'fixtures.json').read_text())
            self.assertEqual(set(fixtures),{'success','denied','stale','lost_response'})
            for fixture in fixtures.values():model.model_validate(fixture)

    def test_scope_requires_every_mandatory_line_and_integer_usd(self):
        line = dict(line_id=uid(10),kind='maintenance.assessment',description='Assessment',
            required=True,amount_minor=5000,currency='USD',assessment_id=uid(11),assessment_revision=1)
        scope = lines.Scope(request_id=uid(1),request_revision=1,revision=1,lines=[line],accepted_line_ids=[])
        with self.assertRaises(ValueError):
            scope.accepted_total()
        scope.accepted_line_ids=[uid(10)]
        self.assertEqual(scope.accepted_total(),5000)
        for amount in (-1, 0.5, True, 1000000000000):
            with self.assertRaises(ValidationError):
                lines.CaseLine(**(line | {'amount_minor':amount}))
        with self.assertRaises(ValidationError):
            request(photo_refs=[uid(i) for i in range(11)])

    def test_diagnostic_receipt_before_equal_after_and_revocation(self):
        now = datetime(2026,11,16,tzinfo=timezone.utc)
        receipt = dict(watch_id=uid(1),watch_revision=2,organization_id=uid(3),
            incident_revision=1,current=True,received_at=now)
        args = dict(receipt=receipt,watch_id=uid(1),watch_revision=2,organization_id=uid(3),
            incident_revision=1,now=now,assigned=True,permission=True,opening_permission=True,
            fee_acknowledged=True,no_polish_acknowledged=True)
        for delta, expected in [(-1,True),(0,True),(1,False)]:
            self.assertEqual(authority.diagnostic_opening_allowed(**(args | {'receipt':receipt | {'received_at':now+timedelta(seconds=delta)}})),expected)
        for field in ('assigned','permission','opening_permission'):
            self.assertFalse(authority.diagnostic_opening_allowed(**(args | {field:False})))
        self.assertFalse(authority.diagnostic_opening_allowed(**(args | {'watch_revision':3})))
        self.assertFalse(authority.diagnostic_opening_allowed(**(args | {'incident_revision':2})))

    def test_execution_requires_exact_held_payment(self):
        args = dict(accepted_scope_revision=2,current_scope_revision=2,custody_current=True,
            buyer_id=uid(1),order_id=uid(2),watch_id=uid(3),quote_id=uid(4),quote_revision=1,total_minor=500000)
        payment = {k:args[k] for k in ('buyer_id','order_id','watch_id','quote_id','quote_revision','total_minor')}
        payment.update(currency='USD',state='paid_held',order_kind='job')
        self.assertTrue(authority.execution_allowed(**args,payment=payment))
        for revision in (None, 0, -1, True, 2.0, '2'):
            for field in ('accepted_scope_revision', 'current_scope_revision'):
                self.assertFalse(authority.execution_allowed(**(args | {field:revision}), payment=payment))
            self.assertFalse(authority.execution_allowed(**(args | {
                'accepted_scope_revision':revision, 'current_scope_revision':revision}), payment=payment))
        for kind in ('watch_sale', 'purchase', '', None):
            self.assertFalse(authority.execution_allowed(**args,payment=payment | {'order_kind':kind}))
        self.assertFalse(authority.execution_allowed(**args,
            payment={key:value for key,value in payment.items() if key!='order_kind'}))
        for state in ('unpaid','pending','unknown'):
            self.assertFalse(authority.execution_allowed(**args,payment=payment | {'state':state}))
        self.assertFalse(authority.execution_allowed(**(args | {'current_scope_revision':3}),payment=payment))
        self.assertFalse(authority.execution_allowed(**args,payment=payment | {'total_minor':499999}))

if __name__ == '__main__':
    unittest.main()
