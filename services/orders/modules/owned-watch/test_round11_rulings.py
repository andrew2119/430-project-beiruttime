import json
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import asyncpg
import pytest
from bt_contracts.orders.allocation.guarded_v3 import CurrentJobDecision, JobBinding
from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from bt_runtime.modules import discover

from service_app import customization_return, repair_continuity
from service_app.orders_kernel import lock_order, lock_watch

MODULES = Path(__file__).resolve().parents[1]


def load(name):
    return next(m for m in discover(MODULES) if m.id=='L24.owned-watch').load(name)


async def seed(pool, *, paid=False, approved=False):
    ids = [uuid4() for _ in range(14)]
    order, watch, listing, request, buyer, seller, org, brand, actor, quote, acceptance, receipt, attempt, posting = ids
    async with unit_of_work(pool) as tx:
        now = await tx.fetchval('SELECT clock_timestamp()')
        received_at = now-timedelta(hours=1)
        offer = {'state':'accepted','operation_id':str(acceptance),'request_id':str(request),'request_revision':2,
            'buyer_id':str(buyer),'organization_id':str(org),'offer_id':str(quote),'offer_revision':3,
            'policy_revision':4,'currency':'USD','amount_minor':2000,'decided_at':(now-timedelta(hours=2)).isoformat()}
        command = {'fee_acceptance_operation_id':str(acceptance)}
        await tx.execute('''INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode,status,
            source_id,source_kind,revision) VALUES($1,$2,$3,$4,1,'fixed','reserved',$5,'service_job',4)''',watch,listing,seller,org,order)
        await tx.execute('''INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,organization_id,quote_id,state,
            currency,total_minor,deadline,order_kind) VALUES($1,$2,$3,$4,$5,$6,$7,'awaiting_notification',
            'USD',2000,NULL,'service_job')''',order,watch,listing,buyer,seller,org,quote)
        await tx.execute('''INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)
            VALUES($1,$2,3,1,'brand',$3::jsonb)''',order,quote,json.dumps({'policy_revision':4,'assessment_fee_acceptance':offer,
            'currency':'USD','price_minor':2000,'buyer_fee_minor':0,'seller_commission_minor':100,'seller_net_minor':1900,
            'shipping_minor':0,'tax_minor':0,'payable_minor':2000}))
        await tx.execute('INSERT INTO l24_maintenance_assessments VALUES($1,$2,$3,2,$4,3,$5::jsonb)',
            order,uuid4(),request,brand,json.dumps(command))
        await tx.execute("INSERT INTO l24_maintenance_assessment_receipts VALUES($1,$2,$3,4,1,0,$4,'{}')",receipt,order,actor,received_at)
        await tx.execute('INSERT INTO l13_payment_recovery_assignments VALUES($1,$2)',order,uuid4())
        if approved or paid:
            confirmation = {'state':'confirmed','order_id':str(order),'watch_id':str(watch),'watch_revision':4,
                'request_id':str(request),'request_revision':2,'organization_id':str(org),'custody_receipt_id':str(receipt),
                'custody_receipt_revision':1,'incident_revision':0,'recorded_at':now.isoformat()}
            await tx.execute('INSERT INTO l24_assessment_checkout_approvals VALUES($1,$2,$3::jsonb)',order,receipt,json.dumps(confirmation))
        if paid:
            row = await tx.fetchrow('''INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,
                total_minor,route,reference,state) VALUES($1,$2,$3,$4,3,'USD',2000,'whish',$5,'confirmed') RETURNING *''',
                attempt,order,buyer,quote,'SIM-'+str(attempt))
            from pydantic_core import to_jsonable_python
            callback = {'status':'succeeded','code':'confirmed','paid':True,
                'attempt':to_jsonable_python(dict(row) | {'simulated':True})}
            # Callback projection is the actual payment port's closed set of fields.
            for key in ('created_at','updated_at'):
                callback['attempt'].pop(key,None)
            await tx.execute("INSERT INTO l13_journal_groups(id,order_id,attempt_id,currency,total_minor) VALUES($1,$2,$3,'USD',2000)",
                posting,order,attempt)
            await tx.executemany('INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)',
                [(posting,'simulated_clearing',2000),(posting,'buyer_held',-2000)])
            await tx.execute("UPDATE l08_orders SET state='paid_held' WHERE id=$1",order)
            callback_id = uuid4()
            await tx.execute('INSERT INTO l13_payment_callbacks(event_id,attempt_id,digest,outcome) VALUES($1,$2,$3,$4::jsonb)',
                callback_id,attempt,'a'*64,json.dumps(callback))
            await tx.execute('INSERT INTO l13_payment_origins VALUES($1,$2)',posting,callback_id)
            await tx.execute('INSERT INTO l24_assessment_intake_scopes VALUES($1,$2,$3,$4,$5,2,$6)',order,receipt,actor,org,watch,now)
    return SimpleNamespace(**dict(zip('order watch listing request buyer seller org brand actor quote acceptance receipt attempt posting'.split(),ids)),
        received_at=received_at)


def request_for(pool, raw, port=None):
    async def stream():
        yield raw[:57]
        yield raw[57:]
    return SimpleNamespace(stream=stream,app=SimpleNamespace(state=SimpleNamespace(pool=pool,intake_authority=port)))


def precharge_claim(s,decision):
    return dict(request_id=s.request,request_revision=2,organization_id=s.org,brand_id=s.brand,order_id=s.order,
        custody_receipt_id=s.receipt,custody_receipt_revision=1,watch_id=s.watch,watch_revision=4,incident_revision=0,
        operation_id=uuid4(),decision=decision)


