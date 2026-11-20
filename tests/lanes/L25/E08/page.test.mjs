import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createContext,runInContext,runInNewContext} from 'node:vm';
import {captureRequest, committedLocale, holdRequest, inspectPrivateState, inspectVisible, loadDocument, matchesReceipt, matchesPath, readMessages, restartInterruption, sendCommand} from './page.mjs';
import {open,resetViewport} from './page.mjs';

test('a new cell resets reduced motion and page scale while keeping its theme', async () => {
  for (const theme of ['light','dark']) {
    const calls = [];
    await resetViewport(async (...args) => { calls.push(args); }, theme);
    assert.deepEqual(calls, [
      ['Emulation.setEmulatedMedia', {features:[
        {name:'prefers-color-scheme',value:theme},
        {name:'prefers-reduced-motion',value:'no-preference'},
      ]}],
      ['Emulation.resetPageScaleFactor'],
    ]);
  }
});

test('split browser messages preserve the original Arabic request body', async () => {
  const stream = new PassThrough();
  const messages = [];
  readMessages(stream, message => messages.push(message));
  const request = {method:'PATCH', postData:'{ "notes": "ملاحظات خاصة" }'};
  const frame = Buffer.from(JSON.stringify(request) + '\0');
  const split = frame.indexOf(Buffer.from('م')) + 1;
  stream.write(frame.subarray(0, split));
  assert.equal(messages.length, 0);
  stream.end(Buffer.concat([frame.subarray(split), frame]));
  assert.equal(messages.length, 2);

  const original = captureRequest(request, 1);
  for (const [index, message] of messages.entries()) {
    const captured = captureRequest(message, index + 1);
    assert.equal(captured.bodyDigest, original.bodyDigest);
    await sendCommand(expression => runInNewContext(expression,{
      fetch:async (_url, {body}) => {
        assert.equal(body, request.postData);
        return {arrayBuffer:async () => new ArrayBuffer(0)};
      },
    }), 'http://127.0.0.1:3000', {path:'/api/web/v1/catalog/v1/request-drafts/test-draft',
      method:captured.method,body:captured.postData});
  }
});

test('browser commands stay on the local API and use only current authorization', async () => {
  const origin = 'http://127.0.0.1:3000';
  const path = '/api/web/v1/orders/test-order';
  const blocked = () => assert.fail('Invalid command reached the browser');
  for (const invalid of ['//example.invalid'+path, '/account', path+'#fragment', '/api/web/../'+path]) {
    await assert.rejects(sendCommand(blocked,origin,{method:'GET',path:invalid}),/local-route-required/);
  }
  await assert.rejects(sendCommand(blocked,origin,{method:'GET',path,body:'{}'}),/step-capability-missing/);

  let calls = 0;
  await sendCommand(expression => runInNewContext(expression,{
    fetch:async (url,options) => {
      calls++;
      assert.equal(url,origin+path);
      assert.equal(options.method,'GET');
      assert.equal(Object.hasOwn(options,'body'),false);
      assert.deepEqual({...options.headers},{Authorization:'Bearer test-current-session'});
      return {arrayBuffer:async () => new ArrayBuffer(0)};
    },
  }),origin,{path,method:'GET',headers:{authorization:'Bearer test-old-session',cookie:'test-old-cookie'}},
  'Bearer test-current-session');
  assert.equal(calls,1);
});

test('fault interception matches the prepared query scope exactly', () => {
  const path = '/api/web/v1/catalog/v1/seller/listings';
  const scope = '?organization_id=test-org';
  assert.equal(matchesPath(path,'',path,true),true);
  assert.equal(matchesPath(path,scope,path,true),false);
  assert.equal(matchesPath(path,'',path+scope,true),false);
  assert.equal(matchesPath(path,scope,path+scope,true),true);
  assert.equal(matchesPath(path,'?organization_id=test-other',path+scope,true),false);
  const simulate = '/api/web/v1/orders/v1/payment-attempts/';
  const template = simulate + '{{attempt_id}}/simulate';
  assert.equal(matchesPath(simulate+'test%3Aattempt/simulate','',template,true),true);
  assert.equal(matchesPath(simulate+'test-attempt/simulate',scope,template,true),false);
});

