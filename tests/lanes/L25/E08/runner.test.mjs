import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {connectedCases, validateRecipe, executeCase, run} from './runner.mjs';
import {open, readMessages} from './page.mjs';
const row = connectedCases[0];
const recipe = {
  boundary:'connected',journey:row.journey,scenario:'positive',steps:[{action:'navigate',path:'/account'},
    {action:'fill',selector:'input',value:'{{operation_id}}'},{action:'click',selector:'button'}],
  assertions:[{selector:'h1',text:'Confirmed'}],reconcile:[{action:'reload'}],
  proof:{path:'/api/action',reconcilePath:'/api/receipt',operation:'operation_id',actor:'actor_id',
    revision:'revision',signedIn:'signed_in',journey:'journey',state:'state',requestOperation:'operation_id',status:200,reconcileStatus:200,expected:{state:'confirmed'}},
};
function page(change = {}) {
  let cursor = 0, operationId, reconciled = false;
  return {geometry:async()=>({overflow:false,safe_areas:true,safe_area_insets:[24,0,24,0],targets_checked:1,targets_44:true,coarse_pointer:true,inputs_checked:1,inputs_16:true}),
    screenshot:async()=>Buffer.from([137,80,78,71,13,10,26,10]),reset:async()=>{reconciled=false;operationId=undefined;},mark:()=>cursor++,step:async step=>{if(step.action==='fill') operationId=step.value; if(step.action==='reload') reconciled=true;},visible:async()=>true,close:async()=>{},
    metrics:async()=>({innerWidth:390,innerHeight:844,touch:true,language:'en',direction:'ltr',theme:'light'}),
    receipt:async()=>({status:200,method:reconciled?'GET':'POST',cached:false,requestBody:{operation_id:operationId},
      body:{operation_id:operationId,actor_id:'test-person',revision:1,signed_in:true,state:'confirmed',journey:row.journey}}),...change};
}
test('phone matrix includes every language, theme, journey and scenario',()=>{
  assert.equal(connectedCases.length,640);
  assert.equal(new Set(connectedCases.map(row=>row.id)).size,640);
});

