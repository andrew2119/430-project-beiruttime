import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require=createRequire(new URL('../../../../web/package.json',import.meta.url));
const ts=require('typescript');
const source=readFileSync(new URL('../../../../web/features/maintenance/submission.ts',import.meta.url),'utf8');
const output=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const module={exports:{}};
new Function('exports','module',output)(module.exports,module);
const {Submission,ContextReviewRequired}=module.exports;
const body={schema_version:'service.maintenance.v1',operation_id:'operation-1',actor_id:'customer-1',subject_id:'customer-1',organization_id:'business-1',watch_id:'watch-1',expected_revision:0,watch_revision:2,capability_revision:3,policy_revision:1,photo_refs:[],reported_symptoms:'توقف ABC ⌚'};
const reply={...body,state:'submitted',revision:1};

test('lost submission response retains operation and acknowledged photo references',async()=>{
  let uploads=0,submits=0;
  const sent=[];
  const transport={upload:async()=>{uploads++;return 'private-ref';},submit:async data=>{sent.push(data);if(++submits===1)throw new Error('lost_response');return reply;}};
  const submission=new Submission(body,[{operation_id:'photo-1',media_type:'image/png',content_base64:'AAAA'}]);
  const signal=new AbortController().signal;
  await assert.rejects(submission.run(transport,signal));
  assert.equal((await submission.run(transport,signal)).state,'submitted');
  assert.equal(uploads,1);
  assert.equal(submits,2);
  assert.deepEqual(sent[0],sent[1]);
  assert.deepEqual(sent[0].photo_refs,['private-ref']);
});

test('lost upload response retries the original upload reference',async()=>{
  const operations=[];let first=true;
  const transport={upload:async photo=>{operations.push(photo.operation_id);if(first){first=false;throw new Error('lost_response');}return 'private-ref';},submit:async()=>reply};
  const submission=new Submission(body,[{operation_id:'photo-1'}]);
  await assert.rejects(submission.run(transport,new AbortController().signal));
  await submission.run(transport,new AbortController().signal);
  assert.deepEqual(operations,['photo-1','photo-1']);
});

test('access change prevents upload, submission and late acknowledgement',async()=>{
  const controller=new AbortController();controller.abort();
  let called=false;
  const transport={upload:async()=>{called=true;},submit:async()=>{called=true;}};
  await assert.rejects(new Submission(body,[]).run(transport,controller.signal));
  assert.equal(called,false);
  const active=new AbortController();
  await assert.rejects(new Submission(body,[]).run({...transport,submit:async()=>{active.abort();return reply;}},active.signal));
});

test('cross-account or cross-watch responses cannot become submitted',async()=>{
  for(const change of [{actor_id:'other'},{watch_id:'other'},{organization_id:'other'},{operation_id:'other'}]) {
    await assert.rejects(new Submission(body,[]).run({submit:async()=>({...reply,...change})},new AbortController().signal),/response_scope/);
  }
});

const compile=(file,dependency)=>{
  const code=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
  const unit={exports:{}};
  new Function('exports','module','require',code)(unit.exports,unit,dependency);
  return unit.exports;
};
const shared=compile(new URL('../../../../packages/i18n/src/index.ts',import.meta.url),()=>({}));
const {dollars}=compile(new URL('../../../../web/features/maintenance/dollars.ts',import.meta.url),name=>{assert.equal(name,'@beirut-time/i18n');return shared;});
test('dollar input preserves exact English and Arabic cents and rejects ambiguous or nonfinite amounts',()=>{
  for(const [input,cents] of [['0',0],['0.01',1],['5000.00',500000],['٥٠٠٠٫٠١',500001],['۵۰۰۰.۰۱',500001],['9999999999.99',999999999999]])assert.equal(dollars(input),cents);
  for(const input of ['1,000','١٬٠٠٠','1.001','-1','Infinity','NaN','1e3','10000000000',''])assert.equal(dollars(input),null);
});

test('pending result can retry the same request without repeating acknowledged uploads',async()=>{
  let uploads=0,submits=0;
  const transport={upload:async()=>{uploads++;return 'private-ref';},submit:async()=>({...reply,state:++submits===1?'pending':'submitted'})};
  const submission=new Submission(body,[{operation_id:'photo-1'}]);
  const signal=new AbortController().signal;
  assert.equal((await submission.run(transport,signal)).state,'pending');
  assert.equal((await submission.run(transport,signal)).state,'submitted');
  assert.equal(uploads,1);
  assert.equal(submits,2);
});