test('restart requires a dispatched request with a transport failure',()=>{
  const request = {method:'POST'};
  const path = '/command';
  assert.equal(restartInterruption({request,path,dispatched:true}),null);
  assert.equal(restartInterruption({request,path,failed:true}),null);
  assert.deepEqual(restartInterruption({request,path,dispatched:true,failed:true}),{request,path});
  assert.throws(()=>restartInterruption({request,path,completed:true}),/restart-response-delivered/);
});

test('restart accepts a browser transport failure and rejects an indistinguishable HTTP 503',async () => {
  const origin = 'http://127.0.0.1:3000';
  const path = '/api/web/v1/orders/v1/payment-attempts/test-attempt/simulate';
  const commands = new PassThrough(), replies = new PassThrough();
  const send = message => replies.write(JSON.stringify(message)+'\0');
  const event = (method,params) => send({method,params});
  const calls = [];
  const body = {error:{code:'unavailable',message:'Service is temporarily unavailable.',
    request_id:'test-request',details:{}}};
  readMessages(commands, ({id,method,params}) => {
    calls.push({method,params});
    send({id,result:{targetId:'test-target',sessionId:'test-session',body:JSON.stringify(body)}});
  });
  const child = Object.assign(new EventEmitter(),{
    stdio:[null,null,null,commands,replies],
    kill() { commands.destroy(); replies.destroy(); },
  });
  const page = await open({origin,cell:{language:'en',theme:'light'}},() => child);
  try {
    for (const delivery of ['transport','http','partial','cancelled']) {
      const requestId = 'test-'+delivery;
      const request = {url:origin+path,method:'POST',headers:{'Idempotency-Key':'test-restart-key'},
        postData:'{"outcome":"confirmed"}'};
      const gate = page.interceptFirst(path,['POST'],async captured => {
        assert.equal(captured.requestHeaders['idempotency-key'],'test-restart-key');
      });
      event('Network.requestWillBeSent',{requestId,request});
      event('Fetch.requestPaused',{requestId,networkId:requestId,request});
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(gate.dispatched()?.networkId,requestId);
      assert.deepEqual(calls.at(-1),{method:'Fetch.continueRequest',params:{requestId,interceptResponse:false}});
      if (['http','partial'].includes(delivery)) {
        event('Network.responseReceived',{requestId,response:{status:503,url:request.url,
          mimeType:'application/json',headers:{'x-request-id':'test-request'}}});
      }
      if (delivery === 'http') {
        event('Network.loadingFinished',{requestId});
        assert.deepEqual((await page.receipt(path,0,['POST'],true)).body,body);
      } else {
        event('Network.loadingFailed',{requestId,errorText:'net::ERR_CONNECTION_RESET',canceled:delivery==='cancelled'});
      }
      if (['http','partial'].includes(delivery)) await assert.rejects(gate.failed(),/restart-response-delivered/);
      else if (delivery === 'cancelled') assert.equal(await gate.failed(),null);
      else assert.equal((await gate.failed()).path,path);
      await gate.release();
    }
    assert.equal(calls.some(({method}) => method === 'Fetch.failRequest'),false);
  } finally {
    await page.close();
  }
});

test('outcome assertions require rendered visibility through every ancestor',async()=>{
  const inspect = (styles={}, ancestorStyles={}, options={}) => {
    const ancestor={style:ancestorStyles};
    const element={textContent:'Confirmed',parentElement:ancestor,style:styles,
      getBoundingClientRect:()=>({width:100,height:30}),...options};
    return inspectVisible(expression=>runInNewContext(expression,{
      document:{querySelector:()=>element},
      getComputedStyle:node=>({display:'block',visibility:'visible',opacity:'1',contentVisibility:'visible',...node.style}),
    }),'h1','Confirmed');
  };
  assert.equal(await inspect(),true);
  for (const style of [{visibility:'hidden'},{visibility:'collapse'},{opacity:'0'},
    {display:'none'},{contentVisibility:'hidden'}]) {
    assert.equal(await inspect(style),false);
    assert.equal(await inspect({},style),false);
  }
  assert.equal(await inspect({},{},{getBoundingClientRect:()=>({width:0,height:30})}),false);
  assert.equal(await inspect({},{},{textContent:'Pending'}),false);
  assert.equal(await inspect({},{},{checkVisibility:()=>false}),false);
});