test('a reset on either browser pipe preserves the matrix and lets the next cell run', {timeout:5000}, async () => {
  const directory = await mkdtemp(join(tmpdir(),'bt-e08-test-'));
  const rows = connectedCases.filter(row => row.language === 'en' && row.theme === 'light' && row.scenario === 'positive').slice(0,3);
  const cases = Object.fromEntries(rows.map(row => [row.id,{...recipe,journey:row.journey}]));
  try {
    for (const resetPipe of [0,1]) {
      let opened = 0;
      let closed = 0;
      const result = await run({runDir:directory,sourceRevision:'b'.repeat(40),bindings:{cases}},{
        open: options => {
          opened++;
          if (opened === 3) {
            const stub = page();
            const receipt = stub.receipt;
            return {...stub,receipt:async () => {
              const value = await receipt();
              return {...value,body:{...value.body,journey:rows[2].journey}};
            }};
          }
          const resetMethod = opened === 1 ? 'Target.createTarget' : 'Emulation.resetPageScaleFactor';
          return open(options, () => {
            const command = new PassThrough(), response = new PassThrough();
            const child = Object.assign(new EventEmitter(),{
              stdio:[null,null,null,command,response],pid:1,exitCode:null,signalCode:null,
              kill() {
                closed++;
                command.destroy();
                response.destroy();
                setImmediate(() => child.emit('exit'));
              },
            });
            readMessages(command, ({id,method}) => {
              if (method === resetMethod) {
                [command,response][resetPipe].destroy(Object.assign(Error('test pipe reset'),{code:'ECONNRESET'}));
              } else {
                response.write(JSON.stringify({id,result:{targetId:'test-target',sessionId:'test-session'}})+'\0');
              }
            });
            return child;
          });
        },
      });
      assert.equal(opened,3);
      assert.equal(closed,2);
      assert.equal(result.scenarios.length,640);
      assert.deepEqual(rows.map(row => {
        const {state,reason} = result.scenarios.find(entry => entry.id === row.id);
        return [state,reason];
      }),[['failed','installed-browser-unavailable'],['failed','browser-closed'],['passed',undefined]]);
    }
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
});
test('positive case correlates a new mutation and uncached durable read',async()=>{
  const result = await executeCase(page(),row,recipe);
  assert.match(result.operation_id,/^e08-/);
  const second = await executeCase(page(),row,recipe);
  assert.notEqual(result.operation_id,second.operation_id);
  await assert.rejects(executeCase(page({metrics:async()=>({innerWidth:389})}),row,recipe),/measured-cell/);
});
test('scenario bindings require actions and fresh observations',async()=>{
  await assert.rejects(executeCase(page(),{...row,scenario:'offline'},{...recipe,scenario:'offline'}),/scenario-actions-missing/);
  await assert.rejects(executeCase(page(),row,{...recipe,journey:'pay'}),/scenario-binding-differs/);
  await assert.rejects(executeCase(page(),row,{...recipe,steps:[{action:'navigate',path:'/account'}]}),/mutation-binding-missing/);
});
test('old receipts, read-only responses, cache and mismatched outcomes cannot pass',async()=>{
  for (const change of [
    {method:'GET'}, {cached:true}, {requestBody:{operation_id:'test-old-operation'}},
    {body:{operation_id:'test-old-operation',actor_id:'test-person',revision:1,signed_in:true,state:'confirmed',journey:row.journey}},
  ]) {
    const original = page();
    const receipt = original.receipt;
    original.receipt = async()=>({...await receipt(),...change});
    await assert.rejects(executeCase(original,row,recipe,10),/deadline/);
  }
  for (const change of [{signed_in:false},{state:'pending'},{journey:'pay'},{actor_id:'synthetic-person'}]) {
    const original = page(), receipt = original.receipt;
    original.receipt=async()=>{const value=await receipt();return {...value,body:{...value.body,...change}};};
    await assert.rejects(executeCase(original,row,recipe,10),/deadline/);
  }
  const original = page(), receipt = original.receipt;
  original.receipt=async()=>{const value=await receipt();return value.method==='GET'
    ? {...value,body:{...value.body,actor_id:'test-other-person'}}:value;};
  await assert.rejects(executeCase(original,row,recipe),/durable-binding/);
  assert.throws(()=>validateRecipe({...recipe,boundary:'fixture'}));
  assert.throws(()=>validateRecipe({...recipe,assertions:[]}));
  assert.throws(()=>validateRecipe({...recipe,steps:[{action:'navigate',path:'//outside.example'}]}));
});
test('missing capabilities produce all failed rows, saved summary, no browser startup',async()=>{
  const directory = await mkdtemp(join(tmpdir(),'bt-e08-test-'));
  try {
    const result = await run({runDir:directory,sourceRevision:'a'.repeat(40)},
      {open:async()=>{throw Error('must not start');}});
    assert.equal(result.complete,false);
    assert.equal(result.scenarios.length,640);
    assert.equal(result.summary.passed,0);
    assert.equal(result.missing_capabilities.length,640);
    assert.ok(result.scenarios.every(row=>row.state==='failed' && row.seconds>=0 && row.operation_ids.length===0));
    const saved = JSON.parse(await readFile(join(directory,'scenarios/e08/summary.json'),'utf8'));
    assert.equal(saved.source_revision,'a'.repeat(40));
    assert.ok(saved.summary.remaining.some(id=>id.includes('physical-phone')));
  } finally { await rm(directory,{recursive:true,force:true}); }
});
test('runner uses four isolated cells and rejects absent scenario actions',async()=>{
  const directory = await mkdtemp(join(tmpdir(),'bt-e08-test-'));
  const opened = [], closed = [];
  try {
    const bindings = {cases:Object.fromEntries(connectedCases.map(row=>[row.id,{...recipe,journey:row.journey,scenario:row.scenario,steps:recipe.steps.map(step=>step.action==='navigate'?{...step,path:`/${row.journey}`}:step)}]))};
    const result = await run({runDir:directory,sourceRevision:'b'.repeat(40),bindings,browserPath:'/tmp/test-browser'},
      {open:async config=>{
        opened.push(config);
        const stub = page({metrics:async()=>({innerWidth:390,innerHeight:844,touch:true,
          language:config.cell.language,theme:config.cell.theme,direction:config.cell.language==='ar'?'rtl':'ltr'}),
        close:async()=>closed.push(config.cell)});
        const receipt = stub.receipt;
        stub.receipt=async()=>{const value=await receipt();return {...value,body:{...value.body,journey:stub.journey}};};
        const step=stub.step;
        stub.step=async value=>{if(value.action==='navigate') stub.journey=value.path.slice(1); await step(value);};
        return stub;
      }});
    assert.equal(result.complete,false);
    assert.equal(result.summary.passed,32);
    assert.equal(result.summary.failed,608);
    assert.equal(result.summary.complete,false);
    assert.deepEqual(result.separate_required,['desktop','physical-phone']);
    assert.equal(opened.length,4);
    assert.equal(closed.length,4);
    assert.ok(opened.every(config=>config.sandbox===true && config.download===false && config.cell.touch));
    assert.ok(result.scenarios.filter(row=>row.state==='passed').every(row=>row.id.endsWith('/positive') && row.operation_ids[0].startsWith('e08-')));
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('legacy phases reject missing producer observations and require typed binding for keyboard and privacy',async()=>{
  const {scenarioRules} = await import('./scenarios.mjs');
  const observations = {
    denied:{allowed:false,state:'denied',mutation_count:0}, stale:{stale:true,state:'denied',mutation_count:0},
    'switch-account':{account_changed:true},purged:{private_state_count:0},
    timeout:{timed_out:true,state:'unavailable'},'lost-response':{response_lost:true,state:'pending'},
    recover:{state:'confirmed',mutation_count:1},repeat:{duplicate:true},reconciled:{mutation_count:1},
    restart:{restarted:true},offline:{offline:true,queued_mutations:0},reconnect:{state:'confirmed',mutation_count:1},
    logout:{signed_in:false},isolate:{upstream_unavailable:true,unrelated_available:true},
    before:{deadline_relation:'before',allowed:true},equal:{deadline_relation:'equal',allowed:false},after:{deadline_relation:'after',allowed:false},
    keyboard:{keyboard_completed:true},motion:{reduced_motion:true},zoom:{zoom:2},
    language:{language_changed:true,retained_private_values:true},
    numbers:{currency:'USD',integer_cents:true,zero_checked:true,one_checked:true,large_checked:true},
    paginate:{total:1000,duplicate_count:0,missing_count:0},mixed:{arabic:true,latin:true,emoji:true,missing_value:true},
    speed:{ready_before_press:true,intent_warmed:true,answers_retained:true,refresh_content_retained:true,placeholders:true,arrivals:1},
  };
  for (const [scenario,names] of Object.entries(scenarioRules)) {
    if (!names.length) continue;
    const phases = names.map(name=>({name,targetActor:'test-other-person',focusSelector:'button',privateSelectors:['.private'],storageKeys:['test-private'],maxFirstFrameMs:1000,maxBytes:100000,path:`/api/${name}`,status:200,
      steps:[{action:'click',selector:'button'},{action:'reload'},{action:'key',key:'Tab'},
        {action:'offline',enabled:name==='offline'},{action:'media',reducedMotion:true},{action:'zoom',value:2}],
      assertions:[{selector:'p',text:name}],fields:Object.fromEntries(Object.keys(observations[name]).map(key=>[key,`facts.${key}`]))}));
    const binding = {...recipe,scenario,phases};
    const stub = page(), receipt = stub.receipt;
    const seen = [];
    let currentActor = 'test-person', signedIn = true;
    stub.inspect=async name=>{seen.push(name);return true;};
    stub.receipt=async path=> {
      const value = await receipt();
      const phase=phases.find(p=>p.path===path);
      if (phase?.name === 'switch-account') currentActor = phase.targetActor;
      if (phase?.name === 'logout') signedIn = false;
      return phase ? {...value,body:{...value.body,actor_id:currentActor,signed_in:signedIn,facts:observations[phase.name]}}:value;
    };
    if (['private-language-retention','keyboard-focus','logout','cross-account'].includes(scenario)) {
      await assert.rejects(executeCase(stub,{...row,scenario},binding),/scenario-actions-missing/);
      continue;
    }
    const result=await executeCase(stub,{...row,scenario},binding);
    assert.match(result.operation_id,/^e08-/);
    if (names.includes('purged')) assert.ok(seen.includes('purged'));
    const missing=page({inspect:async()=>true,receipt:async()=>null});
    await assert.rejects(executeCase(missing,{...row,scenario},binding,5),/deadline/);
    if (names.includes('purged')) {
      stub.inspect=async()=>false;
      await assert.rejects(executeCase(stub,{...row,scenario},binding,10),/deadline/);
    }
  }
});

test('required browser observations fail closed',async()=>{
  for (const change of [
    {geometry:undefined}, {screenshot:undefined}, {screenshot:async()=>Buffer.alloc(0)},
    ...['overflow','safe_areas','targets_44','inputs_16','coarse_pointer'].map(key=>({geometry:async()=>({...await page().geometry(),[key]:key==='overflow'})})),
  ]) await assert.rejects(executeCase(page(change),row,recipe),/browser-|screenshot/);
});

test('offline UI is checked before reconnecting and fresh receipts remain required',async()=>{
  const {observePhases,validatePhases} = await import('./scenarios.mjs');
  const phases = [
    {name:'offline',steps:[{action:'offline',enabled:true}],assertions:[{selector:'p',text:'Offline'}],
      path:'/api/offline',status:200,fields:{offline:'offline',queued_mutations:'queued_mutations'}},
    {name:'reconnect',steps:[{action:'offline',enabled:false},{action:'reload'}],assertions:[{selector:'p',text:'Recovered'}],
      path:'/api/reconnect',status:200,fields:{state:'state',mutation_count:'mutation_count'}},
  ];
  const binding = {...recipe,scenario:'offline',phases};
  validatePhases(binding,{...row,scenario:'offline'});
  async function check(change={}) {
    let offline=false, reconnected=false, cursor=0;
    const events=[];
    const stub = {
      mark:()=>++cursor,
      step:async step=>{
        if(step.action==='offline') {
          offline=step.enabled;
          if(!offline) reconnected=true;
          events.push(offline?'disconnect':'reconnect');
        }
      },
      visible:async(selector,text)=>{events.push(text);return text==='Offline'?offline:reconnected;},
      receipt:async(path,since)=>{
        assert.equal(offline,false,'no receipt read while disconnected');
        assert.equal(reconnected,true);
        assert.equal(since,2,'both reads must begin after reconnect starts');
        events.push(path);
        return {method:'GET',status:200,cached:false,body:{operation_id:'test-operation',journey:row.journey,
          offline:true,queued_mutations:0,state:'confirmed',mutation_count:1,actor_id:'test-person',revision:1,signed_in:true},...change};
      },
    };
    const once=async fn=>{const value=await fn();if(!value) throw Error('observation-deadline');return value;};
    await observePhases(stub,{...row,scenario:'offline'},binding,'test-operation',Infinity,once,{actor_id:'test-person',provider_revision:'1'});
    return events;
  }
  assert.deepEqual(await check(),['disconnect','Offline','reconnect','Recovered','/api/offline','/api/reconnect']);
  for(const change of [{cached:true},{body:null},{body:{operation_id:'test-other-operation'}},
    {body:{operation_id:'test-operation',journey:row.journey,offline:true,queued_mutations:1}}]) {
    await assert.rejects(check(change),/observation-deadline/);
  }
});

test('phase receipts preserve the established account and revision across recovery and transitions',async()=>{
  const {observePhases} = await import('./scenarios.mjs');
  const binding = {actor_id:'test-person',provider_revision:'7'};
  const once = async check=>{if (!await check()) throw Error('observation-deadline');};
  const phase = (name,fields,extra={})=>({name,steps:[],assertions:[],path:`/${name}`,status:200,fields,...extra});
  async function check(phases,bodies) {
    const stub = {mark:()=>0,step:async()=>{},visible:async()=>true,inspect:async()=>true,
      receipt:async path=>({method:'GET',status:200,cached:false,body:{
        operation_id:'test-operation',journey:row.journey,actor_id:'test-person',revision:7,signed_in:true,...bodies[path],
      }})};
    await observePhases(stub,row,{...recipe,phases},'test-operation',Infinity,once,binding);
  }
  const recover = [phase('recover',{state:'state',mutation_count:'mutation_count'})];
  const confirmed = {state:'confirmed',mutation_count:1};
  await check(recover,{'/recover':confirmed});
  for (const change of [{actor_id:'test-unrelated'},{revision:0},{revision:undefined},{actor_id:undefined},{signed_in:false}]) {
    await assert.rejects(check(recover,{'/recover':{...confirmed,...change}}),/deadline/);
  }
  const transitions = [phase('switch-account',{account_changed:'account_changed'},{targetActor:'test-other-person'}),
    phase('purged',{private_state_count:'private_state_count'})];
  const switched = {'/switch-account':{account_changed:true,actor_id:'test-other-person'},
    '/purged':{private_state_count:0,actor_id:'test-other-person'}};
  await check(transitions,switched);
  for (const actor_id of ['test-person','test-unrelated']) {
    await assert.rejects(check(transitions,{...switched,'/switch-account':{account_changed:true,actor_id}}),/deadline/);
    await assert.rejects(check(transitions,{...switched,'/purged':{private_state_count:0,actor_id}}),/deadline/);
  }
  await assert.rejects(check([{...transitions[0],targetActor:'test-person'}],switched),/scenario-observation-missing/);
  const logout = [phase('logout',{signed_in:'signed_in'}),phase('purged',{private_state_count:'private_state_count'})];
  await check(logout,{'/logout':{signed_in:false},'/purged':{signed_in:false,private_state_count:0}});
  await assert.rejects(check(logout,{'/logout':{signed_in:false},'/purged':{private_state_count:0}}),/deadline/);
});

test('a timed-out cell closes its page before the next cell starts in the same group', async () => {
  const directory = await mkdtemp(join(tmpdir(),'bt-e08-test-'));
  const [first,second] = connectedCases.filter(row => row.language === 'en' && row.theme === 'light' && row.scenario === 'positive');
  const events = [];
  try {
    const result = await run({runDir:directory,sourceRevision:'b'.repeat(40),timeoutMs:100,
      bindings:{cases:{[first.id]:recipe,[second.id]:{...recipe,journey:second.journey}}}}, {
      open:async () => {
        const current = events.length ? second : first;
        events.push('open ' + current.id);
        const stub = page({close:async () => {events.push('close ' + current.id);}});
        const receipt = stub.receipt;
        stub.receipt = current === first ? async () => null : async () => {
          const value = await receipt();
          return {...value,body:{...value.body,journey:current.journey}};
        };
        return stub;
      },
    });
    assert.equal(result.scenarios.length,640);
    assert.equal(result.scenarios.find(row => row.id === first.id).reason,'observation-deadline');
    assert.equal(result.scenarios.find(row => row.id === second.id).state,'passed');
    assert.deepEqual(events,[`open ${first.id}`,`close ${first.id}`,`open ${second.id}`,`close ${second.id}`]);
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
});
