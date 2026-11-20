import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {main,prepareBindings,connectedCases,executeCase,run,validateRecipe} from './runner.mjs';
import {captureRequest,inspectPrivateState,matchesPath,retainedPrivateState,sendCommand} from './page.mjs';
import {scenarioRules,scenarioFacts} from './scenarios.mjs';
import {createPaths,createRecoveryPaths,dtoAdapters,matchesDenial,matchesStaleTimeline,matchesStaleWrite,timeoutState,reconcileDto,sameGuardState} from './adapters.mjs';
const bidId = number => '00000000-0000-4000-8000-' + String(number).padStart(12,'0');
const bidActor = bidId(2);
const bidAuction = bidId(3);
const bidOperation = bidId(4);
const bidTerms = {quote_id:bidId(5),expected_revision:2};
const bidRead = {schema_version:2,organization_id:null,...bidTerms,
  watch_id:'00000000-0000-4000-8000-000000000001',quote_revision:1,policy_revision:'test-policy',
  pending_reason:null,next_actor:null,next_review_at:null};
const bidInput = {fee_quote_id:bidTerms.quote_id,expected_revision:bidTerms.expected_revision,amount_minor:100};
const lateResponse = {steps:[{action:'click',selector:'#refresh-private'}]};
const retention = file => ({file,password:'#password',options:['#option'],filters:['#filter'],step:'[data-step]',operationReference:'#operation',query:['draft']});
const consentTerms = {request_id:'test-request-draft',brand_id:'test-brand',request_revision:2};
const draftAuthority = {approved:false,payment_authority:false};
const listingFacts = {brand:'test brand',model:'test model',reference:'test-reference',year:null,
  condition:'',component_wear:{case:'test wear'},location:'',included:[],no_documents:true,
  modified:null,modifications:[],ownership_confirmed:false,sale_mode:'fixed_price',currency:'USD',price_minor:100};
const draftInput = {kind:'customization',watch_context:'owned_watch',watch_reference:'test watch',
  scope_intent:'test scope',notes:'test new notes',options:{dial:'test dial'},brand_id:null};
const bidIdentity = async () => ({actorId:bidActor,signedIn:true});
const identity=async()=>({actorId:'test-person',signedIn:true});
function recipe(row) {
  return {steps:[{action:'navigate',path:'/account'},{action:'click',selector:'button'}],
    assertions:[{selector:'h1',text:'Current record'}],reconcile:[{action:'reload'}],
    proof:{actorId:'test-person',path:'/write',reconcilePath:'/read',status:200,reconcileStatus:200}};
}
test('preparation binds every cell and fails closed on a missing scenario',async()=>{
  const seen=[];
  await assert.rejects(prepareBindings({runDir:'/tmp/test-run',origin:'http://127.0.0.1:3000',context:{identity,
    recipeFor:row=>{seen.push(row.id);return recipe(row);}}}),/scenario-actions-missing/);
  assert.ok(seen.length>1);
  await assert.rejects(prepareBindings({runDir:'/tmp/test-run',origin:'http://127.0.0.1:3000',context:{identity}}),/scenario-capability-missing/);
  assert.deepEqual(Object.keys(dtoAdapters),['bid','sell','customize','service','consent','pay','track','dispute']);
});
test('header capture retains the real key and JSON body without requiring an editable field',()=>{
  const captured=captureRequest({method:'POST',headers:{'Idempotency-Key':'test-operation','Content-Type':'application/json'},postData:'{"expected_revision":1}'},9);
  assert.equal(captured.requestHeaders['idempotency-key'],'test-operation');
  assert.deepEqual(captured.requestBody,{expected_revision:1});
  assert.equal(captured.sequence,9);
  assert.equal(captureRequest({method:'POST',headers:{},postData:'test-binary'},1).requestBody,undefined);
});

test('bid confirmation requires an accepted write and every published lookup field', () => {
  const proof = {actorId:bidActor,status:200,reconcileStatus:200,...dtoAdapters.bid};
  const session = {actorId:proof.actorId,signedIn:true};
  const operation = bidOperation;
  const auction = bidAuction;
  const write = {method:'POST',status:200,requestBody:bidInput,requestHeaders:{'idempotency-key':operation},
    body:{status:'succeeded',code:'accepted',operation_id:operation,auction_id:auction,revision:3}};
  const first = reconcileDto(write,proof,'bid',null,session);
  assert.ok(first);
  for (const code of ['denied','pending',undefined]) {
    assert.equal(reconcileDto({...write,body:{...write.body,code}},proof,'bid',null,session),null);
  }

  const body = {...bidRead,operation_id:operation,actor_id:session.actorId,subject_id:auction,revision:3,state:'accepted'};
  const read = body => reconcileDto({method:'GET',status:200,body},proof,'bid',first,session);
  assert.deepEqual(read(body),first);
  for (const field of Object.keys(body)) {
    const incomplete = {...body};
    delete incomplete[field];
    assert.equal(read(incomplete),null,field);
  }
  for (const changes of [{watch_id:'test-invalid-id'},{quote_revision:'1'},{quote_revision:0},
    {policy_revision:''},{policy_revision:'x'.repeat(101)},{pending_reason:false},
    {next_actor:'test-invalid-id'},{next_review_at:'2027-01-05T12:00:00+01:00'},
    {next_review_at:'2027-02-30T12:00:00Z'},
    {undeclared_field:'test-private'}]) {
    assert.equal(read({...body,...changes}),null);
  }
  for (const field of ['operation_id','actor_id','subject_id','quote_id']) {
    const malformed = {...body,[field]:'test-invalid-id'};
    const binding = {...first,operation_id:malformed.operation_id,actor_id:malformed.actor_id,
      resource_id:malformed.subject_id,bid:{...first.bid,quote_id:malformed.quote_id}};
    assert.equal(reconcileDto({method:'GET',status:200,body:malformed},
      {...proof,actorId:binding.actor_id},'bid',binding,{...session,actorId:binding.actor_id}),null,field);
  }
});

test('published write and read shapes bind private resources and reject drift',()=>{
  const proof={actorId:'test-person',status:200,reconcileStatus:200,...dtoAdapters.customize};
  const draft = {...draftInput,...draftAuthority,status:'draft',id:'test-draft',revision:2};
  const mutation={method:'PATCH',status:200,requestHeaders:{'Idempotency-Key':'test-operation'},
    requestBody:{...draftInput,expected_revision:1},body:{status:'succeeded',draft}};
  const first=reconcileDto(mutation,proof,'customize',null,{actorId:'test-person',signedIn:true});
  assert.equal(first.operation_id,'test-operation');
  const read={method:'GET',status:200,body:draft};
  assert.deepEqual(reconcileDto(read,proof,'customize',first,{actorId:'test-person',signedIn:true}),first);
  for (const drift of [{id:'test-other'},{revision:3},{notes:'test old notes'},
    {options:{dial:'test other dial'}},{watch_reference:'test other watch'}]) {
    assert.equal(reconcileDto({...read,body:{...draft,...drift}},proof,'customize',first,
      {actorId:'test-person',signedIn:true}),null);
  }
  assert.equal(reconcileDto({...mutation,body:{...mutation.body,draft:{...draft,notes:'test old notes'}}},
    proof,'customize',null,{actorId:'test-person',signedIn:true}),null);
  for (const key of Object.keys(draftAuthority)) {
    for (const invalid of [true,undefined]) {
      const draft = {...mutation.body.draft,[key]:invalid};
      assert.equal(reconcileDto({...mutation,body:{...mutation.body,draft}},proof,'customize',null,
        {actorId:'test-person',signedIn:true}),null);
      assert.equal(reconcileDto({...read,body:{...read.body,[key]:invalid}},proof,'customize',first,
        {actorId:'test-person',signedIn:true}),null);
    }
  }
  assert.equal(reconcileDto(mutation,proof,'customize',null,{actorId:'test-other',signedIn:true}),null);
  assert.equal(reconcileDto({...mutation,requestHeaders:{}},proof,'customize',null,{actorId:'test-person',signedIn:true}),null);
});

test('configuration-backed draft saves allow source-supplied fields and verify the saved selections', () => {
  const proof = {actorId:'test-person',status:200,reconcileStatus:200,...dtoAdapters.customize};
  const session = {actorId:proof.actorId,signedIn:true};
  const configuration = {configuration_id:'00000000-0000-4000-8000-000000000001',configuration_revision:1};
  const draft = {...draftInput,...configuration,...draftAuthority,id:'test-draft',revision:1,status:'draft',
    brand_id:'00000000-0000-4000-8000-000000000002',options:{...draftInput.options,color:'test color'}};
  const write = {method:'POST',status:200,requestHeaders:{'idempotency-key':'test-operation'},
    requestBody:{...draftInput,...configuration},body:{status:'succeeded',draft}};
  const first = reconcileDto(write,proof,'customize',null,session);
  assert.ok(first);
  const read = body => reconcileDto({method:'GET',status:200,body},proof,'customize',first,session);
  assert.deepEqual(read(draft),first);
  assert.equal(read({...draft,options:draftInput.options}),null);
  assert.equal(reconcileDto({...write,body:{...write.body,draft:{...draft,options:{dial:'test other dial'}}}},
    proof,'customize',null,session),null);
});
const appointmentDetails = {subject_id:'test-subject',watch_id:'test-watch',purpose:'intake',
  civil_time:'2027-01-05T09:30',duration_minutes:30};
const appointmentInstant = '2027-01-05T07:30:00Z';
const visitSafety = {custody_received:false,work_authorized:false,physical_release_allowed:false};

test('appointment writes and fresh reads must match the submitted appointment, authority, purpose and schedule', () => {
  const proof = {actorId:'test-person',status:200,reconcileStatus:200,...dtoAdapters.service};
  const session = {actorId:proof.actorId,signedIn:true};
  const requestBody = {operation_id:'test-operation',appointment_id:'test-appointment',organization_id:'test-org',...appointmentDetails};
  const body = {...requestBody,...visitSafety,instant:appointmentInstant,actor_id:proof.actorId,state:'requested',revision:1};
  const write = {method:'POST',status:200,requestBody,body};
  const read = {method:'GET',status:200,body};
  const binding = reconcileDto(write,proof,'service',null,session);
  assert.ok(binding);
  assert.deepEqual(reconcileDto(read,proof,'service',binding,session),binding);

  for (const field of Object.keys(visitSafety)) {
    for (const unsafe of [true,undefined]) {
      const invalid = {...body,[field]:unsafe};
      assert.equal(reconcileDto({...write,body:invalid},proof,'service',null,session),null);
      assert.equal(reconcileDto({...read,body:invalid},proof,'service',binding,session),null);
    }
  }

  for (const drift of [{appointment_id:'test-other-appointment'},{organization_id:'test-other-org'},
    {appointment_id:undefined},{organization_id:undefined},{civil_time:'2027-01-05T17:30'},
    {duration_minutes:120},{civil_time:undefined},{duration_minutes:undefined},
    {subject_id:'test-other-subject'},{watch_id:'test-other-watch'},{purpose:'assessment'},
    {subject_id:undefined},{watch_id:undefined},{purpose:undefined},{purpose:'test-invalid'}]) {
    assert.equal(reconcileDto({...write,body:{...body,...drift}},proof,'service',null,session),null);
    assert.equal(reconcileDto({...read,body:{...body,...drift}},proof,'service',binding,session),null);
    assert.equal(reconcileDto({...write,requestBody:{...requestBody,...drift}},proof,'service',null,session),null);
  }
  assert.equal(reconcileDto({...read,body:{...body,instant:'2027-01-05T15:30:00Z'}},
    proof,'service',binding,session),null);
  assert.equal(reconcileDto({...write,requestBody:{...requestBody,selected_instant:'2027-01-05T15:30:00Z'}},
    proof,'service',null,session),null);
});

test('consent writes and fresh lookups preserve the submitted request, brand and request revision', () => {
  const proof = {actorId:'test-person',status:200,reconcileStatus:200,...dtoAdapters.consent};
  const session = {actorId:proof.actorId,signedIn:true};
  const consent = {...consentTerms,id:'test-consent',buyer_id:proof.actorId,revision:1,status:'active'};
  const receipt = {method:'POST',status:200,requestBody:consentTerms,requestHeaders:{'idempotency-key':'test-operation'}};
  const check = body => reconcileDto({...receipt,body},proof,'consent',null,session);
  const binding = check({consent,effective_grant:false});
  assert.equal(binding.resource_id,consent.id);
  const read = record => reconcileDto({method:'GET',status:200,body:{consents:[record]}},proof,'consent',binding,session);
  assert.deepEqual(read(consent),binding);
  for (const [key,drift] of Object.entries({request_id:'test-other-request',brand_id:'test-other-brand',request_revision:3})) {
    for (const invalid of [drift,undefined]) {
      const record = {...consent,[key]:invalid};
      assert.equal(check({consent:record,effective_grant:false}),null,key);
      assert.equal(read(record),null,key);
    }
  }
  assert.equal(read({...consent,request_revision:'2'}),null);
  assert.equal(check({consent,effective_grant:true}),null);
  assert.equal(check({consent}),null);
});

test('dispute context reads bind the command organization and uploaded evidence metadata', () => {
  const proof = {actorId:'test-person',status:200,reconcileStatus:200,...dtoAdapters.dispute};
  const session = {actorId:proof.actorId,signedIn:true};
  const evidence = ['test-evidence-one','test-evidence-two'].map(reference =>
    ({reference,sha256:'a'.repeat(64),size:42,media_type:'application/pdf'}));
  for (const organization_id of [null,'test-org']) {
    const record = {schema_version:'disputes.v1',currency:'USD',state:'open',revision:2,
      actor_id:proof.actorId,subject_id:'test-subject',operation_id:'test-operation',organization_id};
    const write = (body, organization = organization_id) => reconcileDto({method:'POST',status:200,body,
      requestBody:{operation_id:record.operation_id,organization_id:organization,evidence}},proof,'dispute',null,session);
    const first = write(record);
    assert.equal(first.organization_id,organization_id);
    const read = value => reconcileDto({method:'GET',status:200,body:{case:value}},proof,'dispute',first,session);
    assert.equal(reconcileDto({method:'POST',status:200,body:record,
      requestBody:{operation_id:record.operation_id,organization_id,evidence:[]}},
      proof,'dispute',null,session),null);
    assert.deepEqual(read({...record,evidence}),first);
    assert.deepEqual(read({...record,evidence:[...evidence].reverse()}),first);
    for (const missingOrDifferent of [undefined,null,[],evidence.slice(0,1),[evidence[0],evidence[0]],
      [evidence[0],{reference:'test-other-evidence'}],[...evidence,{reference:'test-extra-evidence'}],
      [evidence[0],{reference:12}]]) {
      assert.equal(read({...record,evidence:missingOrDifferent}),null);
    }
    for (const changedMetadata of [{sha256:'b'.repeat(64)},{size:43},{media_type:'image/png'}]) {
      assert.equal(read({...record,evidence:[evidence[0],{...evidence[1],...changedMetadata}]}),null);
    }
    assert.equal(write(record,'test-other-org'),null);
    for (const drift of [{schema_version:'invalid'},{currency:'EUR'},{schema_version:undefined},{currency:undefined},
      {organization_id:'test-other-org'},{organization_id:undefined},
      {organization_id:organization_id === null ? 'test-org' : null}]) {
      assert.equal(write({...record,...drift}),null);
      assert.equal(read({...record,evidence,...drift}),null);
    }
    assert.equal(reconcileDto({method:'POST',status:200,body:record,
      requestBody:{operation_id:record.operation_id,evidence}},proof,'dispute',null,session),null);
  }
});

test('listing reconciliation rejects fixture references in write and read resources', () => {
  const proof = {actorId:'test-person',status:201,reconcileStatus:200,...dtoAdapters.sell};
  const session = {actorId:proof.actorId,signedIn:true};
  for (const id of ['fixture-draft','synthetic-draft','seeded-draft']) {
    const body = {id,status:'draft',revision:1,facts:listingFacts};
    const write = {method:'POST',status:201,requestHeaders:{'idempotency-key':'test-operation'},body};
    const binding = {operation_id:'test-operation',actor_id:proof.actorId,resource_id:id,provider_revision:'1'};
    assert.equal(reconcileDto(write,proof,'sell',null,session),null);
    assert.equal(reconcileDto({method:'GET',status:200,body},proof,'sell',binding,session),null);
  }
});

test('listing reconciliation compares the saved facts at the same revision', () => {
  const proof = {actorId:'test-person',status:201,reconcileStatus:200,...dtoAdapters.sell};
  const session = {actorId:proof.actorId,signedIn:true};
  const body = {id:'test-draft',status:'draft',revision:1,facts:listingFacts};
  const write = {method:'POST',status:201,requestHeaders:{'idempotency-key':'test-operation'},body};
  const first = reconcileDto(write,proof,'sell',null,session);
  assert.ok(first);
  const read = facts => reconcileDto({method:'GET',status:200,body:{...body,facts}},proof,'sell',first,session);
  assert.deepEqual(read(structuredClone(listingFacts)),first);
  assert.equal(read({...listingFacts,price_minor:200}),null);
  assert.equal(read({...listingFacts,component_wear:{case:'test different wear'}}),null);
  assert.equal(read(undefined),null);
  assert.equal(reconcileDto({...write,body:{...body,facts:undefined}},proof,'sell',null,session),null);
});

function publicError(code,message) {
  return {error:{code,message,request_id:'test-request',details:{}}};
}

const unavailableTimeline = publicError('unavailable','Service is temporarily unavailable.');

function timelineBody({orderId = 'test-order', operationId = 'test-current'} = {}) {
  const timestamp = '2027-01-05T12:00:00Z';
  return {
    schema_version:'order-timeline.v1', currency:'USD', order_id:orderId, operation_id:operationId,
    revision:2, watch_id:'test-watch', reference:'test-reference', simulated:true, as_of:timestamp,
    waiting:{party:'buyer', since:timestamp, action:'wait', operator_id:'test-operator',
      next_review_at:timestamp, follow_up:'scheduled'},
    economics:{principal_minor:100, buyer_fee_minor:10, business_fee_minor:5, total_minor:110,
      quote_id:'test-quote', quote_revision:1},
    financial:[{kind:'gross', state:'confirmed', amount_minor:110, operation_id:'test-payment',
      revision:1, occurred_at:timestamp, source:'payments'}],
    milestones:['orders','payments','inspection','custody','progress','settlement'].map(source => ({
      source, state:'confirmed', revision:1, operation_id:'test-'+source, occurred_at:timestamp, amount_minor:null,
    })),
  };
}

function trackingBinding(body = timelineBody()) {
  const actorId = 'test-person';
  return reconcileDto({method:'GET',status:200,body},{...dtoAdapters.track,actorId,status:200},
    'track',null,{actorId,signedIn:true});
}

test('tracking validates both reads against the published timeline contract', () => {
  const proof = {actorId:'test-person',status:200,reconcileStatus:200,...dtoAdapters.track};
  const session = {actorId:proof.actorId,signedIn:true};
  const body = timelineBody();
  const read = (body, first) => reconcileDto({method:'GET',status:200,body},proof,'track',first,session);
  const first = read(body);
  assert.equal(first.operation_id,body.operation_id);
  assert.deepEqual(read(body,first),first);

  const {waiting, ...missingWaiting} = body;
  const [financial] = body.financial;
  const [milestone,...otherMilestones] = body.milestones;
  assert.deepEqual(read({...body,as_of:'2027-01-05T12:01:00Z'},first),first);
  for (const drift of [
    {...body,watch_id:'test-other-watch'},
    {...body,milestones:body.milestones.map(row => row.source === 'custody'
      ? {...row,state:'unavailable',revision:null,operation_id:null,occurred_at:null} : row)},
    {...body,economics:{...body.economics,principal_minor:200,total_minor:210},
      financial:[{...financial,amount_minor:210}]},
    {...body,economics:{...body.economics,quote_revision:2}},
    {...body,financial:[{...financial,amount_minor:111}]},
    {...body,financial:[{...financial,state:'blocked'}]},
  ]) {
    assert.ok(read(drift));
    assert.equal(read(drift,first),null);
  }
  for (const malformed of [
    missingWaiting,
    {...body,financial:[{...financial,amount_minor:'110'}]},
    {...body,milestones:[{...milestone,amount_minor:'100'},...otherMilestones]},
    {...body,economics:{...body.economics,total_minor:111}},
  ]) {
    assert.equal(read(malformed),null);
    assert.equal(read(malformed,first),null);
  }
});