const phase = {privateSelectors:['.private'],storageKeys:['test-private'],privateQueryKeys:['draft','operation']};
function inspect({cookies=[], caches=[], databases=[], local={}, session={}, element=false,
  cacheAvailable=true,search='',activePhase={},fingerprint}={}) {
  const storage = entries => ({length:Object.keys(entries).length,getItem:key=>entries[key] ?? null});
  return inspectPrivateState(async(method,params)=>{
    assert.equal(method,'Storage.getCookies');
    assert.equal(params,undefined);
    return {cookies};
  },expression=>runInNewContext(expression, {
    location:{search},URLSearchParams,
    caches:cacheAvailable ? {keys:async()=>caches} : undefined,
    indexedDB:{databases:async()=>databases},
    document:{querySelector:()=>element},
    localStorage:storage(local),
    sessionStorage:storage(session),
  }), 'http://127.0.0.1:3000',{...phase,...activePhase},fingerprint);
}
test('private-state inspection includes HttpOnly cookies and offline stores',async()=>{
  assert.equal(await inspect(),true);
  for (const state of [
    {cookies:[{name:'test-session',domain:'127.0.0.1',path:'/',httpOnly:true}]},
    {caches:['test-private-cache']}, {databases:[{name:'test-private-database'}]},
    {local:{'test-private':'test-private-value'}}, {element:true}, {cacheAvailable:false},
  ]) assert.equal(await inspect(state),false);
});

test('purge rejects private data restored under an undeclared storage key',async()=>{
  for (const store of ['local','session']) {
    const entries = {};
    assert.equal(await inspect({[store]:entries}),true);
    entries['test-late-file'] = 'test-private-file-contents';
    assert.equal(await inspect({[store]:entries}),false);
  }
});

test('account switch permits only the fingerprint issued to the replacement session',async()=>{
  const outgoing = {name:'bt_refresh',domain:'127.0.0.1',path:'/',httpOnly:true,value:'test-outgoing'};
  const fingerprint = 'a'.repeat(64);
  const current = {'bt-access-context':fingerprint};
  const setup = {cookies:[{...outgoing,value:'test-current'}],
    activePhase:{activeSession:true,outgoingCookies:[outgoing]},fingerprint};
  assert.equal(await inspect({...setup,session:current}),true);
  assert.equal(await inspect({session:current,fingerprint}),false);
  assert.equal(await inspect({...setup,local:current}),false);
  assert.equal(await inspect({...setup,session:current,fingerprint:undefined}),false);
  assert.equal(await inspect({...setup,session:{'bt-access-context':'b'.repeat(64)}}),false);
  assert.equal(await inspect({...setup,session:{...current,'test-late-file':'test-private-file-contents'}}),false);
});

test('private-state inspection requires declared private query keys to disappear',async()=>{
  assert.equal(await inspect({search:'?lang=en'}),true);
  for (const search of ['?draft=test-draft','?operation=','?%64raft=test-draft&draft=test-other']) {
    assert.equal(await inspect({search}),false);
  }
});

test('private-state inspection rejects host cookies across every path',async()=>{
  for (const domain of ['127.0.0.1','.127.0.0.1']) {
    for (const path of ['/account','/account/private','/unvisited']) {
      assert.equal(await inspect({cookies:[{name:'test-session',domain,path,httpOnly:true,secure:true}]}),false);
    }
  }
  assert.equal(await inspect({cookies:[{name:'test-unrelated',domain:'127.0.0.2',path:'/account',httpOnly:true}]}),true);
});

function retentionSnapshot(scope, privateSnapshot, isAccessFingerprint) {
  const session = () => scope.sessionEntries ?? (scope.sessionValue === undefined
    ? {} : {'bt-access-context':scope.sessionValue});
  const evaluate = createContext({
    ...scope,
    MutationObserver:class {
      observe() {}
      takeRecords() { return scope.removals?.splice(0) ?? []; }
    },
    caches:{keys:async () => scope.cacheKeys ?? []},
    indexedDB:{databases:async () => scope.databases ?? []},
    localStorage:{get length() { return scope.localCount ?? 0; }},
    sessionStorage:{get length() { return Object.keys(session()).length; },
      key:index => Object.keys(session())[index],getItem:key => session()[key] ?? null},
  });
  return async (retention,checkoutOrderId = null) => ({
    ...await runInContext(
      `(${privateSnapshot.toString()})(${JSON.stringify(retention)},${isAccessFingerprint.toString()},${JSON.stringify(checkoutOrderId)})`,evaluate),
    storageWrites:scope.storageWrites ?? 0,
  });
}