test('private reads use the shared mounted read and withhold denied answers',()=>{
  let answer={data:{revision:1},error:undefined,isPending:false};
  const read={key:['private','account-1']};
  const {usePrivateRead}=compile(new URL('../../../../web/features/maintenance/private-read.ts',import.meta.url),name=>{assert.equal(name,'@/lib/page-speed/read');return {usePageRead:value=>{assert.equal(value,read);return answer;}};});
  assert.equal(usePrivateRead(read).data,answer.data);
  answer={...answer,error:{status:403}};
  assert.equal(usePrivateRead(read).data,undefined);
});

function viewHarness(file, name, overrides={}) {
  let slots=[],cursor=0,answer,uploads=0;
  const hooks={useState(initial){const at=cursor++;if(!(at in slots))slots[at]=typeof initial==='function'?initial():initial;return [slots[at],next=>{slots[at]=typeof next==='function'?next(slots[at]):next;}];},useRef(initial){const at=cursor++;return slots[at]??=( {current:initial});},useEffect(effect){effect();},useId(){return 'file';}};
  const jsx=(type,props)=>({type,props});
  const dependencies=specifier=>{
    if(specifier in overrides)return overrides[specifier];
    if(specifier==='react')return hooks;
    if(specifier==='react/jsx-runtime')return {jsx,jsxs:jsx,Fragment:'Fragment'};
    if(specifier==='./submission')return module.exports;
    if(specifier==='./reads')return {intakeRead:()=>({}),detailRead:()=>({})};
    if(specifier.endsWith('private-read'))return {usePrivateRead:()=>answer};
    if(specifier==='@/lib/page-speed/read')return {usePageRead:()=>answer};
    if(specifier.endsWith('common'))return {useCopy:()=>({t:key=>key,locale:'en'}),useWrite:()=>({}),call:()=>{uploads++;throw new Error('unexpected_upload');},Recovery:'Recovery'};
    if(specifier.endsWith('/definition'))return {definePageRead:()=>()=>({})};
    if(specifier.endsWith('/client'))return {ApiError:class extends Error{}};
    return new Proxy({formatNumber:value=>String(value)},{get:(target,key)=>target[key]??String(key)});
  };
  const source=readFileSync(new URL(file,import.meta.url),'utf8').replace(`function ${name}(`,`export function ${name}(`);
  const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
  const unit={exports:{}};
  new Function('exports','module','require',code)(unit.exports,unit,dependencies);
  return {render(props,read){cursor=0;answer=read;return unit.exports[name](props);},uploads:()=>uploads};
}
function nodes(tree,predicate) {
  if(Array.isArray(tree))return tree.flatMap(item=>nodes(item,predicate));
  if(!tree||typeof tree!=='object')return [];
  return [...(predicate(tree)?[tree]:[]),...nodes(tree.props?.children,predicate)];
}

test('the displayed invalid photo selection replaces prior photos and blocks submission',async()=>{
  const view=viewHarness('../../../../web/features/maintenance/request.tsx','RequestForm');
  const props={scope:'account',context:{actor_id:'customer',subject_id:'customer',watch_id:'watch',watch_revision:1,destinations:[{organization_id:'business',interventions:['limited_maintenance']}]}};
  let tree=view.render(props);
  nodes(tree,n=>n.type==='Select')[0].props.onValueChange('business');
  nodes(tree,n=>n.type==='Textarea')[0].props.onValueChange('symptom');
  for(const check of nodes(tree,n=>n.type==='Checkbox'))check.props.onCheckedChange(true);
  const input=()=>nodes(tree,n=>n.type==='input')[0];
  input().props.onChange({target:{files:[{size:10,type:'image/png'}]}});
  tree=view.render(props);
  assert.equal(nodes(tree,n=>n.type==='Button'&&n.props.type==='submit')[0].props.disabled,false);
  input().props.onChange({target:{files:[{size:262145,type:'image/png'},{size:10,type:'text/plain'}]}});
  tree=view.render(props);
  assert.equal(nodes(tree,n=>n.type==='Button'&&n.props.type==='submit')[0].props.disabled,true);
  assert.equal(nodes(tree,n=>n.type==='p'&&Array.isArray(n.props.children)&&n.props.children[0]==='selectedFiles')[0].props.children.at(-1),'2');
  nodes(tree,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});
  await Promise.resolve();assert.equal(view.uploads(),0);
  input().props.onChange({target:{files:[]}});tree=view.render(props);
  assert.equal(nodes(tree,n=>n.type==='Button'&&n.props.type==='submit')[0].props.disabled,false);
  nodes(tree,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});
  await Promise.resolve();await Promise.resolve();
  assert.equal(view.uploads(),1);
});