test('stale payment method selection uses the published operation envelope', () => {
  const body = {id:'test-payment-operation',request_id:'test-request',status:'denied',code:'stale_revision'};
  const check = changes => matchesStaleWrite({status:200,body:{...body,...changes}},'pay');
  assert.equal(check({}),true);
  for (const changes of [{id:undefined},{request_id:''},{status:'succeeded'},
    {code:'idempotency_conflict'},{paid:false,payment_revision:3}]) assert.equal(check(changes),false);
});

test('timeout classifies only published unavailable and correlated pending responses', () => {
  const operation = 'test-operation';
  const auction = 'test-auction';
  const pending = {operation_id:operation,auction_id:auction,revision:2,status:'pending',code:'pending'};
  const check = (status,body) => timeoutState({status,body},'bid',operation,auction);
  assert.equal(check(503,unavailableTimeline),'unavailable');
  assert.equal(check(200,pending),'pending');
  assert.equal(check(202,pending),'pending');
  for (const status of [200,202,503]) {
    assert.equal(check(status,{...pending,status:'succeeded',code:'accepted'}),null);
    assert.equal(check(status,{}),null);
  }
  assert.equal(check(200,{...pending,operation_id:'test-other'}),null);
  assert.equal(check(200,{...pending,auction_id:'test-other'}),null);
  const listing = publicError('identity_unavailable','Official business details are temporarily unavailable.');
  assert.equal(timeoutState({status:503,body:listing},'sell'),'unavailable');
  assert.equal(timeoutState({status:503,body:listing},'pay'),null);
  assert.equal(timeoutState({status:502,body:listing},'sell'),null);
  assert.equal(timeoutState({status:503,body:{...listing,listing:{id:'test-private'}}},'sell'),null);
  const dispute = {schema_version:'disputes.v1',currency:'USD',operation_id:operation,actor_id:'test-person',
    subject_id:'test-subject',revision:2,state:'hold_pending',organization_id:null};
  const checkDispute = (body, subject = dispute.subject_id, organization_id = null) =>
    timeoutState({status:200,body},'dispute',operation,subject,{requestBody:{organization_id}},dispute.actor_id);
  assert.equal(checkDispute(dispute),'pending');
  assert.equal(checkDispute({...dispute,actor_id:'test-other-actor'}),null);
  assert.equal(checkDispute(dispute,dispute.subject_id,'test-other-org'),null);
  assert.equal(checkDispute(dispute,'test-other-subject'),null);
});

test('stale timeline sources use published read outcomes', () => {
  const body = timelineBody();
  const degrade = (source, financial = body.financial) => ({status:200,body:{...body,financial,
    milestones:body.milestones.map(row => row.source === source
      ? {source,state:'unavailable',revision:null,operation_id:null,occurred_at:null,amount_minor:null}
      : row),
  }});
  const degraded = degrade('payments',[]);
  assert.equal(matchesStaleTimeline(degraded,body.order_id,'payments'),true);
  assert.equal(matchesStaleTimeline(degraded,'test-other-order','payments'),false);
  assert.equal(matchesStaleTimeline(degraded,body.order_id),false);
  assert.equal(matchesStaleTimeline({status:200,body},body.order_id,'payments'),false);
  assert.equal(matchesStaleTimeline(degrade('payments'),body.order_id,'payments'),false);
  assert.equal(matchesStaleTimeline(degrade('inspection'),body.order_id,'payments'),false);
  assert.equal(matchesStaleTimeline(degrade('inspection'),body.order_id,'inspection'),true);
  const unavailable = {status:503,body:unavailableTimeline};
  assert.equal(matchesStaleTimeline(unavailable,body.order_id,'orders'),true);
  assert.equal(matchesStaleTimeline(unavailable,body.order_id,'payments'),false);
  assert.equal(matchesStaleTimeline({status:503,body:{detail:'unavailable'}},body.order_id,'orders'),false);
  assert.equal(matchesStaleTimeline({status:503,body:publicError('forbidden','Access denied.')},body.order_id,'orders'),false);
});

test('tracking stale reconciliation requires an unavailable source and zero writes in suite evidence', async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const binding = {operation_id:'test-current',resource_id:'test-order',actor_id:'test-person',provider_revision:'2'};
  const faultOrder = 'test-fault-order';
  const path = '/timeline/' + faultOrder;
  const phase = {name:'stale',path,status:503,steps:[{action:'fault',name:'stale'}],assertions:[],
    fields:Object.fromEntries(Object.keys(scenarioFacts.stale).map(key => [key,{source:'suite'}]))};
  const check = (writes, stale, fields = phase.fields) => observePhases({
    mark:() => 0,receipt:async () => ({sequence:1,method:'GET',status:503,
      body:{...unavailableTimeline,stale:true,state:'unavailable',mutation_count:0}}),
  },{journey:'track',scenario:'stale'},{
    identity,phases:[{...phase,fields}],proof:{...dtoAdapters.track,adapter:'track',reconcilePath:'/timeline/test-order'},
    control:async () => {},
    observe:async ({key,operationId}) => {
      assert.equal(operationId,faultOrder);
      return {
        binding:{request_sequence:1,operation_id:faultOrder,resource_id:faultOrder,actor_id:'test-person'},
        stale,state:'unavailable',mutation_count:writes,
      }[key];
    },
  },binding.operation_id,Infinity,async observe => assert.ok(await observe()),binding,
  async () => ({operationId:faultOrder,resourceId:faultOrder,receipt:{status:503}}));
  await check(0,true);
  await assert.rejects(check(1,true));
  await assert.rejects(check(0,false));
  for (const key of Object.keys(scenarioFacts.stale)) {
    await assert.rejects(check(undefined,true,{...phase.fields,[key]:key}),/scenario-observation-missing/);
  }
});

test('read-only tracking executes with a stub page and no mutation control',async()=>{
  const row=connectedCases.find(r=>r.journey==='track' && r.scenario==='positive');
  const value={...recipe(row),boundary:'connected',journey:'track',scenario:'positive',identity,
    steps:[{action:'navigate',path:'/orders/test-order'}],proof:{...recipe(row).proof,adapter:'track',...dtoAdapters.track}};
  let reads=0;
  const page={reset:async()=>{},mark:()=>reads,step:async()=>{},visible:async()=>true,
    receipt:async()=>{ reads++; return {method:'GET',status:200,body:timelineBody()}; },
    metrics:async()=>({innerWidth:390,innerHeight:844,touch:true,language:'en',theme:'light',direction:'ltr'}),
    geometry:async()=>({overflow:false,safe_areas:true,targets_44:true,inputs_16:true,coarse_pointer:true,targets_checked:1,inputs_checked:1,safe_area_insets:[24,0,24,0]}),
    screenshot:async()=>Buffer.from([137,80,78,71,13,10,26,10])};
  const result = await executeCase(page,row,value);
  assert.equal(result.resource_id,'test-order');
  assert.equal(Object.hasOwn(result,'timelineState'),false);
  assert.equal(reads,2);
});

test('upstream isolation restores once with the same operation on success, failure and timeout', async () => {
  const row = connectedCases.find(row => row.id === 'track/en/light/390x844/upstream-isolation');
  const path = '/timeline/test-order';
  function binding({failure, restoration = 'confirmed', earlyRead = false, freshRead = true} = {}) {
    const events = [];
    let isolated = false, releaseCommand;
    let recoveryReceipt;
    const timelineReceipt = sequence => ({method:'GET',status:200,sequence,body:timelineBody()});
    const recordRecoveryRead = () => { recoveryReceipt = timelineReceipt(page.mark()); };
    const value = {...recipe(row),boundary:'connected',journey:row.journey,scenario:row.scenario,identity,
      proof:{...recipe(row).proof,...dtoAdapters.track,adapter:'track',path,reconcilePath:path},
      phases:scenarioRules[row.scenario].map(name => ({name,path,status:200,
        steps:[{action:'fault',name},{action:'lookup',path}],
        assertions:[{selector:'p',text:name}],
        fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(key => [key,{source:'suite'}])),
      })),
      lookup:async () => {
        if (isolated && failure === 'lookup') throw Error('test-lookup-failed');
        if (isolated && failure === 'stalled-lookup') await new Promise(() => {});
        if (recoveryReceipt && freshRead) recordRecoveryRead();
      },
      observe:async ({phase,key}) => key === 'mutation_count' ? 0 : scenarioFacts[phase.name][key],
      control:async ({step,operationId,signal}) => {
        assert.equal(operationId,'test-current');
        assert.equal(signal.aborted,false);
        events.push(step.name);
        if (step.name === 'isolate') {
          isolated = true;
          if (failure === 'isolate') throw Error('test-isolate-failed');
          if (failure === 'held-response') {
            await new Promise(resolve => { releaseCommand = resolve; });
            events.push('command released');
          }
          if (failure === 'stalled-isolate') {
            await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}));
            events.push('isolate settled');
          }
        } else {
          assert.equal(isolated,true);
          if (restoration === 'throws') throw Error('test-recovery-failed');
          if (restoration === 'missing') return;
          if (restoration === 'unavailable') return {available:false,operationId};
          if (restoration === 'wrong-operation') return {available:true,operationId:'test-other'};
          if (earlyRead) recordRecoveryRead();
          isolated = false;
          releaseCommand?.();
          return {available:true,operationId};
        }
      },
    };
    const page = {...phonePage(),step:async () => {},
      receipt:async (_path,since) => recoveryReceipt
        ? (recoveryReceipt.sequence > since ? recoveryReceipt : null)
        : timelineReceipt(since+1),
      visible:async (_selector,text) => {
        if (text === 'isolate' && failure === 'assertion') return false;
        if (text === 'recover') assert.equal(isolated,false);
        return true;
      },
      close:async () => events.push('closed'),
    };
    return {value,page,events};
  }

  for (const [failure,error] of [[undefined,undefined],['isolate',/test-isolate-failed/],
    ['lookup',/test-lookup-failed/],['assertion',/observation-deadline/],
    ['stalled-isolate',/observation-deadline/],['stalled-lookup',/observation-deadline/],
    ['held-response',/observation-deadline/]]) {
    const {value,page,events} = binding({failure});
    const result = executeCase(page,row,value,100);
    if (error) await assert.rejects(result,error);
    else assert.equal((await result).operation_id,'test-current');
    assert.deepEqual(events,['isolate',...(failure === 'stalled-isolate' ? ['isolate settled'] : []),'recover',
      ...(failure === 'held-response' ? ['command released'] : [])]);
  }

  for (const freshRead of [false,true]) {
    const {value,page,events} = binding({earlyRead:true,freshRead});
    const result = executeCase(page,row,value,100);
    if (freshRead) assert.equal((await result).operation_id,'test-current');
    else await assert.rejects(result,/observation-deadline/);
    assert.deepEqual(events,['isolate','recover']);
  }

  const directory = await mkdtemp(join(tmpdir(),'bt-e08-test-'));
  const later = connectedCases.find(row => row.id === 'track/en/dark/390x844/upstream-isolation');
  try {
    for (const restoration of ['throws','missing','unavailable','wrong-operation']) {
      const {value,page,events} = binding({failure:restoration === 'throws' ? 'lookup' : undefined,restoration});
      const result = await run({runDir:directory,sourceRevision:'b'.repeat(40),timeoutMs:100,
        bindings:{cases:{[row.id]:value,[later.id]:value}}}, {open:async () => {
        events.push('opened');
        return page;
      }});
      assert.equal(result.scenarios.length,640);
      for (const cell of [row,later]) {
        assert.equal(result.scenarios.find(entry => entry.id === cell.id).reason,'fault-restoration-failed');
      }
      assert.deepEqual(events,['opened','isolate','recover','closed']);
    }
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
});

function scenarioRecipe(row) {
  const browserKeys=new Set(['keyboard_completed','reduced_motion','zoom','language_changed','retained_private_values','private_state_count']);
  return {...recipe(row),phases:scenarioRules[row.scenario].map(name=>({name,
      dialogSelector:'[role=dialog]',lateResponse,faultSource:'payments',targetActor:'test-other',focusSelector:'button',privateSelectors:['.private'],storageKeys:['test-private'],retention:retention('input[type=file]'),
      maxFirstFrameMs:1000,maxBytes:100000,path:'/read',status:200,
      assertions:[{selector:'p',text:name}],
      fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(key=>[key,browserKeys.has(key)?{source:'browser'}:{source:'suite'}])),
      steps:row.scenario === 'private-language-retention' && name === 'purged'
        ? [{action:'click',selector:'#restore'},{action:'wait-language',language:row.language},{action:'fault',name:'logout'}]
        : name === 'keyboard' ? ['Tab','Enter','Escape'].map(key => ({action:'key',key}))
        : [...(row.scenario === 'upstream-isolation' ? [{action:'fault',name}] : []),
        {action:'click',selector:'button'},{action:'reload'},{action:'key',key:'Tab'},
        {action:'offline',enabled:name==='offline'},{action:'media',reducedMotion:true},{action:'zoom',value:2}],
    }))};
}

test('standalone command prepares every phone cell from the live context module',async({mock})=>{
  const runDir = await mkdtemp(join(tmpdir(),'bt-e08-command-'));
  try {
    const cases = Object.fromEntries(connectedCases.map(row=>[row.id,scenarioRecipe(row)]));
    await writeFile(join(runDir,'e08-context.mjs'),`
      import assert from 'node:assert/strict';
      const cases = ${JSON.stringify(cases)};
      export default async function createContext({runDir,origin}) {
        assert.equal(runDir,${JSON.stringify(runDir)});
        assert.equal(origin,'http://127.0.0.1:3000');
        return {
          recipeFor: async row => cases[row.id],
          identity: async () => assert.fail('No browser session'),
          control: async () => assert.fail('No browser session'),
        };
      }
    `,{mode:0o600});
    mock.method(console,'log',()=>{});
    assert.equal(await main(['--run-dir',runDir],{browserPath:null,revision:()=> 'a'.repeat(40)}),1);
    const report = JSON.parse(await readFile(join(runDir,'scenarios/e08/summary.json'),'utf8'));
    assert.equal(report.scenarios.length,640);
    assert.deepEqual(report.scenarios.map(row=>row.id).sort(),connectedCases.map(row=>row.id).sort());
    assert.ok(report.scenarios.every(row=>row.reason==='installed-browser-unavailable'));
  } finally {
    await rm(runDir,{recursive:true,force:true});
  }
});

test('preparation produces all 640 validated bindings without saving private inputs',async()=>{
  const track=connectedCases.find(row=>row.id==='track/en/light/390x844/positive');
  const timeline='/api/web/v1/communications/v1/order-timeline/test-order';
  const read={action:'lookup',path:timeline};
  const paths=[];
  let receipt;
  const page={...phonePage(),step:async()=>assert.fail('A lookup must use the binding'),
    receipt:async (path,since,methods,exact)=> {
      assert.equal(path,timeline);
      assert.ok(exact);
      assert.ok(methods.includes('GET'));
      return receipt?.sequence > since ? receipt : null;
    }};
  const bindings=await prepareBindings({runDir:'/tmp/test-run',origin:'http://127.0.0.1:3000',context:{identity,control:async () => {},
    lookup:async ({page:browser,row,path})=>{
      assert.equal(browser,page);
      assert.equal(row,track);
      paths.push(path);
      receipt={sequence:page.mark(),method:'GET',status:200,body:timelineBody()};
    },
    recipeFor:row=>row===track ? {...recipe(row),steps:[read],reconcile:[read],
      proof:{...recipe(row).proof,path:timeline,reconcilePath:timeline}} : scenarioRecipe(row)}});
  assert.equal(Object.keys(bindings.cases).length,640);
  assert.equal(bindings.cases[connectedCases[0].id].identity,identity);
  const isolationRow = connectedCases.find(row => row.journey === 'track' && row.scenario === 'upstream-isolation');
  const isolation = bindings.cases[isolationRow.id];
  for (const name of scenarioRules['upstream-isolation']) {
    const phases = isolation.phases.map(phase => phase.name === name
      ? {...phase,steps:[read]} : phase);
    await assert.rejects(executeCase(page,isolationRow,{...isolation,phases}),/scenario-actions-missing/);
  }
  await assert.rejects(executeCase(page,isolationRow,{...isolation,control:undefined}),/scenario-actions-missing/);
  for (const [scenario,name] of [['upstream-isolation','recover'],['duplicate','reconciled'],['offline','reconnect']]) {
    for (const journey of ['bid','track']) {
      const row = connectedCases.find(row => row.journey === journey && row.scenario === scenario);
      const bound = bindings.cases[row.id];
      const phases = bound.phases.map(phase => phase.name === name
        ? {...phase,fields:{...phase.fields,mutation_count:'unrelated_count'}} : phase);
      await assert.rejects(executeCase(page,row,{...bound,phases}),/scenario-observation-missing/);
    }
  }
  const languageRow = connectedCases.find(row => row.scenario === 'private-language-retention');
  const languageRecipe = bindings.cases[languageRow.id];
  const [languagePhase,purgePhase] = languageRecipe.phases;
  const logoutClick = {action:'click',selector:'#logout'};
  const [restore, wait, logout] = purgePhase.steps;
  for (const steps of [[restore,wait,logoutClick],[restore,logout],[restore,wait,logoutClick,logout]]) {
    assert.throws(() => validateRecipe({...languageRecipe,phases:[languagePhase,{...purgePhase,steps}]},languageRow),
      /scenario-actions-missing/);
  }
  for (const key of Object.keys(languagePhase.retention)) {
    const incomplete = {...languagePhase,retention:{...languagePhase.retention,[key]:null}};
    assert.throws(() => validateRecipe({...languageRecipe,phases:[incomplete,purgePhase]},languageRow),
      /scenario-observation-missing/);
  }
  assert.equal((await executeCase(page,track,bindings.cases[track.id])).resource_id,'test-order');
  assert.deepEqual(paths,[timeline,timeline]);
});

test('personal listing proof excludes organization-scoped writes and reads',async()=>{
  const row=connectedCases.find(row=>row.id==='sell/en/light/390x844/positive');
  const path=createPaths.sell;
  const listing={id:'test-draft',status:'draft',revision:1,facts:listingFacts};
  const detail=path+'/'+listing.id;
  const value={...recipe(row),boundary:'connected',journey:row.journey,scenario:row.scenario,identity,
    proof:{...dtoAdapters.sell,adapter:'sell',actorId:'test-person',path,reconcilePath:detail,
      status:201,reconcileStatus:200}};
  for (const scoped of [null,'POST','GET']) {
    const page={...phonePage(),step:async()=>{},
      receipt:async (pattern,_since,methods,exact)=>{
        const method=methods.includes('POST') ? 'POST' : 'GET';
        const query=method===scoped ? '?organization_id=test-org' : '';
        if (!matchesPath(method==='POST' ? path : detail,query,pattern,exact)) return null;
        return {method,status:method==='POST' ? 201 : 200,body:listing,
          requestHeaders:{'idempotency-key':'test-listing-operation'}};
      }};
    if (scoped) await assert.rejects(executeCase(page,row,value,40),/observation-deadline/);
    else {
      const result = await executeCase(page,row,value);
      assert.equal(result.resource_id,listing.id);
      assert.equal(Object.hasOwn(result,'listingFacts'),false);
    }
  }
});

test('stub page binds an internally generated key to the typed maximum lookup',async()=>{
  const row=connectedCases[0];
  const value={...recipe(row),boundary:'connected',journey:'bid',scenario:'positive',identity:bidIdentity,
    proof:{...recipe(row).proof,actorId:bidActor,adapter:'bid',...dtoAdapters.bid}};
  let reading=false, enabledChecks=0;
  value.steps.splice(1,0,{action:'fill',selector:'input',value:'100'});
  const body={...bidRead,operation_id:bidOperation,actor_id:bidActor,subject_id:bidAuction,revision:2,state:'accepted'};
  const page={reset:async()=>{reading=false;},mark:()=>0,step:async s=>{
    if(s.action==='reload') reading=true;
    if(s.action==='fill') assert.ok(enabledChecks >= 2);
  },visible:async()=>true,enabled:async selector=>selector !== 'input' || ++enabledChecks >= 2,
    receipt:async()=>({...captureRequest({method:reading?'GET':'POST',headers:{'Idempotency-Key':bidOperation},postData:JSON.stringify(bidInput)},1),status:200,body:reading?body:{auction_id:body.subject_id,status:'succeeded',code:'accepted',revision:2,operation_id:body.operation_id}}),
    metrics:async()=>({innerWidth:390,innerHeight:844,touch:true,language:'en',theme:'light',direction:'ltr'}),
    geometry:async()=>({overflow:false,safe_areas:true,targets_44:true,inputs_16:true,coarse_pointer:true,targets_checked:1,inputs_checked:1,safe_area_insets:[24,0,24,0]}),
    screenshot:async()=>Buffer.from([137,80,78,71,13,10,26,10])};
  assert.equal((await executeCase(page,row,value)).operation_id,bidOperation);
  for (const drift of [{quote_id:'test-other-quote'},{expected_revision:3},
    {schema_version:undefined},{operation_id:'test-wrong-operation'}]) {
    Object.assign(body,bidRead,{operation_id:bidOperation},drift);
    await assert.rejects(executeCase(page,row,value,10),/deadline/);
  }
});