test('payment retention allows only the cleared checkout marker for the active session and order', async () => {
  const {isAccessFingerprint,privateSnapshot} = await import('./page.mjs');
  const fingerprint = 'a'.repeat(64);
  const orderId = 'test-order';
  const key = `bt-draft:${fingerprint}:payment:${orderId}`;
  const sessionEntries = {'bt-access-context':fingerprint,[key]:'null'};
  const read = retentionSnapshot({
    sessionEntries,location:{search:''},URLSearchParams,
    document:{documentElement:{lang:'en'},querySelectorAll:() => []},
  },privateSnapshot,isAccessFingerprint);
  assert.equal((await read({},orderId)).storageClean,true);
  assert.equal((await read({},'test-other-order')).storageClean,false);
  assert.equal((await read({})).storageClean,false);

  sessionEntries[key] = '{"key":"test-operation","body":"test-payment-intent"}';
  assert.equal((await read({},orderId)).storageClean,false);
  sessionEntries[key] = 'null';
  sessionEntries['bt-access-context'] = 'b'.repeat(64);
  assert.equal((await read({},orderId)).storageClean,false);

  assert.equal(await inspect({session:{[key]:'null'}}),false);
  assert.equal(await inspect(),true);
});

test('retention snapshots record Web Storage writes even after the value is removed', async () => {
  const origin = 'http://127.0.0.1:3000';
  const commands = new PassThrough(), replies = new PassThrough();
  const send = message => replies.write(JSON.stringify(message)+'\0');
  const methods = [];
  readMessages(commands, ({id,method}) => {
    methods.push(method);
    send({id,result:{
      targetId:'test-target',sessionId:'test-session',cookies:[],result:{value:{storageClean:true}},
    }});
  });
  const child = Object.assign(new EventEmitter(),{
    stdio:[null,null,null,commands,replies],
    kill() { commands.destroy(); replies.destroy(); },
  });
  const page = await open({origin,cell:{language:'en',theme:'light'}},() => child);
  try {
    assert.ok(methods.includes('DOMStorage.enable'));
    const snapshot = () => page.snapshot({retention:{password:'#password'}});
    const change = (event,storageId,key,newValue) => send({
      method:'DOMStorage.'+event,params:{storageId,key,newValue},
    });
    const session = {storageKey:origin+'/',isLocalStorage:false};
    assert.equal((await snapshot()).storageWrites,0);
    change('domStorageItemAdded',session,'bt-access-context','a'.repeat(64));
    change('domStorageItemAdded',{securityOrigin:'http://127.0.0.2:3000',isLocalStorage:true},'draft','test-draft');
    assert.equal((await snapshot()).storageWrites,0);
    change('domStorageItemAdded',{securityOrigin:origin,isLocalStorage:true},'draft','test-password');
    change('domStorageItemRemoved',{securityOrigin:origin,isLocalStorage:true},'draft');
    change('domStorageItemUpdated',session,'bt-access-context','test-password');
    change('domStorageItemRemoved',session,'bt-access-context');
    const after = await snapshot();
    assert.equal(after.storageClean,true);
    assert.equal(after.storageWrites,2);
  } finally {
    await page.close();
  }
});