for(const [file,name,data] of [
  ['../../../../web/features/maintenance/intake/index.tsx','Records',{total:1,next_offset:null,items:[{id:'record',order_id:'order',state:'received'}]}],
  ['../../../../web/features/maintenance/intake/evidence.tsx','default',{items:[{id:'evidence',kind:'condition_photo',size:10}]}],
])test(`${name} preserves rows during refresh and transient failure and clears on denial`,()=>{
  const view=viewHarness(file,name);const props={scope:'account',organization:'business',id:'record',revision:1,changed(){}};
  for(const state of [{data,isPending:false},{data,isPending:true},{data,isPending:false,error:{status:503}}]) {
    const tree=view.render(props,state);
    assert.equal(nodes(tree,n=>n.type==='li').length,1);
    assert.equal(nodes(tree,n=>n.type==='PageLoading').length,0);
    assert.equal(nodes(tree,n=>n.type==='Recovery').length,state.error?1:0);
  }
  const denied=view.render(props,{data:undefined,isPending:false,error:{status:403}});
  assert.equal(nodes(denied,n=>n.type==='li').length,0);
  assert.equal(nodes(denied,n=>n.type==='Recovery').length,1);
});


test('denied intake commands remove the private record subtree before recovery',()=>{
  const view=viewHarness('../../../../web/features/maintenance/intake/index.tsx','Intake');
  const props={scope:'account',organizations:['business']};
  let tree=view.render(props);
  nodes(tree,n=>n.type==='Select')[0].props.onValueChange('business');
  tree=view.render(props);
  const records=nodes(tree,n=>typeof n.type==='function'&&n.type.name==='Records')[0];
  assert.ok(records);
  records.props.onDenied({status:403});
  tree=view.render(props);
  assert.equal(nodes(tree,n=>typeof n.type==='function'&&n.type.name==='Records').length,0);
  nodes(tree,n=>n.type==='Recovery')[0].props.retry();
  tree=view.render(props);
  assert.equal(nodes(tree,n=>typeof n.type==='function'&&n.type.name==='Records').length,0);
  assert.equal(nodes(tree,n=>n.type==='Select')[0].props.value,'');
});

test('failed private download recovery repeats the authenticated request',async()=>{
  let calls=0;
  const view=viewHarness('../../../../web/features/maintenance/intake/evidence.tsx','default',{
    '../common':{useCopy:()=>({t:key=>key,locale:'en'}),useWrite:()=>({}),Recovery:'Recovery',call:async()=>{calls++;throw new Error('unavailable');}},
  });
  const props={scope:'account',organization:'business',id:'record',revision:1,changed(){},onDenied(){}};
  const read={data:{items:[{id:'evidence',kind:'condition_photo',size:10}]},isPending:false};
  let tree=view.render(props,read);
  await nodes(tree,n=>n.type==='Button'&&n.props.children==='downloadPrivate')[0].props.onClick();
  await Promise.resolve();
  tree=view.render(props,read);
  assert.equal(calls,1);
  nodes(tree,n=>n.type==='Recovery')[0].props.retry();
  await Promise.resolve();await Promise.resolve();
  assert.equal(calls,2);
});