def diagnosis_claim(s):
    opening = {'actor_id':s.actor,'organization_id':s.org,'order_id':s.order,'receipt_id':s.receipt,'receipt_revision':1,
        'watch_id':s.watch,'watch_revision':4,'incident_revision':0,'received_at':s.received_at,'current':True,
        'assigned':True,'permission':True,'customer_opening_permission':True,'accepted_assessment_fee':True,
        'customer_no_polish_acknowledged':True,'consent_revision':1,'accepted_terms_revision':1,'quote_id':s.quote,
        'quote_revision':3,'accepted_fee_minor':2000,'currency':'USD','maintenance_request_id':s.request,
        'reservation_input_watch_revision':3}
    commitment = {'order_id':s.order,'watch_id':s.watch,'buyer_id':s.buyer,'organization_id':s.org,'quote_id':s.quote,
        'quote_revision':3,'order_revision':1,'watch_revision':4,'state':'paid_held','current':True,'notified_at':None,'deadline':None}
    return dict(operation_id=uuid4(),case_id=uuid4(),request_id=s.request,session_id='assessor-session',assignment_revision=2,
        expected_revision=0,reviewed_intake={'intake_revision':1,'receipt_id':s.receipt,'receipt_revision':1,'watch_revision':4,
            'incident_revision':0},opening=opening,commitment=commitment)