test('language retention compares every populated field, query, and file contents', async () => {
  const {isAccessFingerprint,privateSnapshot,retainedPrivateState} = await import('./page.mjs');
  const {webcrypto} = await import('node:crypto');
  class Element { matches() { return false; } closest() { return null; } }
  class Input extends Element {}
  class Select extends Element {}
  const input = (type,value) => Object.assign(new Input(),{type,value});
  const bytes = new Uint8Array([1]);
  const file = {name:'test-file',type:'text/plain',size:1,lastModified:1,arrayBuffer:async () => bytes.buffer};
  const fields = {
    file:Object.assign(input('file','test-file'),{files:[file]}),
    password:input('password','test-password'),
    options:Object.assign(new Select(),{selectedOptions:[{value:'test-option'}]}),
    filters:input('text','test-filter'),
    step:{getAttribute:name => name === 'data-step' && 'test-step'},
    operationReference:{localName:'bdi',textContent:' test-operation ',getAttribute:() => null},
  };
  const scope = {HTMLInputElement:Input,HTMLSelectElement:Select,HTMLTextAreaElement:class {},crypto:webcrypto,
    location:{search:'?draft=test-draft&filter=test-filter'},URLSearchParams,
    document:{documentElement:{lang:'en'},querySelector:selector => fields[selector],
      querySelectorAll:selector => selector === 'input[type=password]' ? [fields.password].filter(Boolean) : []}};
  const retention = {file:'file',password:'password',options:['options'],filters:['filters'],
    step:'step',operationReference:'operationReference',query:['draft','filter']};
  const read = retentionSnapshot(scope,privateSnapshot,isAccessFingerprint);
  const snapshot = (config = retention) => read(config);
  const first = await snapshot();
  assert.equal(first.privateValues.operationReference,'test-operation');
  fields.operationReference.textContent = 'test-other-operation';
  assert.equal(retainedPrivateState(first,await snapshot()),false);
  fields.operationReference.textContent = 'test-operation';
  scope.location.search = '';
  const omitted = await snapshot({file:'file',password:null,options:null,filters:null,
    step:'step',operationReference:null,query:null});
  assert.equal(retainedPrivateState(omitted,omitted),false);
  scope.location.search = '';
  const fileAndEmptyQuery = await snapshot({file:'file',password:null,options:null,filters:null,
    step:null,operationReference:null,query:null});
  assert.equal(retainedPrivateState(fileAndEmptyQuery,fileAndEmptyQuery),false);
  scope.location.search = '?draft=test-draft&filter=test-filter';
  scope.document.documentElement.lang = 'ar';
  assert.equal(retainedPrivateState(first,await snapshot()),true);
  for (const [name,value] of Object.entries({
    localCount:1,sessionValue:'test-password',cacheKeys:['test-cache'],databases:[{name:'test-database'}],storageWrites:1,
  })) {
    scope[name] = value;
    assert.equal(retainedPrivateState(first,await snapshot()),false,name);
    delete scope[name];
  }
  scope.sessionValue = 'a'.repeat(64);
  assert.equal(retainedPrivateState(first,await snapshot()),true);
  delete scope.sessionValue;
  const original = fields.password;
  fields.password = input('password',original.value);
  assert.equal(retainedPrivateState(first,await snapshot()),false);
  fields.password = original;
  scope.removals = [{removedNodes:[{querySelectorAll:() => [original]}]}];
  assert.equal(retainedPrivateState(first,await snapshot()),false);
  const afterReattach = await snapshot();
  for (const key of Object.keys(first.privateValues)) {
    const privateValues = {...first.privateValues,[key]:null};
    const incomplete = {...first,privateValues};
    assert.equal(retainedPrivateState(incomplete,incomplete),false,key);
  }
  for (const key of Object.keys(fields)) {
    const value = fields[key];
    delete fields[key];
    assert.equal(retainedPrivateState(afterReattach,await snapshot()),false,key);
    fields[key] = value;
  }
  fields.options.selectedOptions = [{value:'test-second-option'}];
  assert.equal(retainedPrivateState(afterReattach,await snapshot()),false);
  fields.options.selectedOptions = [{value:'test-option'}];
  scope.location.search = '?draft=test-draft';
  assert.equal(retainedPrivateState(afterReattach,await snapshot()),false);
  scope.location.search = '?filter=test-filter&draft=test-draft';
  assert.equal(retainedPrivateState(afterReattach,await snapshot()),true);
  bytes[0] = 2;
  assert.equal(retainedPrivateState(afterReattach,await snapshot()),false);

  const choices = {options:['agree','decline','remember']};
  delete fields.password;
  fields.agree = Object.assign(input('radio','agree'),{checked:false});
  fields.decline = Object.assign(input('radio','decline'),{checked:false});
  fields.remember = Object.assign(input('checkbox','remember'),{checked:false});
  scope.location.search = '';
  scope.document.documentElement.lang = 'en';
  const unchecked = await snapshot(choices);
  scope.document.documentElement.lang = 'ar';
  assert.equal(retainedPrivateState(unchecked,await snapshot(choices),['options']),false);

  for (const choice of ['agree','remember']) {
    scope.document.documentElement.lang = 'en';
    fields[choice].checked = true;
    const selected = await snapshot(choices);
    scope.document.documentElement.lang = 'ar';
    assert.equal(retainedPrivateState(selected,await snapshot(choices),['options']),true);
    fields[choice].checked = false;
    assert.equal(retainedPrivateState(selected,await snapshot(choices),['options']),false);
  }

  const customChoices = {options:['customAgree','customDecline']};
  let checked = 'false';
  fields.customAgree = {getAttribute:name => ({role:'radio','aria-checked':checked,'data-value':'agree'})[name] ?? null};
  fields.customDecline = {getAttribute:name => ({role:'radio','aria-checked':'false','data-value':'decline'})[name] ?? null};
  scope.document.documentElement.lang = 'en';
  const uncheckedCustom = await snapshot(customChoices);
  scope.document.documentElement.lang = 'ar';
  assert.equal(retainedPrivateState(uncheckedCustom,await snapshot(customChoices),['options']),false);
  checked = 'true';
  scope.document.documentElement.lang = 'en';
  const selectedCustom = await snapshot(customChoices);
  scope.document.documentElement.lang = 'ar';
  assert.equal(retainedPrivateState(selectedCustom,await snapshot(customChoices),['options']),true);
  for (const invalid of ['false','mixed',null]) {
    checked = invalid;
    assert.equal(retainedPrivateState(selectedCustom,await snapshot(customChoices),['options']),false);
  }

  const filters = {filters:['filterOne','filterTwo','filterToggle']};
  fields.filterOne = Object.assign(input('checkbox','test-one'),{checked:false});
  fields.filterTwo = Object.assign(input('checkbox','test-two'),{checked:false});
  let pressed = 'false';
  fields.filterToggle = {getAttribute:name => ({'aria-pressed':pressed,'data-value':'test-toggle'})[name] ?? null};
  scope.document.documentElement.lang = 'en';
  const inactive = await snapshot(filters);
  scope.document.documentElement.lang = 'ar';
  assert.equal(retainedPrivateState(inactive,await snapshot(filters),['filters']),false);

  for (const setActive of [active => { fields.filterOne.checked = active; }, active => { pressed = String(active); }]) {
    scope.document.documentElement.lang = 'en';
    setActive(true);
    const active = await snapshot(filters);
    scope.document.documentElement.lang = 'ar';
    assert.equal(retainedPrivateState(active,await snapshot(filters),['filters']),true);
    setActive(false);
    assert.equal(retainedPrivateState(active,await snapshot(filters),['filters']),false);
  }
});