test('write denial notifies the private view owner and clears the uncertain reference',async()=>{
  let slots=[],cursor=0;
  const hooks={useState(initial){const at=cursor++;if(!(at in slots))slots[at]=initial;return [slots[at],next=>{slots[at]=next;}];},useRef(initial){const at=cursor++;return slots[at]??={current:initial};},useEffect(fn){fn();}};
  class ApiError extends Error {constructor(status){super('denied');this.status=status;}}
  let status=403,denied;
  const {useWrite}=compile(new URL('../../../../web/features/maintenance/common.tsx',import.meta.url),specifier=>{
    if(specifier==='react')return hooks;
    if(specifier==='@/lib/api/client')return {ApiError};
    if(specifier==='@/features/identity/session')return {authenticatedRequest:async()=>{throw new ApiError(status);}};
    return {};
  });
  const render=()=>{cursor=0;return useWrite('account',error=>{denied=error;});};
  await render().save('intake/records',{serial:'private'});
  assert.equal(denied.status,403);
  assert.equal(render().reference,undefined);
  assert.equal(render().locked,false);
  status=503;denied=undefined;
  await render().save('intake/records',{serial:'private'});
  const reference=render().reference;
  assert.ok(reference);
  assert.equal(denied,undefined);
  await render().save('intake/records',{serial:'private'});
  assert.equal(render().reference,reference);
});


for(const [file,name] of [
  ['../../../../web/features/maintenance/intake/index.tsx','Records'],
  ['../../../../web/features/maintenance/intake/index.tsx','Editor'],
  ['../../../../web/features/maintenance/intake/evidence.tsx','default'],
])test(`${name} forwards revoked private reads to the clearing boundary`,()=>{
  class ApiError extends Error {constructor(status){super('denied');this.status=status;}}
  const view=viewHarness(file,name,{'@/lib/api/client':{ApiError}});
  for(const status of [401,403,503]) {
    let denied;
    const error=new ApiError(status);
    view.render({scope:'account',organization:'business',id:'record',revision:1,changed(){},onDenied:value=>{denied=value;}},{data:undefined,error,isPending:false});
    assert.equal(denied,status===503?undefined:error);
  }
});


test('request denial removes private context and requires a new authorized read',()=>{
  const view=viewHarness('../../../../web/features/maintenance/request.tsx','WatchRequest');
  const props={scope:'account'};
  const data={actor_id:'customer',watch_id:'watch',destinations:[]};
  let tree=view.render(props,{data,isPending:false});
  nodes(tree,n=>n.type==='Input')[0].props.onValueChange('watch');
  tree=view.render(props,{data,isPending:false});
  nodes(tree,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});
  tree=view.render(props,{data,isPending:false});
  const form=nodes(tree,n=>typeof n.type==='function'&&n.type.name==='RequestForm')[0];
  assert.ok(form);
  form.props.onDenied({status:403});
  tree=view.render(props,{data,isPending:false});
  assert.equal(nodes(tree,n=>typeof n.type==='function'&&n.type.name==='RequestForm').length,0);
  assert.equal(nodes(tree,n=>n.type==='Input')[0].props.value,'');
  nodes(tree,n=>n.type==='Recovery')[0].props.retry();
  tree=view.render(props,{data,isPending:false});
  assert.equal(nodes(tree,n=>typeof n.type==='function'&&n.type.name==='RequestForm').length,0);
});

for(const outcome of ['denied',401,403])test(`request submission clears private ownership on ${outcome}`,async()=>{
  class ApiError extends Error {constructor(status){super('denied');this.status=status;}}
  let denied;
  const view=viewHarness('../../../../web/features/maintenance/request.tsx','RequestForm',{
    '@/lib/api/client':{ApiError},
    './submission':{validPhotos:()=>true,ContextReviewRequired,Submission:class {constructor(body){this.body=body;}async run(){if(typeof outcome==='number')throw new ApiError(outcome);return {state:outcome};}}},
  });
  const props={scope:'account',context:{actor_id:'customer',subject_id:'customer',watch_id:'watch',destinations:[{organization_id:'business',interventions:['limited_maintenance']}]},onDenied:error=>{denied=error;}};
  let tree=view.render(props);
  nodes(tree,n=>n.type==='Select')[0].props.onValueChange('business');
  nodes(tree,n=>n.type==='Textarea')[0].props.onValueChange('private symptom');
  for(const check of nodes(tree,n=>n.type==='Checkbox'))check.props.onCheckedChange(true);
  tree=view.render(props);
  nodes(tree,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});
  for(let count=0;count<6;count++)await Promise.resolve();
  assert.equal(denied?.status,typeof outcome==='number'?outcome:403);
});