test('preparation constructs the matrix from actors and live resources',async()=>{
  const assertions=[{selector:'[role=status]',text:'record'}];
  const ui={positive:{assertions}};
  for (const name of Object.keys(scenarioFacts)) ui[name]={assertions,selector:'button',dialogSelector:'[role=dialog]',lateResponse,faultSource:'payments',targetActor:'test-second',
    focusSelector:'button',retention:retention('#evidence'),storageKeys:['private'],
    privateSelectors:['#evidence'],maxFirstFrameMs:500,maxBytes:100000};
  const r={route:'/record',actor:'buyer',auctionId:'test-auction',orderId:'test-order',startSelector:'button',
    createSelector:'button',organizationId:'test-org',subjectId:'test-subject',file:'/tmp/test-file',
    reason:'test reason',notes:'test notes',date:'2027-01-05',time:'12:30',amount:'100.00'};
  const consent = {...r,ui:Object.fromEntries(['en','ar'].map(language=>[language,{
    language:{...ui.language,
      retention:{...retention('#consent-evidence'),password:'#password',options:['#option'],filters:['#filter'],
        operationReference:'#operation',query:['draft']},
      populate:[{action:'fill',selector:'#password',value:'test-password'},
        {action:'select',selector:'#option',value:'test-option'},{action:'fill',selector:'#filter',value:'test-filter'}]},

  }]))};
  const seller = {...r,route:'/sell?organization_id=test%3Aorg'};
  const restored = { ...r, draftId:'test-draft', route:'/custom-requests?draft=test-draft' };
  const withdrawal = {...consent,ui:{...consent.ui,en:{...consent.ui.en,timeout:{...ui.timeout,
    commandPath:createPaths.consent+'/test-withdrawal/withdraw',path:'/pending/{{fault_operation_id}}'}}}};
  const context={identity,control:async()=>{},observe:async()=>{},lookup:async()=>{},
    resourceFor:row=>({
      'customize/en/light/390x844/positive':restored,
      'sell/en/light/390x844/timeout':seller,
      'sell/en/light/390x844/restart':seller,
      'consent/en/light/390x844/timeout':withdrawal,
      'pay/ar/light/390x844/positive':{...r,attemptId:'test-attempt'},
      'dispute/en/light/390x844/restart':{...r,organizationId:undefined},
    })[row.id],
    actors:{buyer:{id:'test-person',email:'buyer@example.invalid',password:'test-password'}},
    ui:{en:ui,ar:ui},resources:{...Object.fromEntries(Object.keys(dtoAdapters).map(name=>[name,r])),consent}};
  const {cases}=await prepareBindings({context,origin:'http://127.0.0.1:3000',runDir:'/tmp/test-run'});
  assert.equal(Object.keys(cases).length,640);
  for (const [language,organizationId] of [['en',undefined],['ar',r.organizationId]]) {
    const {phases:[restart],proof} = cases[`dispute/${language}/light/390x844/restart`];
    assert.deepEqual(restart.steps,[
      {action:'reload'},
      {action:'fill',selector:'#dispute-subject',value:r.subjectId},
      ...(organizationId ? [{action:'fill',selector:'#dispute-organization',value:organizationId}] : []),
      {action:'click',selector:'form:has(#dispute-subject) button[type=submit]'},
      {action:'lookup',path:proof.reconcilePath},
    ]);
  }
  const staleTrack = connectedCases.find(row => row.id === 'track/en/light/390x844/stale');
  const staleRecipe = cases[staleTrack.id];
  assert.equal(staleRecipe.phases[0].faultSource,'payments');
  for (const [id, bound] of Object.entries(cases).filter(([id]) => id.endsWith('/stale'))) {
    const row = connectedCases.find(row => row.id === id);
    const [phase] = bound.phases;
    for (const key of Object.keys(scenarioFacts.stale)) {
      const fields = {...phase.fields,[key]:key};
      assert.throws(() => validateRecipe({...bound,phases:[{...phase,fields}]},row),
        /scenario-observation-missing/);
    }
  }
  for (const faultSource of [undefined,'test-unknown-source']) {
    assert.throws(() => validateRecipe({...staleRecipe,phases:[{...staleRecipe.phases[0],faultSource}]},
      staleTrack),/scenario-observation-missing/);
  }
  assert.deepEqual(cases['consent/en/light/390x844/cross-account'].phases.map(phase => phase.status),[404,404]);
  for (const row of connectedCases.filter(row => row.journey === 'customize' && row.scenario === 'cross-account')) {
    const {phases,proof} = cases[row.id];
    assert.deepEqual(phases.map(phase => [phase.path,phase.status]),[
      [proof.reconcilePath,404],[proof.reconcilePath,404],
    ]);
  }
  const scoped = '?organization_id=test%3Aorg';
  const sellerTimeout = cases['sell/en/light/390x844/timeout'];
  assert.equal(sellerTimeout.proof.path,createPaths.sell+scoped);
  assert.equal(sellerTimeout.proof.reconcilePath,createPaths.sell+'/{{resource_id}}'+scoped);
  assert.equal(sellerTimeout.recoveryPath,'/en/seller/listings/{{resource_id}}'+scoped);
  assert.equal(sellerTimeout.phases[1].path,createRecoveryPaths.sell+scoped);
  assert.equal(cases['sell/en/light/390x844/restart'].phases[0].restartPath,createPaths.sell+scoped);
  const drafts = '/api/web/v1/catalog/v1/request-drafts';
  const consentSteps = cases['consent/en/light/390x844/positive'].steps;
  const uploadIndex = consentSteps.findIndex(step => step.action === 'upload');
  assert.ok(uploadIndex > 0);
  assert.deepEqual(consentSteps[uploadIndex - 1],
    {action:'click',selector:'.bt-check-control:has(input[name=decision][value=agree])'});
  const restoredDraft = cases['customize/en/light/390x844/positive'];
  assert.equal(restoredDraft.proof.path,drafts+'/test-draft');
  assert.equal(restoredDraft.proof.reconcilePath,drafts+'/test-draft');
  assert.equal(restoredDraft.proof.resourceId,restored.draftId);
  const newDraft = cases['customize/ar/light/390x844/positive'];
  assert.equal(newDraft.proof.path,drafts);
  assert.equal(newDraft.proof.reconcilePath,drafts+'/{{resource_id}}');
  const appointment = cases['service/en/light/390x844/positive'];
  assert.equal(appointment.steps.find(step => step.value === r.time).selector,'form:has(input[type=date]) input[type=text]');
  assert.equal(appointment.steps[4].action,'wait-identity');
  for (const language of ['en','ar']) {
    const [switchLanguage,purge] = cases[`consent/${language}/light/390x844/private-language-retention`].phases;
    assert.equal(purge.status,401);
    assert.deepEqual(switchLanguage.setup,[
      {action:'click',selector:'.bt-check-control:has(input[name=decision][value=agree])'},
      ...consent.ui[language].language.populate,
      {action:'upload',selector:'#consent-evidence',files:[r.file]},
    ]);
    assert.deepEqual(purge.steps.slice(0,3),[
      {action:'click',selector:'button'},{action:'wait-language',language},{action:'fault',name:'logout'},
    ]);
  }
  const pay=cases['pay/en/light/390x844/positive'];
  assert.equal(pay.proof.reconcilePath,'/api/web/v1/orders/v1/orders/test-order/checkout');
  assert.equal(pay.proof.read.collection,'attempts');
  assert.equal(cases['pay/en/light/390x844/stale'].phases[0].commandPath,
    '/api/web/v1/orders/v1/orders/test-order/payment-method');
  assert.equal(pay.steps.at(-1).selector,'.checkout-actions button:first-child');
  const review = pay.steps.find(step => step.action === 'accept-quote');
  assert.equal(review.startSelector,r.startSelector);
  const reviewTarget = '.checkout-slot span:has(> input[type=checkbox]:not(:checked):enabled)';
  assert.equal(review.selector,reviewTarget);
  assert.ok(!cases['pay/ar/light/390x844/positive'].steps.some(step =>
    step.action === 'accept-quote' || step.selector === r.startSelector));
  const attempt = {...paymentTerms,id:'test-attempt',buyer_id:'test-person',state:'confirmed',sequence:1};
  for (const needsReview of [true,false]) {
    let mounted = false, accepted = false, started = false, confirmed = false;
    const page = {...phonePage(),
      visible:async selector => selector !== reviewTarget || (mounted && needsReview && !accepted),
      enabled:async selector => selector !== r.startSelector || (mounted && (!needsReview || accepted)),
      step:async step => {
        if (step.path === '/en/record') mounted = true;
        if (step.action !== 'click' || !mounted) return;
        if (step.selector === reviewTarget) {
          assert.ok(needsReview && !started);
          accepted = true;
        } else if (step.selector === r.startSelector) {
          assert.ok(!needsReview || accepted);
          started = true;
        } else if (step.selector === pay.steps.at(-1).selector) {
          assert.ok(started);
          confirmed = true;
        }
      },
      receipt:async (_path,_since,methods) => {
        assert.ok(confirmed);
        if (methods.includes('POST')) return {method:'POST',status:200,
          path:pay.proof.path.replace('{{attempt_id}}',attempt.id),
          requestHeaders:{'idempotency-key':'test-payment-key'},requestBody:{outcome:'confirmed'},body:{status:'succeeded',paid:true,attempt}};
        return {method:'GET',status:200,body:checkoutBody(attempt)};
      },
    };
    assert.equal((await executeCase(page,connectedCases.find(row => row.id === 'pay/en/light/390x844/positive'),pay)).resource_id,attempt.id);
    assert.equal(accepted,needsReview);
  }
  assert.equal(cases['customize/en/light/390x844/timeout'].phases[1].path,drafts+'/{{fault_resource_id}}');
  assert.equal(cases['consent/en/light/390x844/timeout'].phases[1].path,
    '/api/web/v1/eligibility/v1/consents/operations/{{fault_operation_id}}');
  assert.equal(cases['bid/en/light/390x844/timeout'].phases[0].steps[0].name,'timeout');
});

const paymentTerms = {order_id:'test-order',quote_id:'test-quote',quote_revision:2,
  total_minor:150000,currency:'USD',route:'card',reference:'test-payment-reference',simulated:true};

function checkoutBody(attempt, attempts = [attempt]) {
  return {
    order:{id:attempt.order_id,buyer_id:attempt.buyer_id,currency:attempt.currency,total_minor:attempt.total_minor,
      quote_id:attempt.quote_id,state:'paid_held',revision:2},
    financial_readiness:{schema_version:3,order_id:attempt.order_id,revision:2,state:'paid_held',
      currency:attempt.currency,held_minor:attempt.total_minor,reserved_minor:0,movement_status:'none',
      simulated:true,payment_authority:false},
    quote:{id:attempt.quote_id,owner_id:attempt.buyer_id,revision:attempt.quote_revision,
      currency:attempt.currency,payable_minor:attempt.total_minor},
    method_deadlines:{card:null},
    attempts,
  };
}

test('a confirmed payment selects exactly one newly observed attempt',()=>{
  const proof={actorId:'test-person',status:200,reconcileStatus:200,...dtoAdapters.pay};
  const attempt={...paymentTerms,id:'test-new',buyer_id:'test-person',sequence:1,state:'confirmed'};
  const write={status:200,method:'POST',requestHeaders:{'idempotency-key':'test-key'},requestBody:{outcome:'confirmed'},body:{status:'succeeded',paid:true,attempt}};
  const session={actorId:'test-person',signedIn:true};
  const check=(receipt,first)=>reconcileDto(receipt,proof,'pay',first,session);
  const first=check(write);
  assert.equal(first.resource_id,attempt.id);
  const reconciled = {...write,body:{...write.body,code:'already_reconciled'}};
  assert.deepEqual(check(reconciled),first);
  for (const requestBody of [{outcome:'declined'},{outcome:'pending'},{},undefined]) {
    assert.equal(check({...reconciled,requestBody}),null);
  }
  const readCheckout=body=>check({method:'GET',status:200,body},first);
  const read=attempts=>readCheckout(checkoutBody(attempt,attempts));
  assert.deepEqual(read([{...attempt,id:'test-old'},attempt]),first);
  const checkout = checkoutBody(attempt);
  for (const body of [
    {...checkout,method_deadlines:undefined},
    {...checkout,method_deadlines:{}},
    {...checkout,order:undefined},
    {...checkout,order:{...checkout.order,state:'expired_released'}},
    {...checkout,financial_readiness:undefined},
    {...checkout,quote:null},
    {...checkout,order:{...checkout.order,id:'test-other-order'}},
    {...checkout,order:{...checkout.order,quote_id:'test-other-quote'}},
    {...checkout,order:{...checkout.order,quote_id:undefined}},
    {...checkout,order:{...checkout.order,currency:'LBP'}},
    {...checkout,order:{...checkout.order,total_minor:1}},
    {...checkout,order:{...checkout.order,total_minor:String(attempt.total_minor)}},
    {...checkout,quote:{...checkout.quote,id:'test-other-quote'}},
    {...checkout,quote:{...checkout.quote,revision:3}},
    {...checkout,quote:{...checkout.quote,currency:'LBP'}},
    {...checkout,quote:{...checkout.quote,payable_minor:1}},
    {...checkout,quote:{...checkout.quote,payable_minor:String(attempt.total_minor)}},
  ]) assert.equal(readCheckout(body),null);
  for (const drift of [
    {schema_version:2},{order_id:'test-other-order'},{revision:1},{state:'pending'},
    {currency:'LBP'},{held_minor:attempt.total_minor-1},{reserved_minor:1},
    {movement_status:'released'},{simulated:false},{payment_authority:true},
  ]) {
    assert.equal(readCheckout({...checkout,financial_readiness:{...checkout.financial_readiness,...drift}}),null);
  }
  for (const owner of ['test-other-buyer',undefined]) {
    assert.equal(readCheckout({...checkout,order:{...checkout.order,buyer_id:owner}}),null);
    assert.equal(readCheckout({...checkout,quote:{...checkout.quote,owner_id:owner}}),null);
  }
  for (const attempts of [[],[attempt,attempt],[{...attempt,state:'declined'}],[{...attempt,buyer_id:undefined}]]) assert.equal(read(attempts),null);
  assert.equal(check({...write,body:{...write.body,attempt:{...attempt,state:'declined'}}}),null);
  for (const drift of [{total_minor:1},{currency:'EUR'},{quote_id:'test-other-quote'},{quote_revision:3}]) {
    assert.equal(read([{...attempt,...drift}]),null);
  }
  for (const invalid of [{total_minor:'150000'},{total_minor:0},{currency:undefined},{quote_id:undefined},{quote_revision:0}]) {
    assert.equal(check({...write,body:{...write.body,attempt:{...attempt,...invalid}}}),null);
  }
  assert.equal(check({...write,requestHeaders:{'Idempotency-Key':'fixture-key'}}),null);
});

test('recovery rejects an unrelated fresh read even when the scalar observations match',async()=>{
  const {observePhases}=await import('./scenarios.mjs');
  const phase={name:'recover',steps:[],assertions:[],path:'/operation',status:200,
    fields:{state:{source:'suite'},mutation_count:{source:'suite'}}};
  const recipe={identity:bidIdentity,observe:async({key})=>({state:'confirmed',mutation_count:1})[key],
    phases:[phase],proof:{adapter:'bid',read:dtoAdapters.bid.read,reconcilePath:phase.path}};
  const binding={bid:bidTerms,operation_id:bidOperation,actor_id:bidActor,resource_id:bidAuction,provider_revision:'2'};
  const body={...bidRead,operation_id:bidOperation,actor_id:bidActor,subject_id:bidAuction,revision:2,state:'accepted'};
  const page={mark:()=>1,receipt:async()=>({sequence:2,status:200,method:'GET',body})};
  const check=()=>observePhases(page,{journey:'bid'},recipe,bidOperation,Infinity,async fn=>assert.ok(await fn()),binding);
  await check();
  body.subject_id='test-other';
  await assert.rejects(check);
  body.subject_id=bidAuction;
  delete body.operation_id;
  await assert.rejects(check);
});

for (const [scenario,phaseName] of [['upstream-isolation','recover'],['duplicate','reconciled'],['offline','reconnect']]) {
  test(scenario + ' requires the fresh private operation alongside a health observation',async () => {
    const {observePhases} = await import('./scenarios.mjs');
    const path = '/maximum/operations/'+bidOperation;
    const health = '/health';
    const binding = {bid:bidTerms,operation_id:bidOperation,actor_id:bidActor,resource_id:bidAuction,provider_revision:'2'};
    const body = {...bidRead,operation_id:bidOperation,actor_id:bidActor,subject_id:bidAuction,revision:2,state:'accepted'};
    async function check(privateReceipt) {
      const lookups = [];
      const phase = {name:phaseName,steps:[{action:'lookup',path:health}],assertions:[],path:health,status:200,
        fields:Object.fromEntries(Object.keys(scenarioFacts[phaseName]).map(key => [key,{source:'suite'}]))};
      const recipe = {identity:bidIdentity,phases:[phase],
        proof:{adapter:'bid',read:dtoAdapters.bid.read,reconcilePath:'/maximum/operations/{{operation_id}}',reconcileStatus:200},
        lookup:async ({path}) => {lookups.push(path);},
        observe:async ({key}) => ({state:'confirmed',mutation_count:1,binding:{
          ...binding,request_sequence:2,revision:2,
        }})[key]};
      const page = {mark:()=>1,receipt:async (url,_since,_methods,exact) => {
        assert.equal(exact,true);
        if (url === path) return privateReceipt;
        assert.equal(url,health);
        return {sequence:2,method:'GET',status:200,body:{available:true}};
      }};
      try {
        await observePhases(page,{journey:'bid',scenario},recipe,binding.operation_id,Infinity,
          async observe => assert.ok(await observe()),binding);
      } finally {
        assert.deepEqual(lookups,[health,path]);
      }
    }
    const receipt = {sequence:2,method:'GET',status:200,body};
    await check(receipt);
    for (const invalid of [null,{...receipt,sequence:1},{...receipt,cached:true},
      {...receipt,body:{...body,operation_id:'test-other-key'}},{...receipt,body:{...body,revision:3}}]) {
      await assert.rejects(check(invalid));
    }
  });
}

function phonePage() {
  let sequence = 0;
  return {
    reset:async () => {}, mark:() => ++sequence, visible:async () => true,
    metrics:async () => ({innerWidth:390,innerHeight:844,touch:true,language:'en',theme:'light',direction:'ltr'}),
    geometry:async () => ({overflow:false,safe_areas:true,targets_44:true,inputs_16:true,coarse_pointer:true,
      targets_checked:1,inputs_checked:1,safe_area_insets:[24,0,24,0]}),
    screenshot:async () => Buffer.from([137,80,78,71,13,10,26,10]),
  };
}