test('account switch permits only the replacement refresh session after purge',async () => {
  const outgoing = {name:'bt_refresh',domain:'127.0.0.1',path:'/',httpOnly:true,value:'test-outgoing'};
  const active = {...outgoing,value:'test-current'};
  const inspect = (cookies, phase = {}) => inspectPrivateState(async () => ({cookies}),async () => true,
    'http://127.0.0.1:3000',{privateSelectors:['.private'],storageKeys:['private'],...phase});
  const switched = {activeSession:true,outgoingCookies:[outgoing]};
  const locale = {name:'bt-locale',domain:'127.0.0.1',path:'/',httpOnly:false,sameSite:'Lax',value:'ar'};
  const ordinary = {allowLocale:true};
  assert.equal(await inspect([locale],ordinary),true);
  assert.equal(await inspect([],ordinary),true);
  assert.equal(await inspect([locale,active],{...ordinary,...switched}),true);
  assert.equal(await inspect([locale,outgoing],{...ordinary,...switched}),false);
  assert.equal(await inspect([locale,outgoing],ordinary),false);
  for (const cookies of [[locale,locale],[{...locale,value:'test-private'}],[{...locale,domain:'.127.0.0.1'}],
    [{...locale,path:'/private'}],[{...locale,httpOnly:true}],[{...locale,sameSite:'Strict'}]]) {
    assert.equal(await inspect(cookies,ordinary),false);
    assert.equal(await inspect([...cookies,active],{...ordinary,...switched}),false);
  }
  assert.equal(await inspect([active],switched),true);
  assert.equal(await inspect([outgoing],switched),false);
  assert.equal(await inspect([active,{...outgoing,path:'/private'}],switched),false);
  assert.equal(await inspect([active],{activeSession:true,outgoingCookies:[]}),false);
  assert.equal(await inspect([active]),false);
  assert.equal(await inspect([]),true);
});

test('language purge retains only the restored public locale cookie', async () => {
  const locale = {name:'bt-locale',domain:'127.0.0.1',path:'/',httpOnly:false,sameSite:'Lax',value:'ar'};
  const check = (cookies, clean = true) => inspectPrivateState(async () => ({cookies}),async () => clean,
    'http://127.0.0.1:3000',{privateSelectors:['.private'],storageKeys:['private'],publicLocale:'ar'});
  assert.equal(await check([locale]),true);
  assert.equal(await check([locale],false),false);
  for (const cookies of [[],[locale,locale],[{...locale,value:'en'}],[{...locale,path:'/private'}],
    [{...locale,httpOnly:true}],[locale,{...locale,name:'bt_refresh',httpOnly:true,value:'test-session'}]]) {
    assert.equal(await check(cookies),false);
  }
});