@pytest.mark.asyncio
@pytest.mark.parametrize('purpose',['confirmed','rejected','diagnosis'])
async def test_assessment_write_fences_verify_and_hold_native_generations(database_url,monkeypatch,purpose):
    pool = await asyncpg.create_pool(database_url,min_size=1,max_size=1)
    try:
        diagnosis = purpose=='diagnosis'
        s = await seed(pool,paid=diagnosis)
        hold = load('assessment_write_fences.py:hold')
        endpoint = load('assessment_write_fences.py:diagnosis' if diagnosis else 'assessment_write_fences.py:precharge')
        monkeypatch.setitem(hold.__globals__,'service',lambda _request,audience: audience=='service-operations')
        identity = AsyncMock()
        maker = hold.__globals__['Diagnosis' if diagnosis else 'Precharge']
        claim = diagnosis_claim(s) if diagnosis else precharge_claim(s,purpose)
        port = SimpleNamespace(transport=SimpleNamespace(request_fence=identity))
        async def issue(binding,*,short=False,allowed=True):
            cutoff = await pool.fetchval("SELECT clock_timestamp()+interval '0.8 seconds'")
            identity.return_value = SimpleNamespace(held_until=cutoff-timedelta(seconds=1) if short else cutoff,
                result={'allowed':allowed})
            raw = maker(schema_version=1,hold_until=cutoff,binding=binding).model_dump_json().encode()
            return await endpoint(request_for(pool,raw,port)),sha256(raw).hexdigest(),cutoff
        if diagnosis:
            with pytest.raises(PublicError,match='assessment_write_fence_unavailable'):
                await issue(claim,short=True)
            with pytest.raises(PublicError,match='assessment_write_fence_unavailable'):
                await issue(claim,allowed=False)
            assert not await pool.fetchval('SELECT 1 FROM l24_assessment_write_bindings WHERE order_id=$1',s.order)
            identity.reset_mock()
        changed = claim | ({'commitment':claim['commitment'] | {'order_revision':2}} if diagnosis else {'watch_revision':5})
        response,digest,_ = await issue(changed)
        assert response.status_code==409 and json.loads(response.body)=={'binding_hash':digest,'status':'changed'}
        identity.assert_not_awaited()
        response,digest,cutoff = await issue(claim)
        assert response.status_code==200 and json.loads(response.body)=={'binding_hash':digest,'held_until':cutoff.isoformat()}
        if diagnosis:
            assert identity.await_args.args[1:]==('identity','/internal/v1/maintenance-diagnosis-grant-fences',{
                'actor_id':s.actor,'session_id':'assessor-session','organization_id':s.org,'brand_id':s.brand,'permission':'assess'})
            assert identity.await_args.kwargs=={'receipt':True,'required_through':cutoff}
        else:
            identity.assert_not_awaited()
        with pytest.raises(asyncpg.LockNotAvailableError):
            await pool.execute('UPDATE l08_orders SET revision=revision+1 WHERE id=$1',s.order)
        with pytest.raises(asyncpg.LockNotAvailableError):
            await pool.execute('UPDATE l08_watches SET revision=revision+1 WHERE id=$1',s.watch)
        if diagnosis:
            with pytest.raises(asyncpg.LockNotAvailableError):
                await pool.execute("UPDATE l13_payment_attempts SET state='held' WHERE id=$1",s.attempt)
            with pytest.raises(asyncpg.LockNotAvailableError):
                await pool.execute("UPDATE l13_payment_callbacks SET outcome='{}' WHERE attempt_id=$1",s.attempt)
        else:
            with pytest.raises(asyncpg.LockNotAvailableError):
                await pool.execute('INSERT INTO l24_assessment_checkout_approvals VALUES($1,$2,\'{}\')',s.order,s.receipt)
        await pool.execute('SELECT pg_sleep(GREATEST(0,extract(epoch FROM $1::timestamptz-clock_timestamp())))',cutoff)
        await pool.execute('UPDATE l08_orders SET revision=revision+1 WHERE id=$1',s.order)
        if diagnosis:
            response,digest,_ = await issue(claim)
            assert response.status_code==409 and json.loads(response.body)['binding_hash']==digest
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('paid',[False,True])
async def test_repair_carries_only_the_native_confirmed_posting(database_url,paid):
    pool = await asyncpg.create_pool(database_url,min_size=1,max_size=1)
    try:
        s = await seed(pool,paid=paid,approved=True)
        async with unit_of_work(pool) as tx:
            order = await lock_order(tx,s.order)
            watch = await lock_watch(tx,s.watch)
            binding = SimpleNamespace(order_kind='service_job',order_id=uuid4(),watch_id=s.watch,buyer_id=s.buyer,
                organization_id=s.org,request_id=s.request,request_revision=2)
            if paid:
                actual = await repair_continuity.authority_binding(tx,binding,watch,order)
                assert actual['assessment_fee_minor']==2000 and actual['assessment_offer_id']==s.quote
                assert actual['assessment_posting_id']==s.posting and 'assessment_duty_id' not in actual
                await tx.execute("UPDATE l13_payment_callbacks SET outcome='{}' WHERE attempt_id=$1",s.attempt)
            with pytest.raises(PublicError,match='^assessment_payment_required$'):
                await repair_continuity.authority_binding(tx,binding,watch,order)
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_fresh_c09_allocates_once_only_after_exact_terms_and_native_seller_base(database_url):
    from service_app.current_sources import JobSources

    pool = await asyncpg.create_pool(database_url,min_size=1,max_size=1)
    try:
        buyer,seller,receiver,brand,watch,listing,order,quote,request,base,operator = [uuid4() for _ in range(11)]
        binding = JobBinding(order_kind='customization_job',operation_key='cust-retained-terms',actor_id=receiver,
            organization_id=brand,order_id=order,watch_id=watch,expected_revision=2,source_id=uuid4(),source_revision=1,
            quote_id=quote,quote_revision=1,policy_revision=1,buyer_id=buyer,request_id=request,request_revision=1,
            assessment_id=uuid4(),assessment_revision=1,consent_revision=1,grant_id=uuid4(),grant_revision=1,
            accepted_terms_revision=1,accepted_line_ids=[uuid4()],total_minor=5000)
        proof = CurrentJobDecision(binding=binding,state='authorized',seller_id=seller,seller_type='brand',
            next_actor=operator,next_review_at=datetime.now(timezone.utc)+timedelta(days=1),
            money=dict(order_kind='customization_job',currency='USD',price_minor=5000,buyer_fee_minor=0,
                seller_commission_minor=250,seller_net_minor=4750,shipping_minor=0,tax_minor=0,
                payable_minor=5000,refundable_max_minor=5000))
        authority = JobSources(None,None)
        authority.decision=AsyncMock(return_value=proof)
        jobs = next(m for m in discover(MODULES) if m.id=='L13.allocation')
        allocate = jobs.load('jobs.py:allocate_job')
        await pool.execute('''INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,
            sale_mode,status,source_id,source_kind,revision) VALUES($1,$2,$3,$4,1,'seller_base','fenced',$5,
            'customization_seller_base',2)''',watch,listing,seller,brand,base)
        await pool.execute('''INSERT INTO l24_customization_seller_bases(operation_id,request_id,request_revision,
            buyer_id,brand_id,watch_id,watch_revision,source_revision,seller_actor_id,request,command,catalog_ack)
            VALUES($1,$2,1,$3,$4,$5,2,1,$6,$7::jsonb,'{}','{}')''',base,request,buyer,brand,watch,receiver,
            json.dumps({'physical_condition':{'condition':'Sealed case','accessories':['Box'],'custodian_id':str(receiver)}}))
        with pytest.raises(PublicError,match='^customization_return_terms_required$'):
            await allocate(pool,binding,request_id='native-c09-allocation',authority=authority)
        assert not await pool.fetchval('SELECT 1 FROM l08_orders WHERE id=$1',order)
        assert not await pool.fetchval('SELECT 1 FROM l13_job_grant_redemptions WHERE grant_id=$1',binding.grant_id)
        assert await pool.fetchval('SELECT source_id FROM l08_watches WHERE id=$1',watch)==base
        accepted = customization_return.Acceptance(**customization_return.scope(binding),terms={'mode':'deliver',
            'address':'Accepted buyer destination','recipient_id':buyer,'accepted_window_hours':168})
        await pool.execute('INSERT INTO l24_customization_return_acceptances VALUES($1,$2,$3,$4::jsonb,NULL)',
            buyer,binding.operation_key,order,accepted.model_dump_json())
        first = await allocate(pool,binding,request_id='native-c09-allocation',authority=authority)
        assert first==await allocate(pool,binding,request_id='native-c09-allocation',authority=authority)
        assert first['order']['id']==str(order)
        saved,anchor = await customization_return.current_return(pool,order)
        assert saved['terms']==accepted.terms.model_dump(mode='json') and saved['collection_site'] is None
        assert anchor=={'kind':'seller_base','operation_id':str(base),'source_revision':1,'custodian_id':str(receiver),
                        'condition':'Sealed case','accessories':['Box']}
        assert await pool.fetchval('SELECT count(*) FROM l08_orders WHERE watch_id=$1',watch)==1
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_customization_terms_bind_the_native_outside_anchor_and_execution_generation(database_url):
    pool = await asyncpg.create_pool(database_url,min_size=1,max_size=1)
    try:
        s = await seed(pool)
        async with unit_of_work(pool) as tx:
            order = uuid4()
            binding = JobBinding(order_kind='customization_job',operation_key='allocate-customization',actor_id=s.actor,
                organization_id=s.org,order_id=order,watch_id=s.watch,expected_revision=4,source_id=uuid4(),source_revision=1,
                quote_id=uuid4(),quote_revision=3,policy_revision=4,buyer_id=s.buyer,request_id=uuid4(),request_revision=2,
                assessment_id=uuid4(),assessment_revision=1,consent_revision=1,grant_id=uuid4(),grant_revision=1,
                accepted_terms_revision=1,accepted_line_ids=[uuid4()],total_minor=5000)
            assert await customization_return.acceptance_for(tx,binding) is None
            data = customization_return.Acceptance(**customization_return.scope(binding),terms={'mode':'collect',
                'address':'Brand reception','recipient_id':s.buyer,'accepted_window_hours':168})
            site = {'organization_id':str(s.org),'request_id':str(binding.request_id),'request_revision':2,
                'site_id':str(uuid4()),'site_revision':1,'address':'Brand reception'}
            await tx.execute('INSERT INTO l24_customization_return_acceptances VALUES($1,$2,$3,$4::jsonb,$5::jsonb)',s.buyer,
                binding.operation_key,order,data.model_dump_json(),json.dumps(site))
            catalog = SimpleNamespace(request_fence=AsyncMock(return_value=site))
            exact = await customization_return.acceptance_for(tx,binding,catalog)
            assert catalog.request_fence.await_args.args[1:]==('catalog','/internal/v1/customization-collection-site-fences',{
                'organization_id':s.org,'request_id':binding.request_id,'request_revision':2})
            for change in ({'address':'Another site'},{'site_revision':2}):
                catalog.request_fence.return_value = site | change
                with pytest.raises(PermissionError,match='customization_collection_site_changed'):
                    await customization_return.acceptance_for(tx,binding,catalog)
            with pytest.raises(PermissionError,match='customization_return_terms_changed'):
                await customization_return.acceptance_for(tx,binding.model_copy(update={'quote_revision':4}),catalog)
            await tx.execute('UPDATE l08_orders SET buyer_returned_at=clock_timestamp() WHERE id=$1',s.order)
            await tx.execute('''INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,organization_id,quote_id,state,
                currency,total_minor,order_kind) VALUES($1,$2,$3,$4,$5,$6,$7,'awaiting_notification','USD',5000,'customization_job')''',
                order,s.watch,s.listing,s.buyer,s.seller,s.org,binding.quote_id)
            await tx.execute('INSERT INTO l13_job_bindings VALUES($1,$2::jsonb)',order,binding.model_dump_json())
            economics = {'price_minor':5000,'buyer_fee_minor':0,'seller_commission_minor':250,'seller_net_minor':4750,
                'shipping_minor':0,'tax_minor':0,'payable_minor':5000,'policy_revision':4,'currency':'USD'}
            await tx.execute('INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot) '
                "VALUES($1,$2,3,1,'brand',$3::jsonb)",order,binding.quote_id,json.dumps(economics))
            watch = await lock_watch(tx,s.watch)
            assert await customization_return.anchor_for(tx,binding,watch,None) is None
            evidence_id = uuid4()
            expected = {'kind':'outside_intake','operation_id':str(s.receipt),'watch_id':str(s.watch),'watch_revision':4,
                'request_id':str(binding.request_id),'request_revision':2,'buyer_id':str(s.buyer),'organization_id':str(s.org),
                'signer_id':str(s.actor),'recipient_id':str(s.actor),'order_id':None,'received_at':s.received_at.isoformat(),
                'physical_condition':{'condition':'Unchanged','accessories':[]}}
            await tx.execute('INSERT INTO l24_service_watch_evidence VALUES($1,$2,$3::jsonb,$4)',
                evidence_id,s.receipt,json.dumps(expected),s.actor)
            await tx.execute('''INSERT INTO l24_customization_intake_receipts VALUES($1,$2,2,$3,$4,$5,$6,$7,4,1,$8,$9)''',
                s.receipt,binding.request_id,s.watch,s.buyer,s.org,s.received_at,s.actor,evidence_id,'b'*64)
            await tx.execute('INSERT INTO l24_customization_confirmed_orders VALUES($1,$2,1)',order,s.receipt)
            anchor = await customization_return.anchor_for(tx,binding,watch,None)
            assert anchor['receipt_id']==str(s.receipt) and anchor['custodian_id']==str(s.actor)
            assert (anchor['condition'],anchor['accessories'])==('Unchanged',[])
            await customization_return.retain(tx,binding,exact,anchor)
            await tx.execute('UPDATE l08_watches SET source_id=$1,revision=5 WHERE id=$2',order,s.watch)
            current, native = await customization_return.current_return(tx,order)
            assert current['terms']==data.terms.model_dump(mode='json') and native==anchor
            await tx.execute("UPDATE l08_orders SET state='awaiting_payment',notified_at=clock_timestamp()-interval '3 days',"
                             "deadline=clock_timestamp()-interval '1 day' WHERE id=$1",order)
        worker = next(m for m in discover(MODULES) if m.id=='L08.allocation').load('workers.py:expire')
        assert await worker(pool)==1
        async with unit_of_work(pool) as tx:
            expired = await lock_order(tx,order)
            held = await lock_watch(tx,s.watch)
            assert expired['state']=='expired_fenced' and (held['status'],held['source_id'],held['revision'])==('reserved',order,5)
            assert not await tx.fetchval('SELECT 1 FROM l13_unpaid_release_receipts WHERE order_id=$1',order)
            assert not await tx.fetchval('SELECT 1 FROM l24_d24_requests WHERE order_id=$1',order)
            cancellations = next(m for m in discover(MODULES) if m.id=='L13.cancellations')
            decide = cancellations.load('native.py:apply')
            cancellation = SimpleNamespace(operation_id=uuid4())
            await tx.execute("INSERT INTO l24_d24_requests(order_id,operation_id,command) VALUES($1,$2,'{}')",
                order,cancellation.operation_id)
            await decide(tx,await lock_order(tx,order),cancellation,SimpleNamespace())
            instruction = await tx.fetchrow('SELECT * FROM l24_d24_return_instructions WHERE order_id=$1',order)
            assert instruction and instruction['recipient_id']==s.buyer
            assert not await tx.fetchval('SELECT 1 FROM l24_d24_decisions WHERE order_id=$1',order)
        custody = next(m for m in discover(MODULES) if m.id=='L24.custody')
        Facts = custody.load('domain.py:Facts')
        Context = custody.load('domain.py:Context')
        ApprovedReturn = custody.load('domain.py:ApprovedReturn')
        repository = custody.load('postgres.py:PostgresCustody')
        digest = custody.load('domain.py:proof_digest')
        operation = str(uuid4())
        proof = {'watch_id':str(s.watch),'recipient':str(s.buyer),'condition':'Unchanged','accessories':[],
            'location':'Brand reception','address':'Brand reception','received_at':datetime.now(timezone.utc).isoformat(),
            'signed_handoff':True,'source':'approved_proof','return_mode':'collect','return_address':'Brand reception'}
        facts = Facts(str(order),str(s.watch),5,1,str(binding.quote_id),3,4,'job',str(s.buyer),str(s.seller),str(s.actor),
            (str(s.buyer),),(),'Unchanged','Brand reception',str(s.seller),permitted_actions=('return_receipt',),
            customization_custody=anchor,job_return_mode='collect',unpaid_customization_return=True,
            approved_proof_operation=operation,approved_proof_digest=digest(proof),
            approved_return=ApprovedReturn(operation_id=str(instruction['instruction_id']),revision=1,recipient=str(s.buyer)))
        command = {'schema_version':'custody.v1','action':'return_receipt','operation_id':operation,'subject_id':str(order),
            'watch_id':str(s.watch),'watch_revision':5,'source_revision':1,'quote_id':str(binding.quote_id),
            'quote_revision':3,'policy_revision':4,'expected_revision':0,'actor_id':str(s.buyer),'organization_id':None,'proof':proof}
        result = await repository(pool,SimpleNamespace(for_command=AsyncMock(return_value=facts))).execute(Context(str(s.buyer),None),command)
        assert result['state']=='returned' and result['from_actor']==str(s.actor) and result['to_actor']==str(s.buyer)
        async with unit_of_work(pool) as tx:
            await decide(tx,await lock_order(tx,order),cancellation,SimpleNamespace())
            closed = json.loads(await tx.fetchval('SELECT decision FROM l24_d24_decisions WHERE order_id=$1',order))
            assert closed['return_operation_id']==operation and closed['phase']=='unpaid' and closed['refund_job_minor']==0
            assert await tx.fetchval('SELECT status FROM l08_watches WHERE id=$1',s.watch)=='buyer_owned'
            with pytest.raises(ConnectionError,match='customization_return_generation_changed'):
                await customization_return.current_return(tx,order)
        invoke = custody.load('native_routes.py:invoke')
        provider = AsyncMock(side_effect=AssertionError('closed history must not call current authority'))
        app = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=pool,custody_current_reader=provider)))
        claimant = SimpleNamespace(actor=SimpleNamespace(subject_id=s.buyer,organization_id=None),roles=['buyer'])
        for fresh in (await invoke(app,claimant,'lookup',order_id=str(order),operation_id=operation),
                      await invoke(app,claimant,'execute',command=command)):
            assert fresh.status_code==200 and json.loads(fresh.body)['result']==result
        changed_proof = proof | {'condition':'Different'}
        assert (await invoke(app,claimant,'execute',command=command | {'proof':changed_proof})).status_code==409
        claimant.roles = []
        assert (await invoke(app,claimant,'lookup',order_id=str(order),operation_id=operation)).status_code==404
        assert (await invoke(app,claimant,'execute',command=command)).status_code==404
        claimant.roles=['buyer']
        claimant.actor.subject_id=uuid4()
        assert (await invoke(app,claimant,'lookup',order_id=str(order),operation_id=operation)).status_code==404
        assert await pool.fetchval('SELECT count(*) FROM l24_custody_operations WHERE order_id=$1',str(order))==1
        provider.assert_not_awaited()
    finally:
        await pool.close()