test('duplicate delivery replays the observed command before checking the durable effect', async () => {
  const row = connectedCases.find(row => row.journey === 'consent' && row.scenario === 'duplicate');
  const path = createPaths.consent;
  const readPath = path + '?page=0';
  const key = 'test-consent-operation';
  const consent = {...consentTerms,id:'test-consent',buyer_id:'test-person',revision:1,status:'active'};
  const headers = {'idempotency-key':key,'content-type':'application/json'};
  const postData = JSON.stringify({...consentTerms,evidence:'DEMO:test-evidence'},null,2);
  const assertions = [{selector:'[role=status]',text:'Consent recorded'}];
  async function check({changedKey = false, changedBody = false, staleReplay = false, mutations = 1} = {}) {
    const page = phonePage();
    let first, replay;
    const events = [];
    const respond = request => ({...captureRequest(request,page.mark()),path,query:'',status:200,
      body:{consent,effective_grant:false}});
    page.step = async step => {
      assert.equal(step.action,'click');
      assert.equal(first,undefined);
      first = respond({method:'POST',headers,postData});
    };
    page.receipt = async (observedPath,since,methods,exact) => {
      assert.equal(exact,true);
      if (methods.includes('POST')) {
        assert.equal(observedPath,path);
        return replay ?? first;
      }
      assert.equal(observedPath,readPath);
      return {sequence:since+1,method:'GET',status:200,body:{consents:[consent]}};
    };
    const recipe = {
      boundary:'connected',journey:row.journey,scenario:row.scenario,identity,assertions,
      proof:{...dtoAdapters.consent,adapter:'consent',path,reconcilePath:readPath,
        actorId:consent.buyer_id,status:200,reconcileStatus:200},
      steps:[{action:'click',selector:'button'}],reconcile:[{action:'lookup',path:readPath}],
      phases:scenarioRules.duplicate.map(name => ({name,path:readPath,status:200,assertions,
        steps:[{action:'lookup',path:readPath}],
        fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(field => [field,{source:'suite'}]))})),
      lookup:async () => {events.push('read');},
      control:async ({step,operationId,command}) => {
        assert.equal(step.name,'repeat');
        assert.equal(operationId,key);
        assert.deepEqual(events,['read']);
        assert.deepEqual(command,{path,method:'POST',headers,body:postData});
        events.push('repeat');
        replay = staleReplay ? first : respond({method:command.method,
          headers:changedKey ? {...command.headers,'idempotency-key':'test-other-key'} : command.headers,
          postData:changedBody ? '{}' : command.body});
      },
      observe:async ({key}) => key === 'duplicate' ? true : mutations,
    };
    try {
      return await executeCase(page,row,recipe,100);
    } finally {
      assert.deepEqual(events,changedKey || changedBody || staleReplay ? ['read','repeat'] : ['read','repeat','read','read']);
    }
  }
  assert.equal((await check()).operation_id,key);
  for (const options of [{changedKey:true},{changedBody:true},{staleReplay:true},{mutations:2}]) {
    await assert.rejects(check(options),/observation-deadline/);
  }
});

function denialBody(status) {
  const [code,message] = {401:['unauthorized','Sign in to continue.'],
    403:['forbidden','Access denied.'],404:['not_found','Resource not found.']}[status];
  return {error:{code,message,request_id:'test-request',details:{}}};
}

test('private navigation waits through signed-out and wrong-account observations',async () => {
  const row = connectedCases.find(row => row.journey === 'track' && row.scenario === 'positive');
  const states = [{signedIn:false},{signedIn:true,actorId:'test-other'},{signedIn:true,actorId:'test-person'}];
  const value = {...recipe(row),boundary:'connected',journey:'track',scenario:'positive',
    steps:[{action:'navigate',path:'/account'},{action:'click',selector:'button'},{action:'wait-identity'},
      {action:'navigate',path:'/orders/test-order'}],
    identity:async () => states.shift() ?? identity(),
    proof:{...recipe(row).proof,adapter:'track',...dtoAdapters.track}};
  const paths = [];
  const page = {...phonePage(),
    step:async step => {
      if (step.path === '/orders/test-order') assert.equal(states.length,0);
      if (step.path) paths.push(step.path);
    },
    receipt:async () => ({method:'GET',status:200,body:timelineBody()}),
  };
  await executeCase(page,row,value);
  assert.deepEqual(paths,['/account','/orders/test-order']);
});

test('restart arms before delivery and accepts only an interrupted first request with an unchanged replay',async () => {
  const operation = bidOperation;
  async function check({delivered = false, changed = false, redirected = false, lost = false, revision = 2, timeout = false,
    journey = 'bid', wrongAppointment = false, stalledIdentity = false, lateRestartState = false} = {}) {
    const row = connectedCases.find(row => row.journey === journey && row.scenario === 'restart');
    const service = journey === 'service';
    const appointmentId = 'test-appointment';
    const path = service ? '/api/web/v1/service-operations/v1/appointments/commands' : '/write';
    const readTemplate = service
      ? '/api/web/v1/service-operations/v1/appointments/{{resource_id}}?organization_id=test-org' : '/read';
    const readPath = readTemplate.replace('{{resource_id}}',appointmentId);
    const request = captureRequest({method:'POST',headers:service ? {} : {'Idempotency-Key':operation},
      postData:JSON.stringify(service ? {appointment_id:appointmentId,organization_id:'test-org',operation_id:operation,...appointmentDetails} : bidInput)},1);
    const visit = {appointment_id:appointmentId,organization_id:'test-org',operation_id:operation,actor_id:bidActor,revision:2,state:'requested',...appointmentDetails,...visitSafety,instant:appointmentInstant};
    const read = {method:'GET',status:200,body:service
      ? {...visit,appointment_id:wrongAppointment ? 'test-other-appointment' : appointmentId}
      : {...bidRead,operation_id:operation,actor_id:bidActor,subject_id:bidAuction,revision:2,state:'accepted'}};
    const events = [];
    const phaseSteps = [];
    const visiblePhases = new Set();
    let restartObserved = false;
    let arm;
    const binding = {...recipe(row),boundary:'connected',journey,scenario:'restart',
      reconcile:[{action:'key',key:'Tab'}],
      identity:stalledIdentity ? () => new Promise(() => {}) : bidIdentity,
      proof:{...recipe(row).proof,actorId:bidActor,adapter:journey,...dtoAdapters[journey],path,reconcilePath:readTemplate},
      lookup:async ({path:observedPath}) => {
        assert.equal(observedPath,readPath);
        assert.equal(events.at(-1),'restart');
        events.push('pre-replay lookup');
      },
      lifecycle:async (phase,key) => {
        assert.equal(key,operation);
        if (timeout && phase === 'restore') await new Promise(resolve => setImmediate(resolve));
        events.push(phase);
      },
      control:async ({step,operationId,signal,command}) => {
        assert.deepEqual(phaseSteps,['restart']);
        assert.ok(visiblePhases.has('restart'));
        assert.ok(restartObserved);
        assert.deepEqual(command,{path,method:'POST',headers:request.requestHeaders,body:request.postData});
        if (service) assert.equal(JSON.parse(command.body).appointment_id,appointmentId);
        assert.equal(operationId,operation);
        assert.equal(step.path,path);
        events.push(step.name);
        if (timeout) {
          await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}));
          await new Promise(resolve => setImmediate(resolve));
          events.push('control settled');
        }
      },
      observe:async ({key}) => {
        if (key === 'restarted') {
          assert.equal(events.includes('recover'),false);
          restartObserved = true;
        }
        return {restarted:true,state:'confirmed',mutation_count:1}[key];
      },
      phases:['restart','recover'].map(name => ({name,path:readTemplate,status:200,steps:[{action:'reload'}],
        assertions:[{selector:'p',text:name}],
        fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(key => [key,{source:'suite'}]))}))};
    const page = {...phonePage(),
      visible:async (_selector,text) => {
        if (text === 'restart' && lateRestartState && !events.includes('recover')) return false;
        if (text === 'restart' || text === 'recover') {
          assert.equal(phaseSteps.at(-1),text);
          assert.equal(events.includes('recover'),text === 'recover');
          visiblePhases.add(text);
        }
        return true;
      },
      interceptFirst:(_path,_methods,callback,options) => {
        assert.equal(options.discardResponse,false);
        arm = callback;
        return {
          failed:async () => {
            if (delivered) throw Error('restart-response-delivered');
            events.push('interrupted');
            return {request,path};
          },
          release() {},
        };
      },
      step:async step => {
        if (step.action === 'reload') phaseSteps.push(events.includes('recover') ? 'recover' : 'restart');
        if (step.action === 'click') {
          await arm(request);
          events.push('dispatch');
        }
      },
      receipt:async (observedPath,since) => {
        if (observedPath === readPath) {
          if (!events.includes('recover')) return lost ? null : {...read,sequence:since+1,
            body:{...read.body,revision}};
          return {...read,sequence:since+1};
        }
        assert.ok(events.includes('recover'));
        return {...request,redirected,bodyDigest:changed ? 'test-changed-body' : request.bodyDigest,status:200,
          body:service ? visit : {auction_id:bidAuction,revision:2,status:'succeeded',code:'accepted',operation_id:operation}};
      }};
    try {
      const result = await executeCase(page,row,binding,changed || redirected || lost || timeout || wrongAppointment || stalledIdentity || lateRestartState ? 150 : 1000);
      assert.equal(result.operation_id,operation);
      assert.deepEqual(phaseSteps,['restart','recover']);
      assert.deepEqual([...visiblePhases],['restart','recover']);
      if (service) assert.equal(result.resource_id,appointmentId);
    } finally {
      assert.deepEqual(events,delivered ? ['arm','dispatch','restore']
        : ['arm','dispatch','interrupted','restart',...(stalledIdentity ? [] : ['pre-replay lookup']),...(lost || wrongAppointment || stalledIdentity || lateRestartState ? [] : ['recover']),...(timeout ? ['control settled'] : []),'restore']);
    }
  }
  await check();
  await assert.rejects(check({lateRestartState:true}),/observation-deadline/);
  await check({journey:'service'});
  await assert.rejects(check({journey:'service',wrongAppointment:true}),/observation-deadline/);
  await assert.rejects(check({delivered:true}),/restart-response-delivered/);
  await assert.rejects(check({changed:true}),/observation-deadline/);
  await assert.rejects(check({redirected:true}),/observation-deadline/);
  await assert.rejects(check({lost:true}),/observation-deadline/);
  await assert.rejects(check({revision:1}),/durable-binding-differs/);
  await assert.rejects(check({timeout:true}),/observation-deadline/);
  await assert.rejects(check({stalledIdentity:true}),/observation-deadline/);
});

test('a lifecycle binding with no armed fault respects the cell deadline', {timeout:500}, async () => {
  const row = connectedCases.find(row => row.journey === 'track' && row.scenario === 'restart');
  const value = {...recipe(row),boundary:'connected',journey:'track',scenario:'restart',
    proof:{...recipe(row).proof,adapter:'track',...dtoAdapters.track},
    steps:[{action:'wait-identity'}],identity:() => new Promise(() => {}),
    lifecycle:async () => assert.fail('No fault was armed'),
    control:async () => assert.fail('No command was dispatched'),
    phases:scenarioRules.restart.map(name => ({name,path:'/read',status:200,
      steps:[{action:'reload'}], assertions:[{selector:'p',text:name}],
      fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(key => [key,{source:'suite'}]))})),
  };
  const page = {...phonePage(),interceptFirst:() => ({release() {}})};
  await assert.rejects(executeCase(page,row,value,10),/observation-deadline/);
});

test('privacy phases require original denial and a fresh public alternate response',async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const original = '/operation/test-key';
  const alternate = '/session-status';
  const binding = {bid:bidTerms,operation_id:'test-key',actor_id:'test-person',resource_id:'test-auction',provider_revision:'2'};
  const once = async check => assert.ok(await check());
  for (const scenario of ['logout','cross-account']) {
    const signedIn = scenario === 'cross-account';
    const actor = signedIn ? 'test-other' : binding.actor_id;
    const phase = signedIn ? 'switch-account' : 'logout';
    const field = signedIn ? 'account_changed' : 'signed_in';
    const lookups = [];
    const value = {
      identity:async () => ({signedIn,actorId:actor}),
      lookup:async ({path}) => { lookups.push(path); },
      observe:async ({receipt}) => ({...binding,actor_id:actor,request_sequence:receipt.sequence,revision:2}),
      proof:{adapter:'bid',reconcilePath:'/operation/{{operation_id}}',privatePath:alternate},
      phases:[{name:phase,targetActor:actor,steps:[{action:'lookup',path:alternate}],assertions:[],
        path:alternate,status:200,fields:{[field]:{source:'browser'}}}],
    };
    const check = (status, {body = {}, requestId = 'test-request', stale = false} = {}) => observePhases({
      mark:() => 2 + lookups.length, receipt:async path => {
        const observedStatus = path === original ? status : status === 200 ? 403 : 200;
        return {method:'GET',sequence:path === original || stale ? 3 : 4,status:observedStatus,
          responseRequestId:path === original ? 'test-request' : requestId,
          body:observedStatus === 200 ? body : denialBody(observedStatus)};
      },
    },{scenario,journey:'bid'},value,binding.operation_id,Infinity,once,binding);
    await assert.rejects(check(200));
    assert.deepEqual(lookups,[original]);
    lookups.length = 0;
    await check(signedIn ? 403 : 401);
    assert.deepEqual(lookups,[original,alternate]);
    lookups.length = 0;
    await check(signedIn ? 403 : 401,{body:{[field]:signedIn}});
    for (const options of [
      {body:{[field]:signedIn,case:{actor_id:binding.actor_id,reason:'test-private-reason'}}},
      {body:{message:'test-private-reason'}},
      {requestId:'request-'+binding.resource_id},
      {stale:true},
    ]) {
      lookups.length = 0;
      await assert.rejects(check(signedIn ? 403 : 401,options));
      assert.deepEqual(lookups,[original,alternate]);
    }
  }
});

test('guarded faults arm before dispatch with the new key and reread the guard after restore',async () => {
  const guardKey = bidOperation;
  const faultKey = bidId(6);
  const guard = {...bidRead,operation_id:guardKey,actor_id:bidActor,subject_id:bidAuction,revision:2,state:'accepted'};
  for (const [scenario,status] of [['denied',200],['denied',403],['stale',409],['timeout',503]]) {
    const row = connectedCases.find(row=>row.journey==='bid' && row.scenario===scenario);
    async function check(key, {changeGuard = false, pending = false, readDrift = {}, unrelated = false, conflict = false, bidState, confirmedBeforeRetry = false, invalidOrigin = false, leakedRequestId, allowed = false, timeoutPending = false, wrongTimeoutState = false, failWhileArming = false, releaseFails = false} = {}) {
      const events = [];
      let arm, dispatched, recovered = false, finishArming, arming;
      const request = captureRequest({method:'POST',headers:{'Idempotency-Key':key},postData:JSON.stringify(bidInput)},3);
      const phases = scenarioRules[scenario].map(name=>({
        name,path:'/fault/{{fault_operation_id}}',status:200,assertions:[{selector:'p',text:name}],
        steps:[{action:'fault',name},{action:'lookup',path:'/fault/{{fault_operation_id}}'}],
        fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(field=>[field,{source:'suite'}])),
      }));
      const binding = {...recipe(row),boundary:'connected',journey:'bid',scenario,identity:bidIdentity,phases,
        proof:{...recipe(row).proof,actorId:bidActor,adapter:'bid',...dtoAdapters.bid},
        lifecycle:async (phase,operationId) => {
          assert.equal(operationId,faultKey);
          events.push(phase);
          if (phase === 'arm' && failWhileArming) await new Promise(resolve => { finishArming = resolve; });
        },
        control:async ({step,operationId,guard,command}) => {
          assert.equal(guard.operation_id,guardKey);
          if (step.name==='recover') {
            assert.equal(operationId,faultKey);
            assert.deepEqual(command,{path:'/write',method:'POST',headers:request.requestHeaders,body:request.postData});
            assert.equal(events.at(-1),'restore');
            events.push('retry');
            recovered = true;
          } else {
            assert.equal(operationId,undefined);
            if (failWhileArming) {
              arming = arm(request);
              await Promise.resolve();
              assert.equal(events.at(-1),'arm');
              throw Error('test-control-failed');
            }
            await arm(request);
            assert.equal(events.at(-1),'arm');
            events.push('dispatch');
            dispatched = {request,path:'/write',networkId:'test-fault-network'};
          }
        },
        lookup:async ({path}) => assert.ok(path === '/fault/'+faultKey
          || (bidState && path === '/write/operations/'+key)),
        observe:async ({phase,key,receipt,operationId,guard,faultReceipt,retryReceipt,commandPath,commandResourceId}) => {
          assert.equal(operationId,faultKey);
          assert.equal(guard.operation_id,guardKey);
          assert.equal(faultReceipt.status,timeoutPending ? 200 : status);
          assert.equal(commandPath,'/write');
          assert.equal(commandResourceId,guard.resource_id);
          if (phase.name==='recover') assert.equal(retryReceipt.status,200);
          if (key==='binding') return {request_sequence:receipt.sequence,operation_id:faultKey,
            resource_id:guard.resource_id,actor_id:guard.actor_id};
          if (key === 'state' && phase.name === 'timeout' && timeoutPending && !wrongTimeoutState) return 'pending';
          return key === 'allowed' ? allowed : scenarioFacts[phase.name][key];
        },
      };
      const page = {...phonePage(),step:async()=>{},
        interceptFirst:(_path,_methods,callback)=>{
          arm = callback;
          return {dispatched:()=>dispatched,async release() {
            if (!arming) return;
            events.push('cancel');
            finishArming();
            await arming;
            if (releaseFails) throw Error('test-browser-release-failed');
          }};
        },
        receipt:async (path,since,_methods,_exact,options) => {
          if (path==='/read') {
            const restored = events.includes('restore');
            events.push(restored ? 'guard-after' : 'guard-before');
            return {method:'GET',status:200,body:{...guard,pending_reason:changeGuard && restored ? 'test-changed' : null}};
          }
          if (path === '/write/operations/'+key) return {method:'GET',status:200,sequence:since+1,
            body:{...guard,operation_id:key,schema_version:2,expected_revision:2,state:bidState}};
          if (path==='/fault/'+faultKey) return {method:'GET',status:200,sequence:since+1,
            body:recovered ? {...guard,operation_id:faultKey,revision:3,...readDrift} : undefined};
          if (dispatched && !recovered) assert.equal(options?.networkId,'test-fault-network');
          if (dispatched) return {...request,sequence:since+1,
            responseRequestId:leakedRequestId ?? 'test-request',
            networkId:unrelated ? 'test-later-network' : dispatched.networkId,status:recovered || confirmedBeforeRetry || timeoutPending ? 200 : status,
            body:recovered ? {auction_id:bidAuction,status:pending ? 'pending' : 'succeeded',code:pending ? 'pending' : 'accepted',
              revision:3,operation_id:key} : scenario === 'denied' && status === 200
              ? {auction_id:guard.subject_id,status:'denied',code:'denied',revision:2,operation_id:key} : scenario === 'stale'
                ? publicError(bidState ? 'http_error' : conflict ? 'idempotency_conflict' : 'stale_revision',
                  bidState ? 'The request could not be completed.' : 'Review the current auction and fee preview.')
                : scenario === 'timeout' ? (confirmedBeforeRetry
                  ? {auction_id:guard.subject_id,status:'succeeded',code:'accepted',revision:3,operation_id:key}
                  : timeoutPending ? {auction_id:guard.subject_id,status:'pending',code:'pending',revision:2,operation_id:key}
                    : unavailableTimeline) : invalidOrigin ? publicError('invalid_origin','The request could not be completed.') : {...denialBody(403),error:{...denialBody(403).error,request_id:leakedRequestId ?? 'test-request'}}};
          return {method:'POST',status:200,requestBody:bidInput,requestHeaders:{'idempotency-key':guardKey},
            body:{auction_id:bidAuction,status:'succeeded',code:'accepted',revision:2,operation_id:guardKey}};
        },
      };
      try {
        assert.equal((await executeCase(page,row,binding,200)).operation_id,guardKey);
      } finally {
        if (failWhileArming) assert.deepEqual(events,['guard-before','arm','cancel','restore']);
        else if (wrongTimeoutState || invalidOrigin || leakedRequestId || allowed || unrelated || conflict || confirmedBeforeRetry || (bidState && bidState !== 'stale')) assert.deepEqual(events,['guard-before','arm','dispatch','restore']);
        else if (key===faultKey) assert.deepEqual(events,['guard-before','arm','dispatch','restore',
          ...(scenario==='timeout'?['retry']:[]),...(!pending && !Object.keys(readDrift).length ? ['guard-after'] : [])]);
        else assert.deepEqual(events,['guard-before']);
      }
    }
    await check(faultKey);
    if (scenario === 'denied' && status === 200) {
      await assert.rejects(check(faultKey,{failWhileArming:true}),/test-control-failed/);
      await assert.rejects(check(faultKey,{failWhileArming:true,releaseFails:true}),/fault-restoration-failed/);
    }
    await assert.rejects(check(faultKey,{unrelated:true}),/observation-deadline/);
    await assert.rejects(check(guardKey),/mutation-binding-missing/);
    await assert.rejects(check(faultKey,{changeGuard:true}),/durable-binding-differs/);
    if (scenario === 'denied') {
      await assert.rejects(check(faultKey,{allowed:true}),/observation-deadline/);
      for (const reference of [bidAuction,bidActor,guardKey,faultKey]) {
        await assert.rejects(check(faultKey,{leakedRequestId:'test-request-'+reference.toUpperCase()}),
          /scenario-observation-missing/);
      }
    }
    if (scenario === 'denied' && status === 403) {
      await assert.rejects(check(faultKey,{invalidOrigin:true}),/scenario-observation-missing/);
    }
    if (scenario === 'stale') {
      await check(faultKey,{bidState:'stale'});
      await assert.rejects(check(faultKey,{bidState:'accepted'}),/observation-deadline/);
      await assert.rejects(check(faultKey,{conflict:true}),/scenario-observation-missing/);
    }
    if (scenario === 'timeout') {
      await check(faultKey,{timeoutPending:true});
      await assert.rejects(check(faultKey,{timeoutPending:true,wrongTimeoutState:true}),/observation-deadline/);
      await assert.rejects(check(faultKey,{confirmedBeforeRetry:true}),/scenario-observation-missing/);
      await assert.rejects(check(faultKey,{pending:true}),/observation-deadline/);
      for (const readDrift of [{operation_id:guardKey},{revision:4},{state:'pending'},
        {actor_id:'test-other'},{subject_id:'test-other'}]) {
        await assert.rejects(check(faultKey,{readDrift}),/observation-deadline/);
      }
    }
  }
});