test('an account snapshot checks both populated password controls on their own surface', async () => {
  const {isAccessFingerprint,privateSnapshot,retainedPrivateState} = await import('./page.mjs');
  const password = value => ({type:'password',value,closest:() => null});
  const fields = {'#current':password('test-current-password'),'#new':password('test-new-password')};
  const document = {
    documentElement:{lang:'en'},
    querySelector:selector => fields[selector],
    querySelectorAll:selector => selector === 'input[type=password]' ? Object.values(fields) : [],
  };
  const read = retentionSnapshot({document,location:{search:''},URLSearchParams,crypto:(await import('node:crypto')).webcrypto},privateSnapshot,isAccessFingerprint);
  const snapshot = password => read({password});
  const before = await snapshot(['#current','#new']);
  document.documentElement.lang = 'ar';
  assert.equal(retainedPrivateState(before,await snapshot(['#current','#new']),['password']),true);
  assert.equal((await snapshot('#current')).covered,false);
  fields['#new'].value = '';
  assert.equal(retainedPrivateState(before,await snapshot(['#current','#new']),['password']),false);
});

test('locale commit requires server metadata as well as the document language', () => {
  let manifest = '/en/manifest.webmanifest';
  const document = {documentElement:{lang:'en'},querySelector:selector => {
    assert.equal(selector,'link[rel="manifest"]');
    return manifest && {getAttribute:name => name === 'href' ? manifest : null};
  }};
  const committed = language => runInNewContext(
    `(${committedLocale.toString()})(${JSON.stringify(language)})`,{document});
  assert.equal(committed('en'),true);
  document.documentElement.lang = 'ar';
  assert.equal(committed('ar'),false);
  manifest = null;
  assert.equal(committed('ar'),false);
  manifest = '/ar/manifest.webmanifest';
  assert.equal(committed('ar'),true);
  document.documentElement.lang = 'en';
  assert.equal(committed('en'),false);
});