@pytest.mark.asyncio
async def test_expired_platform_customization_restores_the_original_buyer_title(database_url):
    pool = await asyncpg.create_pool(database_url,min_size=1,max_size=1)
    try:
        order,sale,watch,listing,buyer,seller,org,brand,assessor,quote,request,purchase,attempt,posting,callback = (
            uuid4() for _ in range(15))
        sale_quote = uuid4()
        receipt = str(uuid4())
        binding = JobBinding(order_kind='customization_job',operation_key='platform-base',actor_id=assessor,
            organization_id=brand,order_id=order,watch_id=watch,expected_revision=4,source_id=uuid4(),source_revision=1,
            quote_id=quote,quote_revision=1,policy_revision=1,buyer_id=buyer,request_id=request,request_revision=1,
            assessment_id=uuid4(),assessment_revision=1,consent_revision=1,grant_id=uuid4(),grant_revision=1,
            accepted_terms_revision=1,accepted_line_ids=[uuid4()],total_minor=5000)
        async with unit_of_work(pool) as tx:
            await tx.execute('''INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,
                sale_mode,status,source_id,source_kind,revision) VALUES($1,$2,$3,$4,1,'fixed','reserved',$5,'sale',4)''',
                watch,listing,seller,org,sale)
            await tx.execute('''INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,organization_id,quote_id,
                state,currency,total_minor,order_kind) VALUES($1,$2,$3,$4,$5,$6,$7,'awaiting_payment','USD',10000,'sale')''',
                sale,watch,listing,buyer,seller,org,sale_quote)
            await tx.execute('INSERT INTO l13_payment_recovery_assignments VALUES($1,$2)',sale,uuid4())
            await tx.execute('''INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,
                total_minor,route,reference,state) VALUES($1,$2,$3,$4,1,'USD',10000,'whish',$5,'confirmed')''',
                attempt,sale,buyer,sale_quote,'SIM-'+str(attempt))
            await tx.execute("INSERT INTO l13_journal_groups(id,order_id,attempt_id,currency,total_minor) VALUES($1,$2,$3,'USD',10000)",
                posting,sale,attempt)
            await tx.executemany('INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)',
                [(posting,'simulated_clearing',10000),(posting,'buyer_held',-10000)])
            await tx.execute("UPDATE l08_orders SET state='paid_held' WHERE id=$1",sale)
            await tx.execute("INSERT INTO l13_payment_callbacks(event_id,attempt_id,digest,outcome) VALUES($1,$2,$3,'{}')",
                callback,attempt,'a'*64)
            await tx.execute('INSERT INTO l13_payment_origins VALUES($1,$2)',posting,callback)
            observed = dict(receipt_id=receipt,watch_id=str(watch),state='received',held=False,from_actor=str(seller),
                to_actor=str(buyer),custodian=str(buyer),proof={'condition':'Original polish','accessories':['Papers']})
            await tx.execute("INSERT INTO l24_custody_operations(operation_id,order_id,revision,request,result) VALUES($1,$2,1,'{}',$3)",
                receipt,str(sale),json.dumps(observed))
            await tx.execute('INSERT INTO l24_custody_origins(operation_id) VALUES($1)',receipt)
            await tx.execute('''INSERT INTO l24_owned_watch_operations(operation_id,request_id,request_revision,buyer_id,
                sale_order_id,watch_id,watch_revision,receipt_id,source_revision,command,catalog_ack)
                VALUES($1,$2,1,$3,$4,$5,4,$6,1,$7::jsonb,'{}')''',purchase,request,buyer,sale,watch,receipt,
                json.dumps({'brand_id':str(brand)}))
            anchor = await customization_return.anchor_for(tx,binding,await lock_watch(tx,watch),sale)
            assert anchor['custodian_id']==str(buyer) and (anchor['condition'],anchor['accessories'])==('Original polish',['Papers'])
            await tx.execute('UPDATE l08_orders SET commitment_successor_id=$2 WHERE id=$1',sale,order)
            await tx.execute('''INSERT INTO l08_orders(id,watch_id,listing_id,buyer_id,seller_id,organization_id,quote_id,
                state,currency,total_minor,order_kind,notified_at,deadline)
                VALUES($1,$2,$3,$4,$5,$6,$7,'awaiting_payment','USD',5000,'customization_job',
                clock_timestamp()-interval '3 days',clock_timestamp()-interval '1 day')''',order,watch,listing,buyer,seller,brand,quote)
            await tx.execute('INSERT INTO l13_job_bindings VALUES($1,$2::jsonb)',order,binding.model_dump_json())
            accepted = customization_return.Acceptance(**customization_return.scope(binding),terms={'mode':'deliver',
                'address':'Buyer destination','recipient_id':buyer,'accepted_window_hours':168})
            await tx.execute('INSERT INTO l24_customization_return_acceptances VALUES($1,$2,$3,$4::jsonb,NULL)',
                buyer,binding.operation_key,order,accepted.model_dump_json())
            await customization_return.retain(tx,binding,accepted,anchor)
            await tx.execute("UPDATE l08_watches SET source_id=$1,source_kind='customization_job',revision=5 WHERE id=$2",order,watch)
        expire = next(m for m in discover(MODULES) if m.id=='L08.allocation').load('workers.py:expire')
        assert await expire(pool)==1
        assert await pool.fetchval('SELECT state FROM l08_orders WHERE id=$1',order)=='expired_released'
        assert await pool.fetchval('SELECT origin FROM l13_unpaid_release_receipts WHERE order_id=$1',order)=='expiry'
        row = await pool.fetchrow('SELECT status,source_id,revision FROM l08_watches WHERE id=$1',watch)
        assert tuple(row.values())==('buyer_owned',None,6)
    finally:
        await pool.close()