test('conflict resolves the original operation through authenticated lookup',async()=>{
  const submission=new Submission(body,[]);
  let lookedUp;
  const result=await submission.run({
    submit:async()=>{throw {status:409};},
    lookup:async original=>{lookedUp=original;return reply;},
  },new AbortController().signal);
  assert.equal(result.state,'submitted');
  assert.equal(lookedUp.operation_id,body.operation_id);
});

test('unresolved conflict keeps the same operation for another retry',async()=>{
  const submission=new Submission(body,[]);
  const operations=[];
  const transport={
    submit:async original=>{operations.push(original.operation_id);throw {status:409};},
    lookup:async()=>{throw {status:503};},
  };
  for(let index=0;index<2;index++)await assert.rejects(submission.run(transport,new AbortController().signal));
  assert.deepEqual(operations,[body.operation_id,body.operation_id]);
});


test('absent operation after conflict requires review; unavailable lookup preserves uncertainty',async()=>{
  for(const status of [404,503]) {
    const submission=new Submission(body,[]);
    for(let attempt=0;attempt<2;attempt++) {
      await assert.rejects(submission.run({submit:async()=>{throw {status:409};},lookup:async()=>{throw {status};}},new AbortController().signal),error=>status===404?error instanceof ContextReviewRequired:error.status===503);
      assert.equal(submission.body.operation_id,body.operation_id);
    }
  }
});

test('stale recovery requires current scope review and explicit adoption while keeping the draft',async()=>{
  const submitted=[];let reviews=0;
  const initial={actor_id:'customer',subject_id:'customer',watch_id:'watch',watch_revision:1,destinations:[{organization_id:'business',display_name:'Synthetic business',brand_id:'brand',capability_revision:1,policy_revision:1,interventions:['limited_maintenance']}]};
  const current={...initial,watch_revision:2,destinations:[{...initial.destinations[0],capability_revision:2}]};
  const view=viewHarness('../../../../web/features/maintenance/request.tsx','RequestForm',{
    './submission':{validPhotos:()=>true,ContextReviewRequired,Submission:class {constructor(body){this.body=body;submitted.push(body);}revise(body){return new this.constructor(body);}async run(){if(submitted.length===1)throw new ContextReviewRequired();return {state:'submitted'};}}},
  });
  const props={scope:'account',context:initial,onDenied(){},reviewContext:async()=>{reviews++;return reviews===1?{...current,destinations:[]}:current;}};
  let tree=view.render(props);
  nodes(tree,n=>n.type==='Select')[0].props.onValueChange('business');
  const text=nodes(tree,n=>n.type==='Textarea');text[0].props.onValueChange('توقف ABC ⌚');text[1].props.onValueChange('Private draft');
  for(const check of nodes(tree,n=>n.type==='Checkbox'))check.props.onCheckedChange(true);
  const settle=async()=>{for(let count=0;count<8;count++)await Promise.resolve();};
  tree=view.render(props);nodes(tree,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});await settle();
  tree=view.render(props);
  const original=submitted[0].operation_id;
  assert.equal(nodes(tree,n=>n.type==='fieldset')[0].props.disabled,true);
  assert.equal(nodes(tree,n=>n.type==='bdi')[0].props.children,original);
  assert.equal(reviews,0);
  nodes(tree,n=>n.type==='Button'&&n.props.children==='reviewContext')[0].props.onClick();await settle();
  tree=view.render(props);
  assert.equal(reviews,1);assert.equal(submitted.length,1);
  assert.equal(nodes(tree,n=>n.type==='fieldset')[0].props.disabled,true);
  assert.equal(nodes(tree,n=>n.type==='Button'&&n.props.children==='adoptContext')[0].props.disabled,true);
  nodes(tree,n=>n.type==='Button'&&n.props.children==='adoptContext')[0].props.onClick();
  tree=view.render(props);assert.equal(nodes(tree,n=>n.type==='fieldset')[0].props.disabled,true);
  nodes(tree,n=>n.type==='Button'&&n.props.children==='reviewContext')[0].props.onClick();await settle();
  tree=view.render(props);assert.equal(reviews,2);
  assert.equal(nodes(tree,n=>n.type==='Button'&&n.props.children==='adoptContext')[0].props.disabled,false);
  nodes(tree,n=>n.type==='Button'&&n.props.children==='adoptContext')[0].props.onClick();
  tree=view.render(props);
  assert.equal(nodes(tree,n=>n.type==='Textarea')[0].props.value,'توقف ABC ⌚');
  assert.equal(nodes(tree,n=>n.type==='Textarea')[1].props.value,'Private draft');
  assert.equal(nodes(tree,n=>n.type==='Select')[0].props.value,'business');
  assert.equal(nodes(tree,n=>n.type==='fieldset')[0].props.disabled,false);
  nodes(tree,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});await settle();
  assert.equal(submitted.length,2);assert.equal(submitted[1].operation_id,original);
  assert.equal(submitted[1].watch_revision,2);assert.equal(submitted[1].capability_revision,2);
});