test('navigation and reload wait for the destination document in the main frame', async () => {
  for (const url of ['http://127.0.0.1:3000/en/orders', undefined]) {
    const listeners = new Map();
    const on = (name, listener) => {
      listeners.set(name,listener);
      return () => listeners.delete(name);
    };
    const previous = {id:'main',loaderId:'outgoing'};
    const destination = {frameId:'main',loaderId:'incoming'};
    const emit = (frameId,loaderId,name = 'DOMContentLoaded') =>
      listeners.get('Page.lifecycleEvent')({name,frameId,loaderId});
    const loaded = loadDocument(async (method,params) => {
      if (method === 'Page.getFrameTree') return {frameTree:{frame:previous}};
      assert.equal(method,url ? 'Page.navigate' : 'Page.reload');
      assert.deepEqual(params,url ? {url} : {loaderId:previous.loaderId});
      emit('main','outgoing');
      emit('child','incoming');
      emit('main','incoming','init');
      return url ? destination : undefined;
    },on,url,500);
    let finished = false;
    const lookup = loaded.then(() => { finished = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished,false);
    emit('main','incoming');
    await lookup;
    assert.equal(finished,true);
    assert.equal(listeners.size,0);
  }
});

test('exact replay and typed reads reject a redirect to the expected URL', () => {
  for (const method of ['POST','GET']) {
    const path = '/api/web/v1/orders/test-order';
    const entry = {path,query:'',sequence:2,method,networkId:'test-request'};
    assert.equal(matchesReceipt(entry,path,1,[method],true),true);
    assert.equal(matchesReceipt({...entry,redirected:true},path,1,[method],true),false);
  }
});

test('releasing a paused request cancels it before a late arm can dispatch it', async () => {
  const calls = [];
  let armed;
  const arming = new Promise(resolve => { armed = resolve; });
  const held = holdRequest(async (...args) => { calls.push(args); },{},'test-paused');
  const dispatch = arming.then(() => held.continue());
  await held.cancel();
  calls.push(['restore']);
  armed();
  await dispatch;
  await held.cancel();
  assert.deepEqual(calls,[
    ['Fetch.failRequest',{requestId:'test-paused',errorReason:'Aborted'}],
    ['restore'],
  ]);
});

test('private reply holds the original response until release and observes the same request finish', async () => {
  const {holdPrivateReply} = await import('./page.mjs');
  const calls = [];
  const path = '/api/web/v1/orders/test-order?view=detail';
  const url = new URL(path,'http://127.0.0.1:3000');
  const request = {requestId:'test-paused-request',networkId:'test-private-read',frameId:'test-frame',resourceType:'Fetch',request:{method:'GET'}};
  const response = {...request,requestId:'test-paused-reply',responseStatusCode:200};
  const create = () => holdPrivateReply(async (method,params) => {
    calls.push([method,params]);
    if (method === 'Fetch.getResponseBody') return {body:'{"id":"test-order"}'};
  },path,request.frameId);
  const gate = create();
  assert.equal(gate.matches(request,new URL(url.pathname,url)),false);
  assert.equal(gate.matches({...request,frameId:'test-other-frame'},url),false);
  assert.equal(gate.matches(request,url),true);
  await gate.request(request);
  assert.equal(gate.matches({...response,networkId:'test-unrelated'},url),false);
  assert.equal(gate.matches(response,url),true);
  await gate.request(response);
  assert.deepEqual(gate.pending(),{method:'GET',status:200,body:{id:'test-order'}});
  assert.equal(gate.delivered(),undefined);
  await gate.deliver();
  gate.finish({networkId:'test-unrelated'});
  assert.equal(gate.delivered(),undefined);
  gate.finish({networkId:request.networkId});
  assert.equal(gate.delivered(),true);
  await gate.close();
  assert.deepEqual(calls,[
    ['Fetch.continueRequest',{requestId:request.requestId,interceptResponse:true}],
    ['Fetch.getResponseBody',{requestId:response.requestId}],
    ['Fetch.continueResponse',{requestId:response.requestId}],
  ]);

  const premature = create();
  await premature.request(request);
  premature.finish({networkId:request.networkId});
  assert.throws(() => premature.pending(),/private-response-not-delivered/);

  const abort = {canceled:true,errorText:'net::ERR_ABORTED'};
  for (const [armed,event,expected] of [
    [true,abort,true],
    [false,abort,false],
    [true,{...abort,errorText:'net::ERR_CONNECTION_RESET'},false],
  ]) {
    const read = create();
    await read.request(request);
    await read.request(response);
    if (armed) read.armTransition();
    read.fail('test-unrelated',event);
    assert.equal(read.cancelled(),false);
    read.fail(request.networkId,event);
    if (expected) {
      const before = calls.length;
      assert.equal(read.cancelled(),true);
      await read.deliver();
      await read.close();
      assert.equal(calls.length,before);
    } else assert.throws(() => read.cancelled(),/private-response-not-delivered/);
  }

  const racing = holdPrivateReply(async method => {
    if (method === 'Fetch.getResponseBody') return {body:'{"id":"test-order"}'};
    if (method === 'Fetch.continueResponse') {
      racing.fail(request.networkId,abort);
      throw Error('request-already-closed');
    }
  },path,request.frameId);
  await racing.request(request);
  await racing.request(response);
  racing.armTransition();
  await racing.deliver();
  assert.equal(racing.cancelled(),true);
  assert.equal(racing.delivered(),undefined);

  const abandoned = create();
  await abandoned.request(request);
  await abandoned.request(response);
  await abandoned.close();
  assert.deepEqual(calls.at(-1),['Fetch.failRequest',{requestId:response.requestId,errorReason:'Aborted'}]);
});

test('keyboard restoration requires focus inside the open dialog and the original trigger after close', async () => {
  const {keyboardFocus} = await import('./page.mjs');
  let trigger = {}, dialogOpen = false;
  const input = {};
  const dialog = {checkVisibility:() => dialogOpen,contains:element => element === input};
  const document = {activeElement:trigger,querySelector:selector => selector === '#menu' ? trigger : dialog};
  const check = stage => runInNewContext(`(${keyboardFocus.toString()})('#menu','#dialog',${JSON.stringify(stage)})`,{document});
  assert.equal(check('trigger'),true);
  assert.equal(check('dialog'),false);
  dialogOpen = true;
  assert.equal(check('dialog'),false);
  document.activeElement = input;
  assert.equal(check('dialog'),true);
  assert.equal(check('restored'),false);
  dialogOpen = false;
  assert.equal(check('restored'),false);
  document.activeElement = trigger;
  assert.equal(check('restored'),true);
  trigger = {};
  document.activeElement = trigger;
  assert.equal(check('restored'),false);
});