@pytest.mark.asyncio
@pytest.mark.parametrize('case',['recorded','lost_reply','contention','restart','superseded','binding_conflict','advance','commit_cutoff'])
async def test_d24_freeze_verifies_commit_and_delivers_exact_outbox_outcome(database_url,monkeypatch,case):
    from base64 import b64decode
    from contextlib import asynccontextmanager
    from bt_contracts.orders.cancellations.v1 import Command
    from fastapi import HTTPException
    from httpx import Response
    from service_app import d24_work_freeze

    pool = await asyncpg.create_pool(database_url,min_size=1,max_size=1)
    monitor = await asyncpg.connect(database_url)
    try:
        s = await seed(pool,paid=True)
        job,job_operation = uuid4(),str(uuid4())
        allocation = JobBinding(order_kind='service_job',operation_key='paid-repair',actor_id=s.actor,organization_id=s.org,
            order_id=s.order,watch_id=s.watch,expected_revision=3,source_id=uuid4(),source_revision=2,quote_id=s.quote,
            quote_revision=3,policy_revision=4,buyer_id=s.buyer,request_id=s.request,request_revision=2,assessment_id=uuid4(),
            assessment_revision=1,consent_revision=1,grant_id=uuid4(),grant_revision=1,accepted_terms_revision=1,
            accepted_line_ids=[uuid4()],total_minor=2000)
        await pool.execute('INSERT INTO l13_job_bindings VALUES($1,$2::jsonb)',s.order,allocation.model_dump_json())
        await pool.execute('''INSERT INTO l21_brand_jobs(id,order_id,watch_id,quote_id,quote_revision,assignee_id,
            source_revision,binding) VALUES($1,$2,$3,$4,3,$5,1,$6::jsonb)''',job,s.order,s.watch,s.quote,str(s.actor),
            json.dumps({'operation_id':job_operation}))
        native_job = {'state':'authorized','job_id':str(job),'kind':'repair','subject_id':str(s.buyer),'watch_id':str(s.watch),
            'quote_id':str(s.quote),'quote_revision':3,'policy_revision':4,'organization_id':str(s.org),
            'assignee_id':str(s.actor),'source_revision':1}
        await pool.execute("INSERT INTO l21_brand_job_operations VALUES($1,'{}',$2,$3::jsonb)",job_operation,job,json.dumps(native_job))
        command = Command(operation_id=uuid4(),subject_id=s.order,watch_id=s.watch,organization_id=None,
                          expected_revision=1,action='request',reason='Repair cancelled by buyer')
        original = command
        actor = SimpleNamespace(actor=SimpleNamespace(subject_id=s.buyer,organization_id=None),roles=['buyer'])
        cancelled = next(m for m in discover(MODULES) if m.id=='L13.cancellations')
        submit = cancelled.load('native.py:submit')
        respond = cancelled.load('routes.py:respond')
        unavailable, conflict = (submit.__globals__[name] for name in ('Unavailable','Conflict'))
        seen, delivered, deferred = [],[],[]
        remote = {}
        reorder = case=='advance'

        async def near_cutoff(tx):
            return await tx.fetchval("SELECT clock_timestamp()+interval '0.75 seconds'")
        monkeypatch.setattr(d24_work_freeze,'cutoff_at',near_cutoff)

        async def peer(method,path,*,headers,**options):
            assert method=='POST' and headers['Authorization']=='Signed Orders'
            busy = Response(409,headers={'Retry-After':'1'})
            if path==d24_work_freeze.FREEZE:
                content = options['content']
                digest = sha256(content).hexdigest()
                if remote.get(digest)=='aborted':
                    return Response(409,json={'reason':'d24_freeze_superseded'})
                prepared = await monitor.fetchrow('SELECT raw,state FROM l24_d24_work_freeze_outbox WHERE binding_hash=$1',digest)
                assert prepared['raw']==content and prepared['state']=='prepared'
                assert not await monitor.fetchval('SELECT 1 FROM l24_d24_requests WHERE order_id=$1',s.order)
                payload = json.loads(content)
                assert payload['binding']=={'allocation':allocation.model_dump(mode='json'),'job_id':str(job),
                    'job_receipt':native_job,'cancellation_operation_id':str(command.operation_id),'rule':'D24',
                    'order_revision':command.expected_revision}
                seen.append(digest)
                proof = {'binding_hash':digest,'held_until':payload['hold_until'],'result':{'work_revision':4}}
                if len(seen)==1 and case in ('contention','advance'):
                    return busy
                if case=='binding_conflict':
                    return Response(409,json={'reason':'d24_freeze_binding_conflict'})
                if len(seen)==1 and case=='superseded':
                    remote[digest]='aborted'
                    return Response(409,json={'reason':'d24_freeze_superseded'})
                remote[digest]='prepared'
                return Response(503) if case=='lost_reply' and len(seen)==1 else Response(200,json=proof)
            assert path==d24_work_freeze.OUTCOME
            value = options['json']
            digest = value['binding_hash']
            sent = await monitor.fetchrow('SELECT operation_id,raw FROM l24_d24_work_freeze_outbox WHERE binding_hash=$1',digest)
            actual = await monitor.fetchval('SELECT operation_id FROM l24_d24_requests WHERE order_id=$1',s.order)
            aborted = value['outcome']=='aborted'
            assert actual==(None if aborted else sent['operation_id'])
            assert {k:v for k,v in value.items() if k!='fence_request'}=={'organization_id':str(s.org),'job_id':str(job),
                'cancellation_operation_id':str(sent['operation_id']),'binding_hash':digest,
                'outcome':'aborted' if aborted else 'recorded'}
            if aborted:
                assert b64decode(value['fence_request'],validate=True)==sent['raw']
            else:
                assert 'fence_request' not in value
            delivered.append(digest)
            if case=='binding_conflict':
                return Response(409,json={'reason':'d24_freeze_binding_conflict'})
            if delivered.count(digest)==1:
                return busy
            revision = 4 if remote.get(digest)=='prepared' else None
            remote[digest]=value['outcome']
            return Response(200,json={'acknowledged':True,'work_revision':revision})

        def new_transport():
            return SimpleNamespace(client=lambda dest:SimpleNamespace(request=peer),headers=lambda dest:{'Authorization':'Signed Orders'})
        transport = new_transport()
        app = SimpleNamespace(pool=pool,service_job_authority=SimpleNamespace(transport=transport))
        if case=='restart':
            async with unit_of_work(pool) as tx:
                locked = await lock_order(tx,s.order)
                await d24_work_freeze.prepare(tx,locked,command,await d24_work_freeze.scope(tx,locked,command))
            # A process can exit with a durable prepare but before a single network attempt.
            app.service_job_authority.transport = transport = new_transport()
            assert not seen
        elif case=='commit_cutoff':
            native_recorded = d24_work_freeze.recorded
            async def past_commit(tx,order_id,operation_id,proof):
                await native_recorded(tx,order_id,operation_id,proof)
                await tx.execute('''SELECT pg_sleep(GREATEST(0,extract(epoch FROM held_until-clock_timestamp())+0.02))
                    FROM l24_d24_work_freeze_outbox WHERE binding_hash=$1''',proof[0])
            monkeypatch.setattr(d24_work_freeze,'recorded',past_commit)
            @asynccontextmanager
            async def observe_commit(pool):
                try:
                    async with unit_of_work(pool) as tx:
                        yield tx
                except asyncpg.LockNotAvailableError as error:
                    deferred.append(error.sqlstate)
                    raise
            monkeypatch.setitem(submit.__globals__,'unit_of_work',observe_commit)
            with pytest.raises(HTTPException) as failure:
                await respond(submit(app,command,actor))
            assert (failure.value.status_code,failure.value.detail)==(503,'resolve_same_operation')
            assert deferred==['55P03']
        elif case=='recorded':
            result = await submit(app,command,actor)
            assert json.loads(result.body)['operation_id']==str(command.operation_id)
        else:
            with pytest.raises(unavailable):
                await submit(app,command,actor)

        row = await pool.fetchrow('SELECT * FROM l24_d24_work_freeze_outbox WHERE order_id=$1',s.order)
        digest,cutoff = row['binding_hash'],row['held_until']
        assert not row['acknowledged']
        if case!='recorded':
            assert row['state']=='prepared' and row['work_revision'] is None
            assert not await pool.fetchval('SELECT 1 FROM l24_d24_requests WHERE order_id=$1',s.order)
            if case=='superseded':
                assert row['peer_superseded']
                with pytest.raises(unavailable):
                    await submit(app,command,actor)
                assert seen==[digest]
            if case!='commit_cutoff':
                await d24_work_freeze.deliver_one(pool,transport)
                assert not delivered
            await pool.execute('SELECT pg_sleep(GREATEST(0,extract(epoch FROM $1::timestamptz-clock_timestamp())))',cutoff)
        else:
            assert row['state']=='recorded' and row['work_revision']==4

        if case=='restart':
            async with unit_of_work(pool) as tx:
                savepoint = tx.transaction()
                await savepoint.start()
                try:
                    await tx.execute('INSERT INTO l24_d24_requests(order_id,operation_id,command) VALUES($1,$2,$3::jsonb)',
                        s.order,command.operation_id,command.model_dump_json())
                    assert await d24_work_freeze.classify_outcome(tx,s.order,digest) is None
                finally:
                    await savepoint.rollback()
            assert not delivered
        await d24_work_freeze.deliver_one(pool,transport)
        assert not await pool.fetchval('SELECT acknowledged FROM l24_d24_work_freeze_outbox WHERE binding_hash=$1',digest)
        await pool.execute('UPDATE l24_d24_work_freeze_outbox SET next_attempt_at=clock_timestamp() WHERE binding_hash=$1',digest)
        await d24_work_freeze.deliver_one(pool,transport)
        assert delivered==[digest,digest]
        after = await pool.fetchrow('SELECT state,acknowledged,outcome_work_revision FROM l24_d24_work_freeze_outbox WHERE binding_hash=$1',digest)
        if case=='binding_conflict':
            assert tuple(after.values())==('aborted',False,None)
            with pytest.raises(unavailable):
                await submit(app,command,actor)
            assert await pool.fetchval('SELECT count(*) FROM l24_d24_work_freeze_outbox WHERE order_id=$1',s.order)==1
            return
        expected_revision = 4 if case in ('recorded','lost_reply','commit_cutoff') else None
        assert tuple(after.values())==('recorded' if case=='recorded' else 'aborted',True,expected_revision)
        if case in ('recorded','commit_cutoff'):
            return
        if reorder:
            await pool.execute('UPDATE l08_orders SET revision=2 WHERE id=$1',s.order)
            with pytest.raises(conflict):
                await submit(app,original,actor)
            with pytest.raises(conflict):
                await submit(app,original.model_copy(update={'expected_revision':2}),actor)
            command = original.model_copy(update={'expected_revision':2,'operation_id':uuid4()})
        if case=='superseded':
            with pytest.raises(conflict):
                await submit(app,original.model_copy(update={'operation_id':uuid4()}),actor)
        result = await submit(app,command,actor)
        assert json.loads(result.body)['operation_id']==str(command.operation_id)
        history = await pool.fetch('SELECT binding_hash,operation_id,state FROM l24_d24_work_freeze_outbox WHERE order_id=$1 ORDER BY held_until',s.order)
        assert len(history)==2 and tuple(history[0].values())==(digest,original.operation_id,'aborted')
        assert history[1]['binding_hash']!=digest and history[1]['operation_id']==command.operation_id and history[1]['state']=='recorded'
        late = await peer('POST',d24_work_freeze.FREEZE,headers={'Authorization':'Signed Orders'},content=row['raw'])
        assert late.status_code==409 and late.json()=={'reason':'d24_freeze_superseded'}
        assert remote[history[1]['binding_hash']]=='prepared'
    finally:
        await monitor.close()
        await pool.close()