test('a successful HTTP bid response establishes denial only with the matching negative DTO', () => {
  const body = {status:'denied',code:'denied',operation_id:'test-key',auction_id:'test-auction',revision:2};
  const check = changes => matchesDenial({status:200,body:{...body,...changes}},'bid','test-key','test-auction');
  assert.equal(check({}),true);
  for (const changes of [{status:'succeeded'},{code:'accepted'},{operation_id:'test-other-key'},
    {auction_id:'test-other-auction'},{revision:undefined},{maximum_minor:120000},
    {extra:{maximum_minor:120000}}]) assert.equal(check(changes),false);
});

test('gateway rejections cannot prove a protected command was denied', () => {
  const check = (journey,status,body) => matchesDenial(
    {status,body,responseRequestId:'test-request'},journey,'test-key','test-resource');
  assert.equal(check('consent',403,denialBody(403)),true);
  assert.equal(check('customize',404,denialBody(404)),true);
  assert.equal(check('service',403,{error:{code:'denied',details:{candidates:[]}}}),true);
  assert.equal(check('dispute',403,{error:{code:'denied',message:'denied',details:{closing_at:null}}}),true);
  for (const closing_at of [undefined,'2027-01-05T12:00:00Z']) {
    assert.equal(check('dispute',403,{error:{code:'denied',message:'denied',details:{closing_at}}}),false);
  }
  for (const journey of Object.keys(dtoAdapters)) {
    for (const [status,code] of [[403,'invalid_origin'],[403,'forbidden'],[404,'not_found']]) {
      assert.equal(check(journey,status,publicError(code,'The request could not be completed.')),false);
    }
    assert.equal(check(journey,404,{detail:'Not Found'}),false);
  }
});

test('logout requires the configured denial status and a public request ID at the original private lookup', async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const path = '/operation/test-key';
  const binding = {operation_id:'test-key',actor_id:'test-person',resource_id:'test-auction',provider_revision:'2'};
  const recipe = {
    proof:{...dtoAdapters.bid,adapter:'bid',reconcilePath:path},
    lookup:async () => {},
    identity:async () => ({signedIn:false}),
    phases:[{name:'logout',steps:[],assertions:[],path,status:401,fields:{signed_in:{source:'browser'}}}],
  };
  const check = (status, requestId = 'test-request') => observePhases({
    mark:() => 0,
    receipt:async () => {
      const body = denialBody(status);
      body.error.request_id = requestId;
      return {method:'GET',sequence:1,status,responseRequestId:requestId,body};
    },
  },{scenario:'logout',journey:'bid'},recipe,binding.operation_id,Infinity,
  async observe => {const value = await observe(); assert.ok(value); return value;},binding);
  await check(401);
  await assert.rejects(check(404));
  for (const privateReference of [binding.resource_id,binding.operation_id,binding.actor_id]) {
    await assert.rejects(check(401,privateReference),/scenario-observation-missing/);
    await assert.rejects(check(401,'request-'+privateReference),/scenario-observation-missing/);
  }
});

test('appointment and dispute denials reject private references in the response header', async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const path = '/private/test-resource';
  const envelopes = {
    service: {error:{code:'denied',details:{candidates:[]}}},
    dispute: {error:{code:'denied',message:'denied',details:{closing_at:null}}},
  };
  for (const [journey,body] of Object.entries(envelopes)) {
    const binding = {operation_id:'test-key',actor_id:'test-person',resource_id:'test-resource',provider_revision:'2',
      ...(journey === 'dispute' ? {evidenceReferences:['test-uploaded-evidence','test-other-evidence']} : {})};
    const recipe = {
      proof:{...dtoAdapters[journey],adapter:journey,reconcilePath:path},
      lookup:async () => {},
      identity:async () => ({signedIn:false}),
      phases:[{name:'logout',steps:[],assertions:[],path,status:403,fields:{signed_in:{source:'browser'}}}],
    };
    const check = responseRequestId => observePhases({
      mark:() => 0,
      receipt:async () => ({method:'GET',sequence:1,status:403,responseRequestId,body}),
    },{scenario:'logout',journey},recipe,binding.operation_id,Infinity,
    async observe => {const value = await observe(); assert.ok(value); return value;},binding);
    await check(undefined);
    await check('test-public-request');
    for (const reference of [binding.resource_id,binding.operation_id,binding.actor_id,...(binding.evidenceReferences ?? [])]) {
      await assert.rejects(check('request-'+reference.toUpperCase()),/scenario-observation-missing/);
    }
  }
});

test('consent privacy requires the owner operation, a revisionless denial and the new buyer list',async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const root = '/api/web/v1/eligibility/v1/consents';
  const operation = root + '/operations/test-consent-operation';
  const list = root + '?page=0';
  const binding = {operation_id:'test-consent-operation',actor_id:'test-owner',
    resource_id:'test-consent',provider_revision:'2',consent:consentTerms};
  async function check({mounted = true, leaked = false, denialLeak, echoedRequestId = 'test-request', listLeak,
    paginated = false, headerLeakPage} = {}) {
    let actor = 'test-owner';
    let sequence = 0;
    const requests = [];
    const value = {
      proof:{adapter:'consent',reconcilePath:list,privateList:'/other-list',privatePath:'/other-operation'},
      lookup:async ({path}) => { requests.push(path); },
      identity:async () => ({actorId:actor,signedIn:true}),
      phases:[{name:'switch-account',targetActor:'test-other',steps:[{action:'click'}],assertions:[],
        path:root+'/operations/{{operation_id}}',status:404,fields:{account_changed:{source:'browser'}}}],
    };
    await observePhases({
      mark:() => ++sequence, visible:async () => true,
      step:async () => { actor = 'test-other'; },
      receipt:async (path,since) => {
        const receipt = {method:'GET',sequence:since+1};
        if (path === operation && actor === 'test-owner' && mounted) {
          return {...receipt,status:200,body:{effective_grant:false,
            consent:{...consentTerms,id:binding.resource_id,buyer_id:actor,revision:2,status:'active'}}};
        }
        if (path === operation) {
          const body = denialBody(404);
          body.error.request_id = echoedRequestId;
          const consent = {id:binding.resource_id,buyer_id:binding.actor_id,revision:2,status:'active'};
          if (denialLeak === 'body') body.consent = consent;
          if (denialLeak === 'details') body.error.details.consent = consent;
          if (denialLeak === 'message') body.error.message += ' ' + binding.resource_id;
          if (denialLeak === 'request_id') body.error.request_id = binding.resource_id;
          return {...receipt,status:404,responseRequestId:echoedRequestId,body};
        }
        const page = requests.includes(root + '?page=1') ? 1 : 0;
        assert.equal(path,page === 0 ? list : root + '?page=1');
        const consent = {id:'test-other-consent',buyer_id:actor,brand_id:'test-brand',request_id:'test-draft',
          request_revision:1,revision:1,purpose:'brand-request-identity',policy_version:'demo-identity-v1',
          status:'active',created_at:'2027-01-05T12:00:00Z',updated_at:'2027-01-05T12:00:00Z'};
        const outgoing = {...consent,id:binding.resource_id,buyer_id:binding.actor_id};
        const rows = Array.from({length:paginated && page === 0 ? 25 : 1}, (_, index) =>
          ({...consent,id:consent.id + '-' + (page * 25 + index)}));
        if (leaked) rows[0] = outgoing;
        if (listLeak === 'row') rows[0].other = outgoing;
        if (listLeak === 'field') rows[0].request_id = outgoing;
        return {...receipt,status:200,responseRequestId:page === headerLeakPage
          ? 'request-' + binding.resource_id.toUpperCase() : 'test-public-request',
          body:{total:paginated ? 26 : 1,page,consents:rows,
          ...(listLeak === 'envelope' ? {other:outgoing} : {})}};
      },
    },{scenario:'cross-account',journey:'consent'},value,binding.operation_id,Infinity,
    async fn => {const result = await fn(); assert.ok(result); return result;},binding);
    assert.deepEqual(requests,[operation,operation,list,...(paginated ? [root + '?page=1'] : [])]);
  }
  await check();
  await check({paginated:true});
  for (const headerLeakPage of [0,1]) {
    await assert.rejects(check({paginated:true,headerLeakPage}),/scenario-observation-missing/);
  }
  await assert.rejects(check({mounted:false}));
  await assert.rejects(check({leaked:true}),/scenario-observation-missing/);
  for (const listLeak of ['row','field','envelope']) {
    await assert.rejects(check({listLeak}),/scenario-observation-missing/);
  }
  for (const denialLeak of ['body','details','message','request_id']) {
    await assert.rejects(check({denialLeak}),/scenario-observation-missing/);
  }
  for (const reference of [consentTerms.request_id,consentTerms.brand_id]) {
    await assert.rejects(check({echoedRequestId:'request-' + reference.toUpperCase()}),/scenario-observation-missing/);
  }
});

for (const journey of ['bid','dispute']) test(journey + ' lost response verifies its pending lookup before exact replay',async () => {
  const dispute = journey === 'dispute';
  const row = connectedCases.find(row => row.journey === journey && row.scenario === 'lost-response');
  const key = bidOperation;
  const checksum = 'a'.repeat(64);
  const evidence = [{reference:'test-uploaded-evidence',sha256:checksum,size:42,media_type:'application/pdf'}];
  const request = captureRequest({method:'POST',headers:{'Idempotency-Key':key},postData:JSON.stringify(dispute ? {operation_id:key,subject_id:'test-subject',organization_id:'test-org',evidence} : bidInput)},3);
  const base = recipe(row);
  const read = {...(dispute ? {schema_version:'disputes.v1',currency:'USD',organization_id:'test-org'} : bidRead),operation_id:key,actor_id:bidActor,subject_id:dispute ? 'test-subject' : bidAuction,revision:2,state:dispute ? 'open' : 'accepted'};
  async function check({delivered = false, pendingDrift, changed = false, recoveryPath,
    uploadDrift, missingUpload = false, missingPersistedEvidence = false, persistedMetadataDrift} = {}) {
    let arm;
    const events = [];
    const reopened = [];
    const value = {...base,boundary:'connected',journey,scenario:row.scenario,identity:bidIdentity,recoveryPath,
      reconcile:[{action:'lookup',path:'/read'}],
      proof:{...base.proof,actorId:bidActor,adapter:journey,...dtoAdapters[journey],resourceId:read.subject_id},
      lookup:async ({path}) => {
        if (path === '/pending/'+key) events.push('lookup');
        else assert.equal(path,'/read');
      },
      control:async ({step,operationId,command}) => {
        assert.deepEqual(command,{path:'/write',method:'POST',headers:request.requestHeaders,body:request.postData});
        assert.equal(operationId,key);
        assert.equal(step.path,'/write');
        assert.deepEqual(events,['sent','discarded','lookup','pending']);
        events.push('replay');
      },
      observe:async ({key}) => ({state:'confirmed',mutation_count:1})[key],
      phases:[{name:'lost-response',steps:[{action:'fault',name:'recover'},{action:'lookup'}],assertions:base.assertions,
        path:'/pending/{{operation_id}}',status:200,fields:{response_lost:{source:'browser'},state:{source:'lookup'}}},
      {name:'recover',steps:[{action:'fault',name:'recover'}],assertions:base.assertions,
        path:'/read',status:200,fields:{state:{source:'suite'},mutation_count:{source:'suite'}}}],
    };
    const page = {...phonePage(),
      visible:async (selector,text) => selector !== 'h1' || !text || !dispute
        || !events.includes('replay') || reopened.at(-1)?.selector === 'form:has(#dispute-subject) button[type=submit]',
      interceptFirst:(_path,_methods,callback,options) => {
        assert.equal(options.discardResponse,true);
        arm = callback;
        return {release() {},failed:() => {
          if (delivered) throw Error('restart-response-delivered');
          events.push('discarded');
          return {request,path:'/write',discarded:true};
        }};
      },
      step:async step => {
        if (dispute && events.includes('replay')) {
          assert.ok(events.includes('reconciled'));
          reopened.push(step);
          return;
        }
        if (step.action === 'click') {
          await arm(request);
          events.push('sent');
        }
      },
      receipt:async (path,since) => {
        if (path === '/api/web/v1/trust/v1/disputes/evidence/test-subject?organization_id=test-org') {
          if (missingUpload) return null;
          return {method:'POST',status:200,sequence:2,body:{...evidence[0],...uploadDrift},
            requestHeaders:{'idempotency-key':key,'x-content-sha256':checksum,'content-type':'application/pdf'}};
        }
        if (path === '/pending/'+key) {
          if (!pendingDrift) events.push('pending');
          return {method:'GET',status:200,sequence:since+1,
            body:{...read,schema_version:dispute ? 'disputes.v1' : 2,
              ...(dispute ? {currency:'USD'} : {}),state:dispute ? 'hold_pending' : 'pending',...pendingDrift}};
        }
        if (path === '/read') {
          events.push('reconciled');
          return {method:'GET',status:200,sequence:since+1,
            body:dispute ? {case:{...read,evidence:missingPersistedEvidence ? []
              : [{...evidence[0],...persistedMetadataDrift}]}} : read};
        }
        return {...request,bodyDigest:changed ? 'test-different-body' : request.bodyDigest,status:200,
          body:dispute ? read : {auction_id:bidAuction,revision:2,status:'succeeded',code:'accepted',operation_id:key}};
      },
    };
    const result = await executeCase(page,row,value,changed || pendingDrift || uploadDrift
      || missingUpload || missingPersistedEvidence || persistedMetadataDrift ? 100 : 1000);
    assert.equal(result.operation_id,key);
    assert.equal(Object.hasOwn(result,'evidenceReferences'),false);
    assert.equal(Object.hasOwn(result,'evidenceMetadata'),false);
    assert.equal(events.filter(event => event === 'replay').length,1);
    if (dispute) assert.deepEqual(reopened,[
      recoveryPath ? {action:'navigate',path:'/en/disputes?subject=test-subject'} : {action:'reload'},
      {action:'fill',selector:'#dispute-subject',value:read.subject_id},
      {action:'fill',selector:'#dispute-organization',value:read.organization_id},
      {action:'click',selector:'form:has(#dispute-subject) button[type=submit]'},
    ]);
  }
  await check();
  if (dispute) await check({recoveryPath:'/en/disputes?subject={{resource_id}}'});
  if (dispute) {
    await assert.rejects(check({missingUpload:true}),/observation-deadline/);
    await assert.rejects(check({uploadDrift:{reference:'test-other-upload'}}),/observation-deadline/);
    await assert.rejects(check({missingPersistedEvidence:true}),/observation-deadline/);
    await assert.rejects(check({persistedMetadataDrift:{sha256:'b'.repeat(64),size:43,media_type:'image/png'}}),
      /observation-deadline/);
  }
  await assert.rejects(check({delivered:true}),/restart-response-delivered/);
  for (const pendingDrift of [{operation_id:'test-unrelated'},{subject_id:'test-other-subject'},
    {actor_id:'test-other-actor'},{state:dispute ? 'pending' : 'accepted'},
    ...(dispute ? [{organization_id:null},{organization_id:'test-other-org'}] : [])]) {
    await assert.rejects(check({pendingDrift}),/observation-deadline/);
  }
  await assert.rejects(check({changed:true}),/observation-deadline/);
});

test('tracking lost response checks pending entries on the interrupted timeline before replaying its GET',async () => {
  const row = connectedCases.find(row => row.journey === 'track' && row.scenario === 'lost-response');
  const order = 'test-order';
  const path = '/api/web/v1/communications/v1/order-timeline/' + order;
  const assertions = [{selector:'p',text:'Order timeline'}];
  const timeline = timelineBody({orderId:order,operationId:'test-order-operation'});
  async function check(pendingBody, {observePath = path, shouldReplay = true, discardedBody = timeline,
    replayBody = timeline, finalBody = replayBody, timeout = 1000} = {}) {
    let paused, replayed = false, lookups = 0;
    const value = {
      boundary:'connected',journey:'track',scenario:row.scenario,identity,assertions,
      steps:[{action:'navigate',path:'/orders/'+order}],reconcile:[{action:'lookup',path}],
      proof:{...dtoAdapters.track,adapter:'track',path,reconcilePath:path,resourceId:order,
        actorId:'test-person',status:200,reconcileStatus:200},
      lookup:async ({path:observedPath}) => {assert.equal(observedPath,path); lookups++;},
      control:async ({step,operationId}) => {
        assert.equal(step.path,path);
        assert.equal(operationId,order);
        assert.equal(lookups,1);
        assert.equal(replayed,false);
        replayed = true;
      },
      observe:async ({key}) => ({state:'confirmed',mutation_count:0})[key],
      phases:[
        {name:'lost-response',path:observePath,status:200,steps:[{action:'lookup',path:observePath}],
          assertions,fields:{response_lost:{source:'browser'},state:{source:'lookup'}}},
        {name:'recover',path,status:200,steps:[{action:'fault',name:'recover'},{action:'lookup',path}],
          assertions,fields:{state:{source:'suite'},mutation_count:{source:'suite'}}},
      ],
    };
    const request = captureRequest({method:'GET'},1);
    const page = {...phonePage(),
      interceptFirst(interruptedPath,methods,arm,options) {
        assert.equal(interruptedPath,path);
        assert.deepEqual(methods,['GET']);
        assert.equal(options.discardResponse,true);
        paused = () => arm(request);
        return {failed:() => ({path,request,discarded:true,
          reply:{...request,path,status:200,body:discardedBody}}),release() {}};
      },
      step:async () => paused(),
      receipt:async (observedPath,since,methods,exact) => {
        assert.equal(observedPath,path);
        assert.deepEqual(methods,['GET']);
        if (!replayed) assert.equal(exact,true);
        const body = replayed ? (lookups === 1 ? replayBody : finalBody) : pendingBody;
        return {status:200,method:'GET',sequence:since+1,body};
      },
    };
    try {
      return await executeCase(page,row,value,timeout);
    } finally {
      assert.equal(replayed,shouldReplay);
    }
  }
  for (const field of ['milestones','financial']) {
    const entries = timeline[field].map((entry,index) => index === 0 ? {...entry,state:'pending'} : entry);
    assert.equal((await check({...timeline,[field]:entries})).resource_id,order);
  }
  const beforeReplay = {shouldReplay:false,timeout:100};
  await assert.rejects(check({...timeline,state:'pending'},beforeReplay),/observation-deadline/);
  const pending = {...timeline,financial:[{...timeline.financial[0],state:'pending'}]};
  await assert.rejects(check({...pending,order_id:'test-other-order'},beforeReplay),/observation-deadline/);
  await assert.rejects(check(pending,{...beforeReplay,observePath:path+'/other'}),/scenario-observation-missing/);
  await assert.rejects(check(pending,{...beforeReplay,discardedBody:null}),/scenario-observation-missing/);
  await assert.rejects(check({...pending,financial:[{...pending.financial[0],amount_minor:111}]},beforeReplay),
    /observation-deadline/);
  const milestones = timeline.milestones.map(entry => entry.source === 'custody'
    ? {...entry,state:'unavailable',revision:null,operation_id:null,occurred_at:null} : entry);
  for (const drift of [{operation_id:'test-other-operation'},{revision:3},
    {watch_id:'test-other-watch'},{milestones}]) {
    await assert.rejects(check({...pending,...drift},beforeReplay),/observation-deadline/);
    await assert.rejects(check(pending,{replayBody:{...timeline,...drift}}),/durable-binding-differs/);
    await assert.rejects(check(pending,{finalBody:{...timeline,...drift},timeout:100}),/observation-deadline/);
  }
});