for(const changedBusiness of [false,true])test(`delayed original receipt survives reviewed revisions and business change ${changedBusiness}`,async()=>{
  const reviewed={...body,watch_revision:3,capability_revision:4,policy_revision:2,...(changedBusiness?{organization_id:'business-2'}:{})};
  const submission=new Submission(reviewed,[],[body]);
  const lookups=[];
  const transport={submit:async()=>{throw {status:409};},lookup:async binding=>{lookups.push(binding.organization_id);if(binding.organization_id!==body.organization_id)throw {status:404};return reply;}};
  assert.equal(await submission.run(transport,new AbortController().signal),reply);
  assert.deepEqual(lookups,changedBusiness?['business-2',body.organization_id]:[body.organization_id]);
  for(const change of [{actor_id:'other'},{watch_id:'other'},{subject_id:'other'},{operation_id:'other'},{policy_revision:999}]) {
    await assert.rejects(submission.run({...transport,lookup:async()=>({...reply,...change})},new AbortController().signal),/response_scope/);
  }
});


test('reviewed scope reuses ten acknowledged photos and their stable operations',async()=>{
  let uploads=0;const sent=[];
  const transport={upload:async photo=>{uploads++;return 'private-'+photo.operation_id;},submit:async value=>{sent.push(value);if(sent.length===1)throw {status:409};return {...reply,watch_revision:3};},lookup:async()=>{throw {status:404};}};
  const photos=Array.from({length:10},(_,i)=>({operation_id:'photo-'+i,media_type:'image/png',content_base64:'AAAA'}));
  const original=new Submission(body,photos);
  await assert.rejects(original.run(transport,new AbortController().signal),ContextReviewRequired);
  const revised=original.revise({...body,watch_revision:3});
  assert.equal((await revised.run(transport,new AbortController().signal)).state,'submitted');
  assert.equal(uploads,10);assert.deepEqual(sent[1].photo_refs,sent[0].photo_refs);
  assert.equal(revised.photos,photos);
  assert.throws(()=>original.revise({...body,organization_id:'other'}),/response_scope/);
});

test('rebuilt intake route declares its owned view and mounted read contract',()=>{
  const declarations=JSON.parse(readFileSync(new URL('../../../../web/features/maintenance/delivery-contract.json',import.meta.url),'utf8'));
  const intake=declarations.find(page=>page.route==='/business-intake');
  assert.deepEqual(Object.keys(intake).sort(),['route','file','view','kind','reason','content','read','proof'].sort());
  assert.equal(intake.file,'web/app/(intake)/business-intake/page.tsx');
  assert.equal(intake.view,'web/features/maintenance/intake/index.tsx');
  assert.equal(intake.kind,'reads');
  assert.equal(intake.read,'maintenance-intake');
  assert.equal(intake.proof,'owed');
  const route=readFileSync(new URL('../../../../'+intake.file,import.meta.url),'utf8');
  assert.match(route,/import IntakeBoundary from '@\/features\/maintenance\/intake'/);
  assert.match(route,/generateMetadata/);
  assert.match(route,/الاستقبال الفني · بيروت تايم/);
  assert.match(route,/Technical intake · Beirut Time/);
  assert.match(route,/robots:\{index:false,follow:false\}/);
  const view=readFileSync(new URL('../../../../'+intake.view,import.meta.url),'utf8');
  assert.match(view,/<PageFrame>/);
  assert.match(view,/<PageHeader /);
  assert.match(view,/usePageRead\(intakeRead\(/);
});