test('listing recovery discovers the discarded draft and runs its declared checks before replay', async () => {
  const row = connectedCases.find(row => row.journey === 'sell' && row.scenario === 'lost-response');
  const key = 'test-draft-operation';
  const path = '/api/web/v1/catalog/v1/seller/listings';
  const listing = {id:'test-new-draft',status:'draft',revision:1,facts:listingFacts};
  const readPath = path + '/{{resource_id}}';
  const request = captureRequest({method:'POST',headers:{'Idempotency-Key':key},postData:'{}'},1);
  const reply = {...request,status:201,body:listing};
  async function check({discarded = true, observed = true, wrongDraft = false, replayDrift = false,
    alert = true, update = false, retryRevision = '1', replayHeaders = {}} = {}) {
    const commandPath = update ? path + '/' + listing.id : path;
    const captured = update ? captureRequest({method:'PUT',
      headers:{'Idempotency-Key':key,'If-Match':'1','Content-Type':'application/json','X-Content-SHA256':'test-checksum'},
      postData:'{"facts":{"reference":"test-reference"}}'},1) : request;
    const response = update ? {...captured,status:200,body:listing} : reply;
    const calls = [];
    const mountedPath = '/en/seller/listings/' + listing.id;
    const base = recipe(row);
    const value = {...base,boundary:'connected',journey:'sell',scenario:row.scenario,identity,
      recoveryPath:'/en/seller/listings/{{resource_id}}',
      proof:{...base.proof,...dtoAdapters.sell,adapter:'sell',path:commandPath,reconcilePath:readPath,status:response.status},
      reconcile:[{action:'lookup',path:readPath}],
      phases:[
        {name:'lost-response',path:readPath,status:200,assertions:base.assertions,
          steps:[{action:'key',key:'Tab'},{action:'lookup',path:readPath}],
          fields:{response_lost:{source:'suite'},state:{source:'lookup'}}},
        {name:'recover',path:readPath,status:200,assertions:base.assertions,
          steps:[{action:'lookup',path:readPath}],fields:{state:{source:'suite'},mutation_count:{source:'suite'}}},
      ],
      lookup:async ({path}) => {
        assert.equal(path,readPath.replace('{{resource_id}}',listing.id));
        calls.push('read');
      },
      control:async ({operationId,command}) => {
        if (update) assert.equal(command.headers['if-match'],'1');
        assert.equal(operationId,key);
        assert.deepEqual(calls.slice(0,3),['Tab','read','observed']);
        calls.push('retry');
      },
      observe:async ({key,interruption}) => {
        if (key === 'response_lost') {
          assert.equal(interruption.discarded,true);
          calls.push('observed');
          return observed;
        }
        return {state:'confirmed',mutation_count:1}[key];
      },
    };
    const page = {...phonePage(),
      visible:async (selector,text) => selector === '[role="alert"]'
        ? alert && text === "This service is temporarily unavailable. No sale or payment has been assumed."
        : selector !== 'h1' || !calls.includes('retry') || calls.includes(mountedPath),
      interceptFirst(_path,_methods,arm) {
        return {failed:async () => {
          await arm(captured);
          return {path:commandPath,request:captured,reply:response,discarded};
        },release() {}};
      },
      step:async step => {
        if (step.action === 'key') calls.push(step.key);
        if (step.path === mountedPath) {
          assert.deepEqual(calls.slice(-2),['retry','read']);
          calls.push(step.path);
        }
      },
      receipt:async (url,since,methods) => url === commandPath && methods.includes(captured.method)
        ? {...response,requestHeaders:update
          ? {...captured.requestHeaders,'if-match':retryRevision ?? undefined,...replayHeaders}
          : response.requestHeaders,body:replayDrift ? {...listing,revision:2} : listing}
        : {sequence:since+1,method:'GET',status:200,body:wrongDraft ? {...listing,id:'test-other-draft'} : listing},
    };
    try {
      return await executeCase(page,row,value,100);
    } finally {
      assert.equal(calls.includes('retry'),discarded && observed && !wrongDraft && alert);
    }
  }
  assert.equal((await check()).resource_id,listing.id);
  await assert.rejects(check({alert:false}),/observation-deadline/);
  await assert.rejects(check({discarded:false}),/lost-response-not-discarded/);
  await assert.rejects(check({observed:false}),/observation-deadline/);
  await assert.rejects(check({wrongDraft:true}),/observation-deadline/);
  await assert.rejects(check({replayDrift:true}),/durable-binding-differs/);
  assert.equal((await check({update:true})).resource_id,listing.id);
  for (const retryRevision of [null,'2']) {
    await assert.rejects(check({update:true,retryRevision}),/observation-deadline/);
  }
  for (const header of ['content-type','x-content-sha256']) {
    for (const value of [undefined,'test-different']) {
      await assert.rejects(check({update:true,replayHeaders:{[header]:value}}),/observation-deadline/);
    }
  }
});

test('a discarded confirmation for a new payment attempt reconciles checkout before replay', async () => {
  const row = connectedCases.find(row => row.journey === 'pay' && row.scenario === 'lost-response');
  const key = 'test-payment-operation';
  const attempt = {...paymentTerms,id:'test-attempt',buyer_id:'test-person',order_id:'test-order',sequence:2,state:'confirmed'};
  const template = '/api/web/v1/orders/v1/payment-attempts/{{attempt_id}}/simulate';
  const path = template.replace('{{attempt_id}}',attempt.id);
  const checkout = '/api/web/v1/orders/v1/orders/test-order/checkout';
  const request = captureRequest({method:'POST',headers:{'Idempotency-Key':key},postData:'{"outcome":"confirmed"}'},1);
  const reply = {...request,path,status:200,body:{status:'succeeded',paid:true,attempt}};
  const base = recipe(row);
  let arm, replayed = false, lookedUp = false, pendingVisible = false;
  const value = {...base,boundary:'connected',journey:'pay',scenario:row.scenario,identity,
    proof:{...base.proof,...dtoAdapters.pay,adapter:'pay',path:template,reconcilePath:checkout},
    reconcile:[{action:'lookup',path:checkout}],
    phases:[
      {name:'lost-response',path:checkout,status:200,assertions:base.assertions,
        pendingAssertion:{selector:'[role=status]',text:'Confirmation pending'},
        steps:[{action:'lookup',path:checkout}],fields:{response_lost:{source:'browser'},state:{source:'lookup'}}},
      {name:'recover',path:checkout,status:200,assertions:base.assertions,
        steps:[{action:'lookup',path:checkout}],fields:{state:{source:'suite'},mutation_count:{source:'suite'}}},
    ],
    lookup:async ({path}) => assert.equal(path,checkout),
    control:async ({step,operationId}) => {
      assert.equal(step.path,path);
      assert.equal(operationId,key);
      assert.equal(lookedUp,true);
      assert.equal(replayed,false);
      replayed = true;
    },
    observe:async ({key}) => ({state:'confirmed',mutation_count:1})[key],
  };
  const page = {...phonePage(),
    visible:async (_selector,text) => text !== 'Confirmation pending' || pendingVisible,
    interceptFirst(pattern,_methods,callback) {
      assert.equal(pattern,template);
      arm = callback;
      return {failed:() => ({path,request,discarded:true,reply}),release() {}};
    },
    step:async step => { if (step.action === 'click') await arm(request); },
    receipt:async (url,since) => {
      if (url === path) {
        assert.equal(replayed,true);
        return reply;
      }
      assert.equal(url,checkout);
      lookedUp = true;
      return {sequence:since+1,method:'GET',status:200,body:checkoutBody(attempt)};
    },
  };
  await assert.rejects(executeCase(page,row,value,100),/observation-deadline/);
  assert.equal(replayed,false);
  pendingVisible = true;
  assert.equal((await executeCase(page,row,value)).resource_id,attempt.id);
});

test('the checkout guard allows only the observation timestamp to change', () => {
  const before = {server_time:'2027-01-05T12:00:00Z',order_revision:2,
    attempts:[{id:'test-attempt',state:'confirmed',amount_minor:100}]};
  const after = {...before,server_time:'2027-01-05T12:01:00Z'};
  assert.equal(sameGuardState('pay',before,after),true);
  assert.equal(sameGuardState('bid',before,after),false);
  assert.equal(sameGuardState('pay',before,{...after,order_revision:3}),false);
  assert.equal(sameGuardState('pay',before,{...after,attempts:[{...before.attempts[0],amount_minor:101}]}),false);
});

test('the timeline guard allows a new observation time and rejects durable drift', () => {
  const before = {as_of:'2027-01-05T12:00:00Z',revision:2,currency:'USD',
    financial:[{amount_minor:100,state:'confirmed'}],milestones:[{state:'confirmed'}]};
  const after = {...before,as_of:'2027-01-05T12:01:00Z'};
  assert.equal(sameGuardState('track',before,after),true);
  assert.equal(sameGuardState('bid',before,after),false);
  for (const drift of [{revision:3},{financial:[{amount_minor:101,state:'confirmed'}]},
    {milestones:[{state:'pending'}]}]) {
    assert.equal(sameGuardState('track',before,{...after,...drift}),false);
  }
});

for (const variant of ['sell','scoped-sell','customize','consent','withdrawal']) test(variant + ' timeout reconciles the exact retry and rereads the guard', async () => {
  const withdrawal = variant === 'withdrawal';
  const scoped = variant === 'scoped-sell';
  const journey = withdrawal ? 'consent' : scoped ? 'sell' : variant;
  const row = connectedCases.find(row => row.journey === journey && row.scenario === 'timeout');
  const root = createPaths[journey];
  const scope = scoped ? '?organization_id=test%3Aorg' : '';
  const path = root + scope;
  const consent = journey === 'consent';
  const detail = root + (consent ? '?page=0' : '/{{resource_id}}'+scope);
  const recovery = createRecoveryPaths[journey] + scope;
  const status = journey === 'sell' ? 201 : 200;
  const pending = '/pending/{{fault_operation_id}}';
  const fields = consent ? {...consentTerms,status:'active',buyer_id:'test-person'}
    : {status:'draft',...(journey === 'customize' ? {...draftInput,...draftAuthority} : {facts:listingFacts})};
  const guard = {id:'test-guard',revision:1,...fields};
  const created = withdrawal
    ? {...fields,id:'test-withdrawal',revision:2,status:'withdrawal_pending'}
    : {id:'test-new',revision:1,...fields};
  const commandPath = withdrawal ? path + '/' + created.id + '/withdraw' : path;
  const consentResult = consent => ({consent,effective_grant:false});
  const writeBody = record => consent ? consentResult(record)
    : journey === 'customize' ? {status:'succeeded',draft:record} : record;
  const key = 'test-create-retry';
  const guardPath = detail.replace('{{resource_id}}',guard.id);
  const recoveryPath = recovery.replace('{{fault_resource_id}}',created.id).replace('{{fault_operation_id}}',key);
  const request = captureRequest({method:'POST',headers:{'Idempotency-Key':key},
    postData:withdrawal ? '{"expected_revision":1}' : consent ? JSON.stringify(consentTerms)
      : journey === 'customize' ? JSON.stringify(draftInput) : '{}'},1);

  async function check({retryDraft = created, lookupDraft = created, guardAfter = guard, nextPage = false,
    changedBody = false, lookupStatus = 200} = {}) {
    let arm, dispatched, retried = false;
    const reads = [];
    const base = recipe(row);
    const value = {...base,boundary:'connected',journey,scenario:'timeout',identity,
      proof:{...base.proof,...dtoAdapters[journey],adapter:journey,path,reconcilePath:detail,status},
      reconcile:[{action:'lookup',path:detail}],
      phases:[['timeout',pending],['recover',recovery]].map(([name,path])=>({
        name,path,status:name === 'recover' ? lookupStatus : 200,assertions:base.assertions,commandPath,
        steps:[{action:'fault',name},{action:'lookup',path}],
        fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(field=>[field,{source:'suite'}])),
      })),
      lifecycle:async (_phase,operationId) => assert.equal(operationId,key),
      control:async ({step,operationId}) => {
        if (step.name === 'timeout') {
          await arm(request);
          dispatched = {request,path:commandPath,networkId:'test-listing-network'};
        } else {
          assert.equal(operationId,key);
          retried = true;
        }
      },
      lookup:async ({path}) => { reads.push(path); },
      observe:async ({key:fact,phase,receipt,operationId}) => fact === 'binding'
        ? {request_sequence:receipt.sequence,operation_id:operationId,
          resource_id:receipt.body?.id ?? receipt.body?.consent?.id ?? (withdrawal ? created.id : undefined),actor_id:'test-person'}
        : scenarioFacts[phase.name][fact],
    };
    const page = {...phonePage(),step:async()=>{},
      interceptFirst(_path,_methods,callback) {
        arm = callback;
        return {dispatched:()=>dispatched,release(){}};
      },
      receipt:async (url,since) => {
        if (url === commandPath && retried) return {...request,path:commandPath,status,
          bodyDigest:changedBody ? 'test-different-body' : request.bodyDigest,body:writeBody(retryDraft)};
        if (url === commandPath && dispatched) return {...request,sequence:since+1,networkId:dispatched.networkId,status:503,body:scoped
          ? publicError('identity_unavailable','Official business details are temporarily unavailable.') : unavailableTimeline};
        if (url === path) return {method:'POST',status,requestBody:consent ? consentTerms : request.requestBody,
          requestHeaders:{'idempotency-key':'test-guard-key'},body:writeBody(guard)};
        const observed = {method:'GET',status:200,sequence:since+1};
        if (url === guardPath) {
          if (!consent) return {...observed,body:retried ? guardAfter : guard};
          const records = nextPage && retried
            ? Array.from({length:25},(_,index) => ({...created,id:'test-consent-'+index}))
            : retried ? [created,guardAfter] : [guard];
          return {...observed,body:{consents:records,page:0,total:nextPage && retried ? 26 : records.length}};
        }
        if (consent && url === path+'?page=1') return {...observed,body:{consents:[guardAfter],page:1,total:26}};
        if (url === recoveryPath) return {...observed,status:lookupStatus,
          body:consent ? consentResult(lookupDraft) : lookupDraft};
        assert.equal(url,'/pending/'+key);
        return observed;
      },
    };
    const result = await executeCase(page,row,value,200);
    assert.equal(result.resource_id,guard.id);
    assert.deepEqual(reads,[guardPath,'/pending/'+key,recoveryPath,guardPath,...(nextPage ? [path+'?page=1'] : [])]);
  }

  await check();
  if (variant === 'sell') await assert.rejects(check({lookupStatus:503}),/observation-deadline/);
  if (consent) await check({nextPage:true});
  await assert.rejects(check({changedBody:true}),/observation-deadline/);
  await assert.rejects(check({retryDraft:guard}),/observation-deadline/);
  await assert.rejects(check({lookupDraft:{...created,revision:created.revision + 1}}),/observation-deadline/);
  if (consent) {
    await assert.rejects(check({lookupDraft:{...created,request_revision:created.request_revision + 1}}),
      /observation-deadline/);
    if (!withdrawal) {
      await assert.rejects(check({retryDraft:{...created,brand_id:'test-other-brand'}}),/observation-deadline/);
    }
  }
  if (withdrawal) {
    for (const drift of [{status:'active'},{buyer_id:'test-other'},{id:'test-other'}]) {
      await assert.rejects(check({retryDraft:{...created,...drift}}),/observation-deadline/);
      await assert.rejects(check({lookupDraft:{...created,...drift}}),/observation-deadline/);
    }
    await assert.rejects(check({retryDraft:{...created,revision:1}}),/observation-deadline/);
  }
  await assert.rejects(check({guardAfter:{...guard,revision:2}}),consent ? /durable-binding-differs/ : /observation-deadline/);
});

test('offline and reconnect require distinct fresh requests even at the same URL', async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const path = '/operation/'+bidOperation;
  const binding = {bid:bidTerms,operation_id:bidOperation,actor_id:bidActor,resource_id:bidAuction,provider_revision:'2'};
  const body = {...bidRead,operation_id:bidOperation,actor_id:bidActor,subject_id:bidAuction,revision:2,state:'accepted'};
  const phases = ['offline','reconnect'].map(name => ({name,path,status:200,steps:[],assertions:[],
    fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(key=>[key,{source:'suite'}]))}));
  const recipe = {identity:bidIdentity,phases,proof:{adapter:'bid',read:dtoAdapters.bid.read,reconcilePath:path},
    observe:async ({phase,key}) => scenarioFacts[phase.name][key]};
  const check = sequences => observePhases({
    mark:()=>2, receipt:async (_path,_since,_methods,_exact,{earliest}) => ({
      sequence:earliest ? sequences[0] : sequences.at(-1),method:'GET',status:200,body,
    }),
  },{journey:'bid',scenario:'offline'},recipe,binding.operation_id,Infinity,
  async check => assert.ok(await check()),binding);
  await check([3,4]);
  await assert.rejects(check([3]));
  await assert.rejects(check([2,3]));
});

test('tracking recovery, duplicate and reconnect require fresh typed reads with zero mutations', async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const path = '/timeline/test-order';
  const timeline = timelineBody({operationId:'test-key'});
  const binding = trackingBinding(timeline);
  const cases = [['upstream-isolation',['recover']],['duplicate',scenarioRules.duplicate],['offline',scenarioRules.offline]];
  for (const [scenario,names] of cases) {
    const phases = names.map(name => ({name,path,status:200,steps:[],assertions:[],
      fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(key => [key,{source:'suite'}]))}));
    async function check({mutations = 0, revision = 2, fresh = true} = {}) {
      const recipe = {identity,phases,proof:{adapter:'track',read:dtoAdapters.track.read,reconcilePath:path},
        observe:async ({phase,key}) => key === 'mutation_count' ? mutations : scenarioFacts[phase.name][key]};
      const page = {
        mark:() => 2,
        receipt:async (_path,since,_methods,_exact,{earliest}) => ({
          sequence:fresh ? (earliest ? 3 : since+1) : since,
          method:'GET',status:200,body:{...timeline,revision},
        }),
      };
      return observePhases(page,{journey:'track',scenario},recipe,binding.operation_id,Infinity,
        async observe => assert.ok(await observe()),binding);
    }
    await check();
    await assert.rejects(check({mutations:1}));
    await assert.rejects(check({revision:3}));
    await assert.rejects(check({fresh:false}));
  }
});

test('tracking recovery verifies a fresh timeline separately from suite observations', async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const timelinePath = '/timeline/test-order';
  const observationPath = '/recovery-status';
  const binding = trackingBinding();
  const row = {journey:'track',scenario:'upstream-isolation'};
  async function check({revision = 2, mutations = 0, stale = false, staleObservation = false} = {}) {
    const lookups = [];
    const value = {identity,proof:{...dtoAdapters.track,adapter:'track',reconcilePath:timelinePath,reconcileStatus:200},
      lookup:async ({path}) => { lookups.push(path); },
      phases:[{name:'recover',path:observationPath,status:200,assertions:[],
        steps:[{action:'lookup',path:observationPath}],
        fields:{state:{source:'suite'},mutation_count:{source:'suite'}}}],
      observe:async ({key,receipt}) => {
        assert.deepEqual(receipt.body,{available:true});
        return {state:'confirmed',mutation_count:mutations,binding:{...binding,
          request_sequence:receipt.sequence,revision:2}}[key];
      }};
    const page = {mark:() => lookups.length,receipt:async (path,since,methods,exact) => {
      assert.deepEqual(methods,['GET']);
      assert.equal(exact,true);
      return path === timelinePath
        ? {sequence:since+Number(!stale),method:'GET',status:200,body:{...timelineBody(),revision}}
        : {sequence:since+Number(!staleObservation),method:'GET',status:200,body:{available:true}};
    }};
    try {
      await observePhases(page,row,value,binding.operation_id,Infinity,
        async observe => assert.ok(await observe()),binding);
    } finally {
      assert.deepEqual(lookups,[observationPath,timelinePath]);
    }
  }
  await check();
  for (const options of [{revision:3},{mutations:1},{stale:true},{staleObservation:true}]) {
    await assert.rejects(check(options));
  }
});

test('logout and account switching reject a private query value left after purge', async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const path = '/operation/test-key';
  const binding = {operation_id:'test-key',actor_id:'test-person',resource_id:'test-auction',provider_revision:'2'};
  for (const scenario of ['logout','cross-account']) {
    const signedIn = scenario === 'cross-account';
    const status = signedIn ? 403 : 401;
    const actorId = signedIn ? 'test-other' : undefined;
    const outgoing = {name:'bt_refresh',path:'/',domain:'127.0.0.1',httpOnly:true,value:'test-outgoing'};
    const phase = {name:'purged',path,status,steps:[],assertions:[],privateSelectors:['#private'],
      privateQueryKeys:['draft'],storageKeys:['test-private'],fields:{private_state_count:{source:'browser'}}};
    const check = search => {
      const inspect = (_name, phase) => inspectPrivateState(async () => ({
        cookies:signedIn ? [{...outgoing,value:'test-current'}] : [],
      }), expression => runInNewContext(expression,{
        location:{search},URLSearchParams,caches:{keys:async () => []},indexedDB:{databases:async () => []},
        document:{querySelector:() => null},localStorage:{length:0,getItem:() => null},sessionStorage:{length:0,getItem:() => null},
      }),'http://127.0.0.1:3000',phase);
      return observePhases({
        mark:() => 0, sessionCookies:async () => [outgoing], inspect,
        fact:async (_key, phase) => await inspect('purged',phase) ? 0 : null,
        receipt:async () => ({sequence:1,method:'GET',status,responseRequestId:'test-request',body:denialBody(status)}),
      },{journey:'bid',scenario},{
        proof:{...dtoAdapters.bid,adapter:'bid',reconcilePath:path},
        identity:async () => ({signedIn,actorId}),lookup:async () => {},
        phases:[signedIn
          ? {...phase,name:'switch-account',targetActor:actorId,fields:{account_changed:{source:'browser'}}}
          : {...phase,name:'logout',fields:{signed_in:{source:'browser'}}},phase],
      },binding.operation_id,Infinity,async observe => {
        const result = await observe();
        if (!result) throw Error('purge-observation-missing');
        return result;
      },binding);
    };
    await check('?view=summary');
    await assert.rejects(check('?draft=test-private-draft'),/purge-observation-missing/);
  }
});

test('single-surface retention and logout wait for the locale refresh', async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const binding = {bid:bidTerms,operation_id:bidOperation,actor_id:bidActor,resource_id:bidAuction,provider_revision:'2'};
  const path = '/operation/'+bidOperation;
  const maximumPath = '/api/web/v1/auction/v2/auctions/'+bidAuction+'/maximum';
  const retained = {file:'#file',password:'#password',options:['#option'],filters:['#filter'],
    step:'#step',operationReference:'#operation',query:['draft']};
  const phases = [
    {name:'language',retention:retained,path,status:200,steps:[{action:'click',selector:'#arabic'}],assertions:[],
      fields:{language_changed:{source:'browser'},retained_private_values:{source:'browser'}}},
    {name:'purged',privateSelectors:['#declared'],privateQueryKeys:['operation','draft'],storageKeys:['test-private'],path,status:401,
      steps:[{action:'click',selector:'#english'},{action:'wait-language',language:'en'},
        {action:'fault',name:'logout'}],assertions:[],fields:{private_state_count:{source:'browser'}}},
  ];
  async function check({remaining,dropFile = false,dropOnReturn,remount = false,storageLeak = false} = {}) {
    let signedIn = true, language = 'en', committed = 'en', refreshPending = false, returned = false;
    const events = [];
    const inspect = (_name, phase) => {
      assert.deepEqual(phase.privateQueryKeys,['operation','draft']);
      if (events.includes('bid-mounted')) {
        assert.ok(phase.privateSelectors.includes('.proxy-panel input[inputmode=decimal]'));
      } else {
        assert.deepEqual(phase.privateSelectors,['#declared','#file','#password','#option','#filter','#step','#operation']);
      }
      return !phase.privateSelectors.includes(remaining);
    };
    const page = {
      mark:() => 0, visible:async () => true, metrics:async () => ({language}),
      step:async ({selector,path}) => {
        if (path === '/account') {
          assert.deepEqual(events,['logout','denial']);
          events.push('reauthenticated');
          signedIn = true;
          return;
        }
        if (path === '/bid') {
          assert.equal(events.at(-1),'held');
          events.push('bid-mounted');
          return;
        }
        returned = selector === '#english';
        language = returned ? 'en' : 'ar';
        refreshPending = true;
      },
      localeCommitted:async expected => {
        if (refreshPending) { refreshPending = false; return false; }
        committed = language;
        return committed === expected;
      },
      holdPrivateResponse:async observedPath => {
        assert.equal(observedPath,maximumPath);
        assert.equal(events.at(-1),'reauthenticated');
        events.push('held');
        return {
          pending:async () => events.at(-1) === 'bid-mounted' && {method:'GET',status:200,body:{
            schema_version:2,actor_id:bidActor,auction_id:bidAuction,revision:2,active:true,amount_minor:100,
          }},
          armTransition:async () => assert.equal(signedIn,true),
          deliver:async () => assert.equal(signedIn,false),
          cancelled:async () => true,
          close:async () => events.push('cancelled'),
        };
      },
      snapshot:async () => ({language,covered:true,storageClean:!(storageLeak && committed === 'ar'),storageWrites:0,
        controlIds:Object.fromEntries(Object.keys(retained).map(key => [key,[remount && committed === 'ar' ? 'test-new' : 'test-control']])),
        privateValues:{
        file:(dropFile && committed === 'ar') || (returned && dropOnReturn === 'file') ? [] : ['test-file'],
        password:returned && dropOnReturn === 'password' ? '' : 'test-password',
        options:['test-option'],filters:['test-filter'],step:'test-step',
        operationReference:bidOperation,query:[['draft','test-draft']],
      }}), inspect,
      fact:async (key, phase, before) => {
        if (key === 'private_state_count') return inspect('purged',phase) ? 0 : null;
        assert.equal(committed,'ar');
        return key === 'language_changed' ? language === 'ar' : retainedPrivateState(before,await page.snapshot());
      },
      receipt:async () => ({sequence:1,method:'GET',status:signedIn ? 200 : 401,responseRequestId:'test-request',
        body:signedIn ? {...bidRead,operation_id:binding.operation_id,actor_id:binding.actor_id,subject_id:binding.resource_id,
          revision:2,state:'accepted'} : denialBody(401)}),
    };
    const recipe = {phases,bidPrivacy:{amount:100},
      steps:[{action:'navigate',path:'/account'},{action:'wait-identity'},{action:'navigate',path:'/bid'}],
      proof:{...dtoAdapters.bid,adapter:'bid',path:maximumPath,reconcilePath:path},
      lookup:async ({path:observedPath}) => {
        assert.equal(observedPath,path);
        if (!signedIn) events.push('denial');
      },
      identity:async () => ({signedIn,actorId:binding.actor_id}),control:async () => {
        assert.equal(committed,'en');
        assert.equal(dropFile,false);
        assert.equal(dropOnReturn,undefined);
        events.push('logout');
        signedIn = false;
      }};
    await observePhases(page,{scenario:'private-language-retention',journey:'bid',language:'en'},recipe,
      binding.operation_id,Infinity,async observe => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const result = await observe();
          if (result) return result;
        }
        throw Error('language-observation-missing');
      },binding);
    assert.deepEqual(events,['logout','denial','reauthenticated','held','bid-mounted','logout','cancelled','denial']);
  }
  await check();
  await assert.rejects(check({remaining:'#file'}),/language-observation-missing/);
  await assert.rejects(check({remaining:'#password'}),/language-observation-missing/);
  await assert.rejects(check({dropFile:true}),/language-observation-missing/);
  await assert.rejects(check({remount:true}),/language-observation-missing/);
  await assert.rejects(check({storageLeak:true}),/language-observation-missing/);
  for (const field of ['file','password']) {
    await assert.rejects(check({dropOnReturn:field}),/scenario-observation-missing/);
  }
});

test('payment stale intercepts a revision-bearing method command and preserves checkout',async () => {
  const row = connectedCases.find(row => row.journey === 'pay' && row.scenario === 'stale');
  const attempt = {...paymentTerms,id:'test-attempt',buyer_id:'test-person',state:'confirmed',sequence:1};
  const checkout = '/api/web/v1/orders/v1/orders/test-order/checkout';
  const method = '/api/web/v1/orders/v1/orders/test-order/payment-method';
  const simulate = '/api/web/v1/orders/v1/payment-attempts/test-attempt/simulate';
  const faultPath = '/observations/{{fault_operation_id}}';
  const key = 'test-method-key';
  async function check(body, {commandPath, mutations = 0} = {}) {
    const events = [];
    const reads = [];
    let intercept, dispatched;
    const request = captureRequest({method:'POST',headers:{'Idempotency-Key':key},postData:JSON.stringify(body)},1);
    const base = recipe(row);
    const value = {...base,boundary:'connected',journey:row.journey,scenario:row.scenario,identity,
      proof:{...base.proof,...dtoAdapters.pay,adapter:'pay',path:simulate,reconcilePath:checkout},
      reconcile:[{action:'lookup',path:checkout}],
      phases:[{name:'stale',commandPath,path:faultPath,status:200,assertions:base.assertions,
        steps:[{action:'fault',name:'stale'},{action:'lookup',path:faultPath}],
        fields:Object.fromEntries(Object.keys(scenarioFacts.stale).map(field=>[field,{source:'suite'}]))}],
      lookup:async ({path}) => { reads.push(path); },
      control:async ({step}) => {
        assert.equal(step.path,method);
        await intercept(request);
        events.push('dispatch');
        dispatched = {request,path:method,networkId:'test-method-network'};
      },
      lifecycle:async (phase,operationId) => {
        assert.equal(operationId,key);
        events.push(phase);
      },
      observe:async ({key:field,receipt,operationId,commandResourceId}) => {
        assert.equal(operationId,key);
        assert.equal(commandResourceId,attempt.order_id);
        if (field === 'binding') return {operation_id:key,resource_id:attempt.order_id,
          actor_id:attempt.buyer_id,request_sequence:receipt.sequence};
        return field === 'mutation_count' ? mutations : scenarioFacts.stale[field];
      },
    };
    const page = {...phonePage(),step:async () => {},
      interceptFirst(path,_methods,callback) {
        assert.equal(path,method);
        intercept = callback;
        return {dispatched:() => dispatched,release() {}};
      },
      receipt:async (path,since) => {
        if (path === simulate) return {method:'POST',status:200,requestHeaders:{'idempotency-key':'test-confirm-key'},requestBody:{outcome:'confirmed'},
          body:{status:'succeeded',paid:true,attempt}};
        if (path === method) return {...request,networkId:dispatched.networkId,sequence:since+1,status:200,
          body:{id:'test-method-operation',request_id:'test-request',status:'denied',code:'stale_revision'}};
        if (path === checkout) return {method:'GET',sequence:since+1,status:200,body:checkoutBody(attempt)};
        assert.equal(path,'/observations/'+key);
        return {method:'GET',sequence:since+1,status:200};
      },
    };
    try {
      assert.equal((await executeCase(page,row,value,150)).resource_id,attempt.id);
      assert.deepEqual(reads,[checkout,'/observations/'+key,checkout]);
    } finally {
      assert.deepEqual(events,dispatched ? ['arm','dispatch','restore'] : []);
    }
  }
  await check({expected_revision:1,route:'card'});
  await assert.rejects(check({expected_revision:1,route:'test-unknown-route'}),/mutation-binding-missing/);
  await assert.rejects(check({expected_revision:1,route:'toString'}),/mutation-binding-missing/);
  await assert.rejects(check({route:'card'}),/mutation-binding-missing/);
  await assert.rejects(check({expected_revision:1,route:'card'},{commandPath:simulate}),/scenario-observation-missing/);
  await assert.rejects(check({expected_revision:1,route:'card'},{mutations:1}),/observation-deadline/);
});

test('payment timeout binds the exact retry and checkout to a separate order',async () => {
  const row = connectedCases.find(row => row.journey === 'pay' && row.scenario === 'timeout');
  const checkout = id => '/api/web/v1/orders/v1/orders/'+id+'/checkout';
  const simulate = id => '/api/web/v1/orders/v1/payment-attempts/'+id+'/simulate';
  const guard = {...paymentTerms,id:'test-guard-attempt',order_id:'test-guard-order',buyer_id:'test-person',state:'confirmed',sequence:1};
  const paid = {...guard,id:'test-fault-attempt',order_id:'test-fault-order',sequence:2};
  const guardPath = checkout(guard.order_id);
  const commandPath = simulate(paid.id);
  const pendingPath = '/pending/test-fault-key';
  const request = captureRequest({method:'POST',headers:{'Idempotency-Key':'test-fault-key'},postData:'{"outcome":"confirmed"}'},1);
  const success = attempt => ({status:'succeeded',paid:true,attempt});

  async function check({retry = paid, read = paid, checkoutOrder = paid.order_id,
    recoveryPath = checkout(paid.order_id), changedGuard = false, retained = false, timeoutState,
    orderState = 'paid_held', movementStatus = 'none'} = {}) {
    const reads = [];
    let arm, dispatched, replayed = false;
    const base = recipe(row);
    const phases = scenarioRules.timeout.map(name => {
      const path = name === 'timeout' ? pendingPath : recoveryPath;
      return {name,path,status:200,commandPath,assertions:base.assertions,
        steps:[{action:'fault',name},{action:'lookup',path}],
        fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(key => [key,{source:'suite'}]))};
    });
    const value = {...base,boundary:'connected',journey:row.journey,scenario:row.scenario,identity,phases,
      proof:{...base.proof,adapter:'pay',path:simulate(guard.id),reconcilePath:guardPath,resourceId:guard.id,
        write:{...dtoAdapters.pay.write,expected:{...dtoAdapters.pay.write.expected,'attempt.order_id':guard.order_id}},
        read:{...dtoAdapters.pay.read,expected:{...dtoAdapters.pay.read.expected,order_id:guard.order_id}}},
      reconcile:[{action:'lookup',path:guardPath}],
      lifecycle:async (_phase,key) => assert.equal(key,'test-fault-key'),
      control:async ({step,operationId}) => {
        assert.equal(step.path,commandPath);
        if (step.name === 'timeout') {
          await arm(request);
          dispatched = {request,path:commandPath,networkId:'test-fault-network'};
        } else {
          assert.equal(operationId,'test-fault-key');
          replayed = true;
        }
      },
      lookup:async ({path}) => {reads.push(path);},
      observe:async ({phase,key,receipt,operationId}) => key === 'binding'
        ? {request_sequence:receipt.sequence,operation_id:operationId,resource_id:paid.id,actor_id:guard.buyer_id}
        : phase.name === 'timeout' && key === 'mutation_count' ? Number(retained) : scenarioFacts[phase.name][key],
    };
    const page = {...phonePage(),step:async () => {},
      interceptFirst(_path,_methods,callback) {
        arm = callback;
        return {dispatched:()=>dispatched,release() {}};
      },
      receipt:async (path,since) => {
        if (path === value.proof.path) return {method:'POST',status:200,body:success(guard),
          requestHeaders:{'idempotency-key':'test-guard-key'},requestBody:{outcome:'confirmed'}};
        if (path === commandPath) return {...request,sequence:since+1,networkId:dispatched.networkId,
          status:replayed || timeoutState ? 200 : 503,body:replayed ? success(retry) : timeoutState ? {
            id:'test-retained',request_id:'test-request',status:'pending',paid:false,payment_revision:2,
            code:timeoutState === 'held' ? 'reconciliation_required' : 'pending',
            attempt:{...paid,state:timeoutState},
          } : unavailableTimeline};
        const receipt = {sequence:since+1,method:'GET',status:200};
        if (path === pendingPath) return receipt;
        if (path === guardPath) return {...receipt,body:{...checkoutBody(guard),
          payable:!(replayed && changedGuard),server_time:replayed ? 'later' : 'earlier'}};
        assert.equal(path,recoveryPath);
        const body = checkoutBody({...paid,order_id:checkoutOrder},[read]);
        body.order.state = orderState;
        body.financial_readiness.movement_status = movementStatus;
        return {...receipt,body};
      },
    };
    let result;
    try {
      result = await executeCase(page,row,value,150);
    } finally {
      if (retained || timeoutState) assert.equal(replayed,false);
    }
    assert.deepEqual(reads,[guardPath,pendingPath,recoveryPath,guardPath]);
    assert.equal(result.operation_id,'test-guard-key');
  }

  await check();
  await assert.rejects(check({retained:true}),/observation-deadline/);
  for (const timeoutState of ['pending','held']) {
    await assert.rejects(check({timeoutState}),/scenario-observation-missing/);
  }
  await assert.rejects(check({retry:{...paid,order_id:guard.order_id}}),/observation-deadline/);
  await assert.rejects(check({read:{...paid,order_id:guard.order_id}}),/observation-deadline/);
  for (const drift of [{total_minor:1},{currency:'EUR'},{quote_id:'test-other-quote'},{quote_revision:3}]) {
    await assert.rejects(check({read:{...paid,...drift}}),/observation-deadline/);
  }
  await assert.rejects(check({checkoutOrder:guard.order_id}),/observation-deadline/);
  await assert.rejects(check({orderState:'expired_released'}),/observation-deadline/);
  await assert.rejects(check({movementStatus:'refund_pending'}),/observation-deadline/);
  await assert.rejects(check({recoveryPath:guardPath}),/scenario-observation-missing/);
  await assert.rejects(check({changedGuard:true}),/durable-binding-differs/);
});

test('appointment timeout binds the browser-generated appointment before arming and through recovery', async () => {
  const row = connectedCases.find(row => row.journey === 'service' && row.scenario === 'timeout');
  const base = recipe(row);
  const root = '/api/web/v1/service-operations/v1/appointments';
  const command = root + '/commands';
  const guard = {appointment_id:'test-guard',organization_id:'test-org',operation_id:'test-guard-key',actor_id:'test-person',
    revision:1,state:'requested',...appointmentDetails,...visitSafety,instant:appointmentInstant};
  const visit = {...guard,appointment_id:'test-new-appointment',operation_id:'test-new-key'};
  const detail = root + '/{{resource_id}}?organization_id=test-org';
  const recovery = detail.replace('{{resource_id}}','{{fault_resource_id}}');
  const pending = root + '/operations/{{fault_operation_id}}?organization_id=test-org';
  const resolve = path => path.replace('{{fault_resource_id}}',visit.appointment_id)
    .replace('{{fault_operation_id}}',visit.operation_id).replace('{{resource_id}}',guard.appointment_id);

  async function check({appointmentId = visit.appointment_id, commandResourceId, recovered = visit} = {}) {
    let intercept, sent, retried = false, armed = false;
    const request = captureRequest({method:'POST',postData:JSON.stringify({
      operation_id:visit.operation_id,appointment_id:appointmentId,organization_id:visit.organization_id,...appointmentDetails,
    })},1);
    const value = {...base,boundary:'connected',journey:row.journey,scenario:row.scenario,identity,
      proof:{...base.proof,...dtoAdapters.service,adapter:'service',path:command,reconcilePath:detail},
      reconcile:[{action:'lookup',path:detail}],lookup:async () => {},
      lifecycle:async (phase,key) => {
        assert.equal(key,visit.operation_id);
        if (phase === 'arm') armed = true;
      },
      control:async ({step,operationId}) => {
        if (step.name === 'timeout') {
          await intercept(request);
          sent = {request,path:command,networkId:'test-appointment-network'};
        } else {
          assert.equal(operationId,visit.operation_id);
          retried = true;
        }
      },
      observe:async ({phase,key,receipt,operationId,commandResourceId}) => {
        assert.equal(commandResourceId,visit.appointment_id);
        return key === 'binding' ? {request_sequence:receipt.sequence,operation_id:operationId,
          resource_id:visit.appointment_id,actor_id:visit.actor_id} : scenarioFacts[phase.name][key];
      },
      phases:scenarioRules.timeout.map(name => {
        const path = name === 'timeout' ? pending : recovery;
        return {name,path,status:name === 'timeout' ? 404 : 200,commandResourceId,assertions:base.assertions,
          steps:[{action:'fault',name},{action:'lookup',path}],
          fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(key => [key,{source:'suite'}]))};
      }),
    };
    const page = {...phonePage(),step:async () => {},
      interceptFirst(_path,_methods,callback) {
        intercept = callback;
        return {dispatched:() => sent,release() {}};
      },
      receipt:async (path,since) => {
        if (path === command) {
          if (!sent) return {method:'POST',status:200,body:guard,requestBody:{operation_id:guard.operation_id,
            appointment_id:guard.appointment_id,organization_id:guard.organization_id,...appointmentDetails}};
          return {...request,sequence:since+1,networkId:sent.networkId,status:retried ? 200 : 503,
            body:retried ? visit : {error:{code:'unavailable',details:{candidates:[]}}}};
        }
        const read = {method:'GET',sequence:since+1,status:200};
        if (path === resolve(detail)) return {...read,body:guard};
        if (path === resolve(recovery)) return {...read,body:recovered};
        assert.equal(path,resolve(pending));
        return {...read,status:404};
      },
    };
    try {
      return await executeCase(page,row,value,200);
    } finally {
      if (appointmentId !== visit.appointment_id || (commandResourceId && commandResourceId !== appointmentId)) {
        assert.equal(armed,false);
        assert.equal(retried,false);
      }
    }
  }

  assert.equal((await check()).resource_id,guard.appointment_id);
  await check({commandResourceId:visit.appointment_id});
  await assert.rejects(check({commandResourceId:guard.appointment_id}),/mutation-binding-missing/);
  await assert.rejects(check({appointmentId:null}),/mutation-binding-missing/);
  await assert.rejects(check({recovered:{...visit,appointment_id:guard.appointment_id}}),/observation-deadline/);
  await assert.rejects(check({recovered:{...visit,civil_time:'2027-01-05T17:30',duration_minutes:120}}),
    /observation-deadline/);
});

for (const journey of ['sell','customize']) test(journey + ' restart follows the cursor and correlates the draft before replay', async () => {
  const row = connectedCases.find(row => row.journey === journey && row.scenario === 'restart');
  const seller = journey === 'sell';
  const key = 'test-listing-operation';
  const scope = seller ? '?organization_id=test-org' : '';
  const root = createPaths[journey];
  const collection = root + scope;
  const cursor = '00000000-0000-4000-8000-000000000001';
  const nextPage = collection + (scope ? '&' : '?') + 'before=' + cursor;
  const draft = {id:'test-new-draft',status:'draft',revision:2,...(seller ? {facts:listingFacts} : {...draftInput,...draftAuthority})};
  const detail = root + '/' + draft.id + scope;
  const headers = {'idempotency-key':key,'content-type':'application/json'};
  const body = seller ? '{ "title": "Test watch" }' : JSON.stringify(draftInput);
  const request = captureRequest({method:'POST',headers,postData:body},1);
  const origin = 'http://127.0.0.1:3000';
  for (const correlate of [true,false]) {
    let arm, replayed;
    const lookups = [];
    const base = recipe(row);
    const value = {...base,boundary:'connected',journey:row.journey,scenario:row.scenario,identity,
      proof:{...base.proof,...dtoAdapters[journey],adapter:journey,path:collection,status:seller ? 201 : 200,
        restartCollection:'items',reconcilePath:root+'/{{resource_id}}'+scope},
      reconcile:[{action:'lookup',path:root+'/{{resource_id}}'+scope}],
      lifecycle:async () => {},
      control:async ({page,command}) => {
        assert.deepEqual(lookups,[collection,nextPage]);
        await page.command(command,'Bearer test-current-session');
      },
      lookup:async ({path}) => {lookups.push(path);},
      observe:async ({phase,key:fact,receipt}) => fact === 'binding'
        ? receipt.body?.items?.includes(draft) && {request_sequence:receipt.sequence,operation_id:correlate ? key : 'test-other-key',
          resource_id:draft.id,actor_id:'test-person',revision:draft.revision}
        : scenarioFacts[phase.name][fact],
      phases:scenarioRules.restart.map(name => ({
        name,path:root+'/{{resource_id}}'+scope,status:200,steps:[{action:'reload'}],
        ...(name==='restart' ? {restartPath:collection} : {}),
        assertions:base.assertions,
        fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(fact=>[fact,{source:'suite'}])),
      })),
    };
    const page = {...phonePage(),
      command: (command, authorization) => sendCommand(expression => runInNewContext(expression,{
        fetch: async (url, options) => {
          assert.equal(url,origin+collection);
          assert.equal(options.method,'POST');
          assert.equal(options.body,body);
          assert.equal(options.credentials,'same-origin');
          assert.equal(options.redirect,'error');
          assert.deepEqual({...options.headers},{...headers,Authorization:'Bearer test-current-session'});
          replayed = captureRequest({method:options.method,headers:options.headers,postData:options.body},2);
          return {arrayBuffer:async () => new ArrayBuffer(0)};
        },
      }),origin,command,authorization),
      interceptFirst(_path,_methods,callback) {
        arm = callback;
        return {failed:() => ({path:collection,request}),release() {}};
      },
      step:async step => {if (step.action==='click') await arm(request);},
      receipt:async (path,since,methods) => {
        if (methods.includes('POST')) return replayed && {...replayed,status:value.proof.status,
          body:seller ? draft : {status:'succeeded',draft}};
        const receipt = {method:'GET',status:200,sequence:since+1};
        if (path === collection) return {...receipt,body:{items:[{...draft,id:cursor}],next_cursor:cursor}};
        if (path === nextPage) return {...receipt,body:{items:[draft],next_cursor:cursor}};
        assert.equal(path,detail);
        return {...receipt,body:draft};
      },
    };
    if (correlate) assert.equal((await executeCase(page,row,value)).resource_id,draft.id);
    else await assert.rejects(executeCase(page,row,value),/observation-deadline/);
    assert.equal(!!replayed,correlate);
    assert.deepEqual(lookups,correlate ? [collection,nextPage,detail] : [collection,nextPage]);
  }
});

test('live phone logout opens the navigation drawer before activating sign out', async () => {
  const {liveRecipe} = await import('./journeys.mjs');
  const {observePhases} = await import('./scenarios.mjs');
  const row = connectedCases.find(row => row.id === 'track/en/light/390x844/logout');
  const menu = 'button[aria-haspopup="dialog"]';
  const signOut = '[role=dialog] .bt-shell-profile > button:last-child';
  const assertions = [{selector:'h1',text:'Sign in'}];
  const value = liveRecipe(row,{
    actors:{buyer:{id:'test-person',email:'buyer@example.invalid',password:'test-password'}},
    ui:{en:{positive:{assertions},logout:{assertions,selector:signOut,setup:[{action:'click',selector:menu}]},
      purged:{assertions,privateSelectors:['#private'],storageKeys:['test-private']}}},
  },{actor:'buyer',route:'/orders',orderId:'test-order'});
  const clicks = [];
  const page = {
    mark:() => 0,
    visible:async selector => selector !== signOut || clicks.includes(menu),
    step:async ({selector}) => { clicks.push(selector); },
    receipt:async () => ({sequence:1,method:'GET',status:401,responseRequestId:'test-request',body:denialBody(401)}),
    fact:async () => 0,
    inspect:async () => true,
  };
  const binding = {operation_id:'test-timeline',resource_id:'test-order',actor_id:'test-person',provider_revision:'2'};
  await observePhases(page,row,{
    ...value,proof:{...value.proof,adapter:'track',...dtoAdapters.track},
    identity:async () => ({signedIn:!clicks.includes(signOut)}),
    control:async ({step}) => assert.equal(step.name,'purged'),
    lookup:async () => assert.deepEqual(clicks,[menu,signOut]),
  },binding.operation_id,Infinity,async observe => {
    const result = await observe();
    assert.ok(result);
    return result;
  },binding);
  assert.deepEqual(clicks,[menu,signOut]);
});

test('live tracking schedules its initial lookup after identity and a separate reconciliation', async () => {
  const {liveRecipe} = await import('./journeys.mjs');
  const row = connectedCases.find(row => row.id === 'track/en/light/390x844/positive');
  const context = {
    actors:{buyer:{id:'test-person',email:'buyer@example.invalid',password:'test-password'}},
    ui:{en:{positive:{assertions:[{selector:'h1',text:'Orders'}]}}},
  };
  const value = liveRecipe(row,context,{actor:'buyer',route:'/orders',orderId:'test-order'});
  const lookup = {action:'lookup',path:'/api/web/v1/communications/v1/order-timeline/test-order'};
  assert.deepEqual(value.steps.slice(-3),[
    {action:'wait-identity'},{action:'navigate',path:'/en/orders'},lookup,
  ]);
  assert.deepEqual(value.reconcile,[lookup]);
  let receipt, signedIn = false, requests = 0, destination = false, identityChecks = 0;
  const page = {...phonePage(),
    step:async step => {
      if (step.action === 'click') signedIn = true;
      if (step.path === '/en/orders') destination = true;
    },
    receipt:async (path,since) => path === lookup.path && receipt?.sequence > since ? receipt : null,
  };
  const result = await executeCase(page,row,{
    ...value,boundary:'connected',journey:row.journey,scenario:row.scenario,
    proof:{...value.proof,...dtoAdapters.track,adapter:'track'},
    identity:async () => ({
      actorId:'test-person',signedIn:signedIn && (!destination || ++identityChecks > 1),
    }),
    lookup:async ({path}) => {
      assert.equal(destination,true);
      assert.ok(identityChecks > 1);
      assert.equal(path,lookup.path);
      requests++;
      receipt = {sequence:page.mark(),method:'GET',status:200,body:timelineBody()};
    },
  });
  assert.equal(result.resource_id,'test-order');
  assert.equal(requests,2);
});

test('language checks and purges every populated surface before opening another', async () => {
  const {observePhases} = await import('./scenarios.mjs');
  const binding = trackingBinding();
  const path = '/timeline/test-order';
  const row = connectedCases.find(row => row.id === 'track/en/light/390x844/private-language-retention');
  const retention = [
    {password:['#current','#new']},
    {file:'#file',options:['#option'],filters:['#filter'],step:'#step',operationReference:'#operation',query:['draft']},
  ];
  const assertions = [{selector:'h1',text:'Current record'}];
  const context = {
    actors:{buyer:{id:'test-person',email:'buyer@example.invalid',password:'test-password'}},
    ui:{en:{positive:{assertions},language:{assertions,surfaces:retention.map((fields,index) => ({
      route:index ? '/record?draft=test-draft' : '/account',selector:'#arabic',restoreSelector:'#english',
      retention:fields,file:'/tmp/test-file',
    }))},purged:{assertions,lateResponse,privateSelectors:['#private'],storageKeys:['test-private']}}},
  };
  const {liveRecipe} = await import('./journeys.mjs');
  const value = liveRecipe(row,context,{actor:'buyer',route:'/orders',orderId:'test-order'});
  value.proof = {...value.proof,...dtoAdapters.track,adapter:'track',reconcilePath:path};
  value.boundary = 'connected';
  value.journey = row.journey;
  value.scenario = row.scenario;
  value.identity = identity;
  value.control = async () => {};
  validateRecipe(value,row);
  const [language,purge] = value.phases;
  assert.throws(() => validateRecipe({...value,phases:[{...language,surfaces:language.surfaces.slice(1)},purge]},row),
    /scenario-observation-missing/);
  assert.deepEqual(language.surfaces[1].setup.at(-1),{action:'upload',selector:'#file',files:['/tmp/test-file']});
  const phases = [{...language,steps:[{action:'lookup',path}],path}, {...purge,lateResponse:undefined,steps:[{action:'fault',name:'logout'}],path}];
  async function check(changedField) {
    let locale = 'en', committed = 'en', refreshObserved = false, mounted, signedIn = true;
    const purged = new Set();
    const page = {
      mark:() => 0, visible:async () => true,
      step:async step => {
        if (step.action === 'navigate') {
          assert.equal(committed,'en');
          if (step.path.startsWith('/en/record')) assert.ok(purged.has('/en/account'));
          mounted = step.path;
        }
        if (step.selector === '.account-form button[type=submit]') {
          assert.ok(purged.has('/en/account'));
          signedIn = true;
          return;
        }
        if (step.action === 'click') {
          assert.equal(committed,locale);
          locale = step.selector === '#arabic' ? 'ar' : 'en';
          refreshObserved = false;
        }
      },
      localeCommitted:async expected => {
        if (committed !== locale) {
          if (!refreshObserved) {
            refreshObserved = true;
            return false;
          }
          committed = locale;
        }
        return committed === expected;
      },
      snapshot:async surface => {
        assert.equal(committed,locale);
        assert.equal(mounted,surface.setup[0].path);
        const privateValues = {query:[],...Object.fromEntries(Object.keys(surface.retention).map(key =>
          [key, key === changedField && committed === 'ar' ? 'test-changed' : 'test-retained']))};
        return {language:locale,covered:true,storageClean:changedField !== 'storage-leak' || committed !== 'ar',
          storageWrites:Number(changedField === 'transient-write' && committed === 'ar'),privateValues,
          controlIds:Object.fromEntries(Object.keys(surface.retention).map(key =>
            [key,[changedField === 'remount' && committed === 'ar' ? 'test-new' : key]]))};
      },
      receipt:async () => signedIn ? {sequence:1,status:200,method:'GET',body:timelineBody()}
        : {sequence:1,status:401,method:'GET',body:denialBody(401),responseRequestId:'test-request'},
      fact:async (_key,phase) => {
        const account = mounted === '/en/account';
        assert.deepEqual(phase.privateSelectors,account ? ['#private','#current','#new']
          : ['#private','#file','#option','#filter','#step','#operation']);
        assert.deepEqual(phase.privateQueryKeys,account ? [] : ['draft']);
        assert.equal(signedIn,false);
        if (changedField === 'logout-leak' && account) return null;
        purged.add(mounted);
        return 0;
      },
      inspect:async () => purged.has(mounted),
    };
    await observePhases(page,row,{...value,phases,lookup:async () => {},
      identity:async () => ({signedIn,actorId:binding.actor_id}),
      control:async () => {assert.equal(committed,'en'); signedIn = false;}},
    binding.operation_id,Infinity,async observe => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await observe();
        if (result) return result;
      }
      throw Error('retention-observation-missing');
    },binding);
    assert.deepEqual([...purged],['/en/account','/en/record?draft=test-draft']);
  }
  await check();
  for (const field of ['password','file','query','logout-leak','storage-leak','transient-write','remount']) await assert.rejects(check(field),/retention-observation-missing/);
});

test('keyboard phase rejects a dialog that opens but loses focus on close', async () => {
  const row = connectedCases.find(row => row.id === 'track/en/light/390x844/keyboard-focus');
  const path = '/timeline/test-order';
  const assertions = [{selector:'h1',text:'Order timeline'}];
  const phase = {name:'keyboard',path,status:200,assertions,focusSelector:'#menu',dialogSelector:'#dialog',
    steps:['Tab','Enter','Escape'].map(key => ({action:'key',key})),
    fields:{keyboard_completed:{source:'browser'}}};
  const value = {...recipe(row),boundary:'connected',journey:row.journey,scenario:row.scenario,identity,assertions,
    phases:[phase],proof:{...recipe(row).proof,...dtoAdapters.track,adapter:'track',path,reconcilePath:path}};
  assert.throws(() => validateRecipe({...value,phases:[{...phase,steps:phase.steps.slice(0,1)}]},row),
    /scenario-actions-missing/);
  for (const restores of [true,false]) {
    const keys = [];
    const page = {...phonePage(),step:async step => {if (step.action === 'key') keys.push(step.key);},
      receipt:async () => ({method:'GET',status:200,body:timelineBody()}),
      keyboardFocus:async (_phase,stage) => ({
        trigger:keys.length === 2 && keys.at(-1) === 'Tab',
        dialog:keys.at(-1) === 'Enter',
        restored:keys.at(-1) === 'Escape' && restores,
      })[stage],
      inspect:async () => true,
    };
    if (restores) await executeCase(page,row,value);
    else await assert.rejects(executeCase(page,row,value,100),/observation-deadline/);
    assert.deepEqual(keys,['Tab','Tab','Enter','Escape']);
  }
});

test('privacy transitions settle the held read and still require fresh denial and purge', async () => {
  const assertions = [{selector:'h1',text:'Current session'}];
  for (const journey of ['track','bid']) for (const scenario of ['logout','cross-account']) {
    const row = connectedCases.find(row => row.journey === journey && row.scenario === scenario);
    const bidding = journey === 'bid';
    const commandPath = '/api/web/v1/auction/v2/auctions/'+bidAuction+'/maximum';
    const path = bidding ? commandPath+'/operations/{{operation_id}}' : '/timeline/test-order';
    const lookupPath = path.replace('{{operation_id}}',bidOperation);
    const bidOperationBody = {...bidRead,operation_id:bidOperation,actor_id:bidActor,
      subject_id:bidAuction,revision:2,state:'accepted'};
    const bidWriteBody = {operation_id:bidOperation,auction_id:bidAuction,revision:2,status:'succeeded',code:'accepted'};
    const switching = scenario === 'cross-account';
    const usesDrawer = bidding && !switching;
    const status = switching ? 403 : 401;
    const transition = {name:switching ? 'switch-account' : 'logout',targetActor:'test-new-actor',
      setup:usesDrawer ? [{action:'click',selector:'#navigation-drawer'}] : [],
      path,status,assertions,lateResponse:bidding ? undefined : lateResponse,steps:[{action:'click',selector:'#change-identity'}],
      fields:{[switching ? 'account_changed' : 'signed_in']:{source:'browser'}}};
    const purge = {name:'purged',path,status,assertions,privateSelectors:['#private'],
      storageKeys:['test-private'],steps:[{action:'lookup',path}],fields:{private_state_count:{source:'browser'}}};
    async function check(defect) {
      let changed = false, triggered = false, released = false, closed = false, sequence = 0;
      let drawerOpen = false, holdingRead = false;
      const page = {...phonePage(),mark:() => sequence,
        visible:async selector => selector !== '#change-identity' || !usesDrawer || drawerOpen,
        step:async step => {
          if (bidding ? step.action === 'reload' : step.selector === lateResponse.steps[0].selector) {
            assert.equal(changed,false);
            triggered = true;
            drawerOpen = false;
          }
          if (step.selector === '#navigation-drawer') {
            assert.equal(holdingRead,true);
            drawerOpen = true;
          }
          if (step.selector === '#change-identity') {
            assert.equal(triggered,true);
            changed = true;
          }
        },holdPrivateResponse:async observedPath => {
        assert.equal(observedPath,bidding ? commandPath : lookupPath);
        assert.equal(changed,false);
        return {
          pending:async () => {
            if (!triggered) return null;
            holdingRead = true;
            return {method:'GET',status:200,body:bidding ? {
              schema_version:2,actor_id:bidActor,auction_id:defect === 'wrong-order' ? bidId(9) : bidAuction,
              revision:2,active:true,amount_minor:defect === 'wrong-maximum' ? 101 : 100,
            } : timelineBody({orderId:defect === 'wrong-order' ? 'test-other-order' : 'test-order'})};
          },
          armTransition:async () => assert.equal(changed,false),
          cancelled:async () => changed && ['cancelled','missing-denial'].includes(defect),
          deliver:async () => {
            assert.equal(changed,true);
            released = true;
          },
          delivered:async () => released && !['cancelled','missing-outcome'].includes(defect),
          close:async () => {closed = true;},
        };
      },receipt:async observedPath => {
        if (changed) return defect === 'missing-denial' ? null
          : {method:'GET',sequence,status,responseRequestId:'test-request',body:denialBody(status)};
        if (!bidding) return {method:'GET',status:200,body:timelineBody()};
        if (observedPath === commandPath) return {
          ...captureRequest({method:'POST',headers:{'Idempotency-Key':bidOperation},postData:JSON.stringify(bidInput)},1),
          status:200,body:bidWriteBody,
        };
        assert.equal(observedPath,lookupPath);
        return {method:'GET',status:200,body:bidOperationBody};
      },
      inspect:async (name,phase) => {
        assert.equal(name,'purged');
        assert.equal(changed,true);
        assert.deepEqual(phase.privateSelectors,['#private']);
        assert.equal(phase.activeSession,switching);
        return !released || defect !== 'repopulated';
      },
      fact:async () => 0};
      const value = {...recipe(row),boundary:'connected',journey:row.journey,scenario,assertions,
        proof:{...recipe(row).proof,...dtoAdapters[journey],adapter:journey,path:bidding ? commandPath : path,reconcilePath:path,
          actorId:bidding ? bidActor : 'test-person'},
        phases:[transition,purge],identity:async () => changed
          ? {signedIn:switching,actorId:switching ? transition.targetActor : undefined} : (bidding ? bidIdentity() : identity()),
        lookup:async ({path}) => {
          assert.equal(path,lookupPath);
          if (changed) assert.ok(released && closed);
          sequence++;
        }};
      if (!bidding) assert.throws(() => validateRecipe({...value,phases:[{...transition,lateResponse:undefined},purge]},row),
        /scenario-actions-missing/);
      const result = executeCase(page,row,value,100);
      if (defect && defect !== 'cancelled') await assert.rejects(result,defect === 'repopulated' ? /private-state-repopulated/ : /observation-deadline/);
      else assert.equal((await result).resource_id,bidding ? bidAuction : 'test-order');
      assert.equal(released,!['wrong-order','wrong-maximum'].includes(defect));
      if (!['wrong-order','wrong-maximum','missing-outcome'].includes(defect)) assert.equal(closed,true);
    }
    for (const defect of [undefined,'repopulated','wrong-order','cancelled','missing-outcome','missing-denial',...(bidding ? ['wrong-maximum'] : [])]) await check(defect);
  }
});
