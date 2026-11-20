import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export const replayHeaderNames = ['content-type','idempotency-key','if-match','x-content-sha256'];

export async function resetViewport(send, theme) {
  await send('Emulation.setEmulatedMedia', {features:[
    {name:'prefers-color-scheme',value:theme},
    {name:'prefers-reduced-motion',value:'no-preference'},
  ]});
  await send('Emulation.resetPageScaleFactor');
}

export async function sendCommand(evaluate, origin, {path,method,headers = {},body}, authorization) {
  const target = new URL(path,origin);
  if (target.origin !== origin || !target.pathname.startsWith('/api/web/')
    || path !== target.pathname + target.search) throw Error('local-route-required');
  if (!['GET','POST','PUT','PATCH','DELETE'].includes(method)
    || (body !== undefined && (method === 'GET' || typeof body !== 'string'))) {
    throw Error('step-capability-missing');
  }
  const requestHeaders = Object.fromEntries(Object.entries(headers)
    .filter(([name]) => replayHeaderNames.includes(name.toLowerCase())));
  if (authorization) requestHeaders.Authorization = authorization;
  const options = {method,headers:requestHeaders,body,credentials:'same-origin',cache:'no-store',redirect:'error'};
  await evaluate(`fetch(${JSON.stringify(target.href)}, ${JSON.stringify(options)}).then(response=>response.arrayBuffer()).then(()=>true)`);
}

// Isolated installed browser, using its pipe transport with the sandbox enabled.
export function captureRequest(request, sequence) {
  let requestBody;
  try { requestBody=JSON.parse(request.postData); } catch { /* Binary uploads have no JSON body. */ }
  return {sequence,method:request.method,requestBody,postData:request.postData,bodyDigest: request.hasPostData && request.postData === undefined ? undefined : createHash('sha256').update(request.postData ?? '').digest('hex'),requestHeaders:Object.fromEntries(Object.entries(request.headers ?? {}).map(([key,value])=>[key.toLowerCase(),value]))};
}

export function restartInterruption(gate) {
  if (gate.error) throw gate.error;
  if (gate.completed) throw Error('restart-response-delivered');
  return gate.dispatched && gate.failed ? {request:gate.request,path:gate.path} : null;
}

export function holdRequest(send, gate, requestId) {
  let cancelled = false;
  let disposition;
  return {
    continue() {
      if (cancelled) return;
      disposition = send('Fetch.continueRequest', {requestId,
        interceptResponse:gate.discardResponse});
      return disposition;
    },
    cancel() {
      cancelled = true;
      return disposition ??= send('Fetch.failRequest',{requestId,errorReason:'Aborted'});
    },
  };
}

export function holdPrivateReply(send, path, frameId) {
  let networkId, paused, receipt, delivered, failure, cancelled = false;
  let armed = false, releasing = false, disposed = false;
  return {
    matches(event, url) {
      return networkId === undefined ? !!event.networkId && event.responseStatusCode === undefined
        && event.frameId === frameId && ['Fetch','XHR'].includes(event.resourceType)
        && event.request.method === 'GET' && url.pathname + url.search === path
        : event.networkId === networkId && event.responseStatusCode !== undefined;
    },
    async request(event) {
      if (event.responseStatusCode === undefined) {
        networkId = event.networkId;
        await send('Fetch.continueRequest',{requestId:event.requestId,interceptResponse:true});
      } else {
        paused = event.requestId;
        const reply = await send('Fetch.getResponseBody',{requestId:paused});
        if (!disposed) {
          const body = JSON.parse(reply.base64Encoded ? Buffer.from(reply.body,'base64').toString() : reply.body);
          receipt = {method:'GET',status:event.responseStatusCode,body};
        }
      }
    },
    fail(id, event) {
      if (id !== networkId) return;
      if (armed && receipt && event?.canceled && !event.blockedReason
        && event.errorText === 'net::ERR_ABORTED') cancelled = true;
      else failure = Error('private-response-not-delivered');
      if (event) paused = undefined;
    },
    armTransition() {
      if (failure || !receipt) throw Error('private-response-not-delivered');
      armed = true;
    },
    cancelled() {
      if (failure) throw failure;
      return cancelled;
    },
    finish(entry) {
      if (!entry || entry.networkId !== networkId) return;
      if (releasing) delivered = entry;
      else this.fail(networkId);
    },
    pending() {
      if (failure) throw failure;
      return receipt;
    },
    async deliver() {
      if (failure || !receipt || disposed) throw Error('private-response-not-delivered');
      if (cancelled) return;
      releasing = true;
      try {
        await send('Fetch.continueResponse',{requestId:paused});
        disposed = true;
      } catch (error) {
        // The browser may cancel while the release command is in flight.
        if (!armed) throw error;
        // Only a matching network cancellation or completed delivery can settle the check.
      }
    },
    delivered() {
      if (failure) throw failure;
      return delivered && !delivered.cached && !delivered.redirected;
    },
    async close() {
      if (!disposed && paused) {
        disposed = true;
        await send('Fetch.failRequest',{requestId:paused,errorReason:'Aborted'});
      }
    },
  };
}

export function matchesPath(path, query, pattern, exact = false) {
  const [prefix,suffix] = pattern.split('{{attempt_id}}');
  const url = path + query;
  if (suffix === undefined) return url === pattern || (!exact && !pattern.includes('?') && path === pattern);
  if (!url.startsWith(prefix) || !url.endsWith(suffix)) return false;
  const attempt = url.slice(prefix.length,url.length - suffix.length);
  return /^(?:[a-zA-Z0-9._-]|%3A)+$/.test(attempt);
}

export function matchesReceipt(entry, path, since, methods, exact, networkId) {
  return entry.sequence > since && (!methods || methods.includes(entry.method))
    && (!(exact || networkId !== undefined) || !entry.redirected)
    && (networkId === undefined || entry.networkId === networkId)
    && matchesPath(entry.path,entry.query,path,exact);
}

export async function loadDocument(send, on, url, timeoutMs = 10000) {
  const previous = url === undefined ? (await send('Page.getFrameTree')).frameTree.frame : null;
  const ready = [];
  const sameDocument = [];
  let notify = () => {};
  const stopReady = on('Page.lifecycleEvent', event => {
    if (event.name === 'DOMContentLoaded') {
      ready.push(event);
      notify();
    }
  });
  const stopSameDocument = on('Page.navigatedWithinDocument', event => {
    sameDocument.push(event);
    notify();
  });
  let timer;
  try {
    let destination;
    if (previous) await send('Page.reload',{loaderId:previous.loaderId});
    else destination = await send('Page.navigate',{url});
    if (destination?.errorText || destination?.isDownload) throw Error('page-navigation-failed');
    const loaded = () => previous
      ? ready.some(event => event.frameId === previous.id && event.loaderId !== previous.loaderId)
      : destination.loaderId
        ? ready.some(event => event.frameId === destination.frameId && event.loaderId === destination.loaderId)
        : sameDocument.some(event => event.frameId === destination.frameId && event.url === url);
    await new Promise((resolve,reject) => {
      timer = setTimeout(() => reject(Error('observation-deadline')),timeoutMs);
      notify = () => { if (loaded()) resolve(); };
      notify();
    });
  } finally {
    clearTimeout(timer);
    stopReady();
    stopSameDocument();
  }
}

export function readMessages(stream, receive) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      receive(message);
    }
  });
}

export async function open({browserPath, origin, cell}, launch = spawn) {
  const profile = await mkdtemp(join(tmpdir(), 'bt-phone-'));
  const child = launch(browserPath, ['--headless=new', '--remote-debugging-pipe',
    '--no-first-run', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--disable-default-apps', '--proxy-server=127.0.0.1:9',
    '--proxy-bypass-list=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank'],
  {stdio:['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
  let serial = 0, sessionId;
  const pending = new Map(), listeners = new Map();
  const [commandPipe, responsePipe] = child.stdio.slice(3);
  let disconnected = false;
  function rejectAll() {
    disconnected = true;
    for (const p of pending.values()) p.reject(Error('browser-closed'));
    pending.clear();
  }
  child.on('error', rejectAll); child.on('exit', rejectAll);
  for (const pipe of [commandPipe, responsePipe]) {
    pipe.on('error', rejectAll);
    pipe.on('close', rejectAll);
  }
  readMessages(responsePipe, value => {
    if (value.id) {
      const p = pending.get(value.id); pending.delete(value.id);
      if (p) value.error ? p.reject(Error('browser-command')) : p.resolve(value.result);
    } else for (const fn of listeners.get(value.method) ?? []) fn(value.params);
  });
  function on(name, fn) {
    if (!listeners.has(name)) listeners.set(name,new Set());
    const subscribers = listeners.get(name);
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }
  async function send(method, params = {}, target = sessionId) {
    if (disconnected) throw Error('browser-closed');
    const id = ++serial;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => {pending.delete(id); reject(Error('browser-deadline'));}, 10000);
        pending.set(id, {resolve, reject});
        commandPipe.write(JSON.stringify({id, method, params, ...(target ? {sessionId:target} : {})}) + '\0',
          error => { if (error) rejectAll(); });
      });
    } finally { clearTimeout(timer); }
  }
  async function close() {
    rejectAll();
    child.kill('SIGKILL');
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => child.once('exit', resolve));
    }
    await rm(profile, {recursive:true, force:true});
  }
  try {
    const {targetId} = await send('Target.createTarget', {url:'about:blank'});
    sessionId = (await send('Target.attachToTarget', {targetId, flatten:true})).sessionId;
    await send('Page.enable'); await send('Runtime.enable');
    let storageWrites = 0;
    for (const event of ['domStorageItemAdded','domStorageItemUpdated']) {
      on('DOMStorage.' + event, ({storageId,key,newValue}) => {
        if ([storageId.securityOrigin,storageId.storageKey].some(value => value === origin || value === origin + '/')
          && (storageId.isLocalStorage || !isAccessFingerprint(key,newValue))) storageWrites++;
      });
    }
    await send('DOMStorage.enable');
    await send('Network.enable',{maxPostDataSize:512 * 1024});
    await send('Page.setLifecycleEventsEnabled',{enabled:true});
    await send('Network.setCacheDisabled', {cacheDisabled:true});
    await send('Network.setBypassServiceWorker', {bypass:true});
    let interruption, privateReply;
    await send('Fetch.enable', {patterns:[{urlPattern:'*'}]});
    on('Fetch.requestPaused', p => {
      const url = new URL(p.request.url);
      const allowed = url.origin === origin || ['data:', 'blob:', 'about:'].includes(url.protocol);
      if (url.origin === origin && privateReply?.matches(p,url)) {
        const reply = privateReply;
        void reply.request(p).catch(() => reply.fail(p.networkId));
        return;
      }
      const gate = interruption;
      if (gate?.discardResponse && gate.requestId === p.networkId && gate.claimed
        && p.responseStatusCode !== undefined) {
        void (async () => {
          const reply = await send('Fetch.getResponseBody',{requestId:p.requestId}).catch(() => null);
          let body;
          try {
            body = JSON.parse(reply.base64Encoded ? Buffer.from(reply.body,'base64').toString() : reply.body);
          } catch { /* Some replies have no JSON body. */ }
          await send('Fetch.failRequest',{requestId:p.requestId,errorReason:'Aborted'});
          gate.discarded = {status:p.responseStatusCode,body};
        })().catch(error => { gate.error = error; });
        return;
      }
      if (allowed && gate && !gate.claimed && gate.methods.includes(p.request.method)
        && matchesPath(url.pathname, url.search, gate.path, true)) {
        gate.claimed = true;
        gate.requestId = p.networkId;
        gate.hold = holdRequest(send,gate,p.requestId);
        void (async () => {
          try {
            if (!p.networkId) throw Error('fault-request-missing');
            gate.request = captureRequest(p.request);
            gate.path = url.pathname + url.search;
            await gate.arm(gate.request);
            const delivery = gate.hold.continue();
            if (delivery) {
              await delivery;
              gate.dispatched = true;
            }
          } catch (error) {
            gate.error = error;
            await gate.hold.cancel();
          }
        })().catch(() => {});
        return;
      }
      void send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed
        ? {requestId:p.requestId} : {requestId:p.requestId, errorReason:'BlockedByClient'}).catch(()=>{});
    });
    await send('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:1, mobile:true});
    await send('Emulation.setSafeAreaInsets', {insets:{top:24,right:0,bottom:24,left:0}});
    await send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:5});
    await send('Emulation.setLocaleOverride', {locale:cell.language});
    await send('Network.setExtraHTTPHeaders', {headers:{'Accept-Language':cell.language}});
    const responses = new Map(), requests = new Map(), extraHeaders = new Map(), completed = [];
    let sequence = 0;
    on('Network.requestWillBeSent', p => {
      if (p.redirectResponse) privateReply?.fail(p.requestId);
      if (p.redirectResponse && interruption?.requestId === p.requestId) {
        interruption.error = Error('restart-response-delivered');
      }
      const request=captureRequest(p.request,++sequence);
      request.redirected = !!p.redirectResponse;
      Object.assign(request.requestHeaders,extraHeaders.get(p.requestId)); extraHeaders.delete(p.requestId);
      requests.set(p.requestId,request);
    });
    on('Network.requestWillBeSentExtraInfo', p => {
      const request=requests.get(p.requestId);
      const headers=Object.fromEntries(Object.entries(p.headers).map(([key,value])=>[key.toLowerCase(),value]));
      if (request) Object.assign(request.requestHeaders,headers); else extraHeaders.set(p.requestId,headers);
    });
    on('Network.responseReceived', p => {
      responses.set(p.requestId, p.response);
    });
    on('Network.loadingFailed', p => {
      privateReply?.fail(p.requestId,p);
      if (interruption?.requestId === p.requestId) {
        if (responses.has(p.requestId)) interruption.error = Error('restart-response-delivered');
        else if (!p.canceled && !p.blockedReason && /^net::ERR_(CONNECTION_|EMPTY_RESPONSE|TIMED_OUT|NETWORK_CHANGED)/.test(p.errorText)) interruption.failed = true;
      }
      responses.delete(p.requestId);
      requests.delete(p.requestId);
      extraHeaders.delete(p.requestId);
    });
    on('Network.loadingFinished', p => {
      const response = responses.get(p.requestId); responses.delete(p.requestId);
      const request = requests.get(p.requestId); requests.delete(p.requestId);
      const gate = interruption?.requestId === p.requestId ? interruption : undefined;
      if (gate) gate.completed = true;
      if (!request || !response || new URL(response.url).origin !== origin || !response.mimeType.includes('json')) return;
      const entry = {...request,networkId:p.requestId,path:new URL(response.url).pathname,query:new URL(response.url).search, status:response.status,
        responseRequestId:Object.entries(response.headers ?? {}).find(([name])=>name.toLowerCase()==='x-request-id')?.[1],
        cached:!!(response.fromDiskCache || response.fromServiceWorker || response.fromPrefetchCache)};
      entry.body = send('Network.getResponseBody', {requestId:p.requestId}).then(v =>
        JSON.parse(v.base64Encoded ? Buffer.from(v.body, 'base64').toString() : v.body)).catch(()=>null);
      privateReply?.finish(entry);
      completed.push(entry);
    });
    async function evaluate(expression) {
      const value = await send('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true});
      if (value.exceptionDetails) throw Error('page-evaluation');
      return value.result.value;
    }
    return {
      close,
      async holdPrivateResponse(path) {
        const {frameTree:{frame}} = await send('Page.getFrameTree');
        const reply = holdPrivateReply(send,path,frame.id);
        privateReply = reply;
        let loaderId;
        async function sameDocument() {
          const {frameTree:{frame:current}} = await send('Page.getFrameTree');
          if (current.id !== frame.id || current.loaderId !== loaderId) throw Error('private-response-not-delivered');
        }
        return {
          pending:reply.pending,
          async armTransition() {
            const {frameTree:{frame:current}} = await send('Page.getFrameTree');
            loaderId = current.loaderId;
            reply.armTransition();
          },
          async deliver() {
            await sameDocument();
            await reply.deliver();
          },
          async cancelled() {
            if (!reply.cancelled()) return false;
            await sameDocument();
            return true;
          },
          async delivered() {
            if (!reply.delivered()) return false;
            await sameDocument();
            return evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
          },
          async close() {
            if (privateReply === reply) privateReply = undefined;
            await reply.close();
          },
        };
      },
      async keyboardFocus(phase, stage) {
        return evaluate(`(${keyboardFocus.toString()})(${JSON.stringify(phase.focusSelector)},${JSON.stringify(phase.dialogSelector)},${JSON.stringify(stage)})`);
      },
      interceptFirst(path, methods, arm, {discardResponse = false} = {}) {
        const gate = {path,methods,arm,discardResponse};
        interruption = gate;
        return {
          dispatched() {
            if (gate.error) throw gate.error;
            return gate.dispatched ? {request:gate.request,path:gate.path,networkId:gate.requestId} : null;
          },
          async failed() {
            if (gate.error) throw gate.error;
            if (gate.discardResponse) {
              if (gate.discarded) return {request:gate.request,path:gate.path,discarded:true,
                reply:{...gate.request,...gate.discarded,path:gate.path}};
              if (gate.failed || gate.completed) throw Error('lost-response-not-discarded');
              return null;
            }
            return restartInterruption(gate);
          },
          async release() {
            if (interruption === gate) interruption = undefined;
            if (!gate.dispatched) await gate.hold?.cancel();
          },
        };
      },
      async reset() {
        completed.length = 0;
        await resetViewport(send,cell.theme);
        await send('Network.emulateNetworkConditions', {offline:false, latency:0, downloadThroughput:-1, uploadThroughput:-1});
        await send('Network.clearBrowserCookies');
        await send('Storage.clearDataForOrigin', {origin, storageTypes:'all'});
      },
      async step(step) {
        if (step.action === 'navigate') {
          const url = new URL(step.path, origin);
          if (url.origin !== origin) throw Error('local-route-required');
          await loadDocument(send,on,url.href); return;
        }
        if (step.action === 'offline') {
          await send('Network.emulateNetworkConditions', {offline:step.enabled, latency:0, downloadThroughput:-1, uploadThroughput:-1}); return;
        }
        if (step.action === 'reload') { await loadDocument(send,on); return; }
        if (step.action === 'media') {
          await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme',value:cell.theme},
            {name:'prefers-reduced-motion',value:step.reducedMotion ? 'reduce':'no-preference'}]}); return;
        }
        if (step.action === 'zoom') { await send('Emulation.setPageScaleFactor', {pageScaleFactor:step.value}); return; }
        const selector = JSON.stringify(step.selector);
        if (step.action==='upload') {
          if (!Array.isArray(step.files) || !step.files.length) throw Error('field-value-missing');
          const {root}=await send('DOM.getDocument');
          const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector:step.selector});
          if (!nodeId) throw Error('field-missing');
          await send('DOM.setFileInputFiles',{nodeId,files:step.files}); return;
        }
        if (step.action === 'select') {
          const selected = await evaluate(`(()=>{
            const e = document.querySelector(${selector});
            const value = ${JSON.stringify(step.value)};
            if (!(e instanceof HTMLSelectElement) || e.disabled
              || !Array.from(e.options).some(option => option.value === value && !option.disabled)) return false;
            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,value);
            e.dispatchEvent(new Event('input',{bubbles:true}));
            e.dispatchEvent(new Event('change',{bubbles:true}));
            return true;
          })()`);
          if (!selected) throw Error('field-value-missing');
          return;
        }
        if (step.action === 'click') {
          const point = await evaluate(`(()=>{const e=document.querySelector(${selector}); if(!e || e.disabled)return null; e.scrollIntoView(); const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
          if (!point) throw Error('control-missing');
          await send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[point]});
          await send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]}); return;
        }
        if (step.action === 'fill') {
          if (!await evaluate(`(()=>{const e=document.querySelector(${selector});if(!e || e.disabled)return false;e.focus();if(e.type==='date'||e.type==='time'){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(e,${JSON.stringify(step.value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}else if(e.select)e.select();return true;})()`)) throw Error('field-missing');
          if (!await evaluate(`['date','time'].includes(document.querySelector(${selector})?.type)`)) await send('Input.insertText', {text:step.value}); return;
        }
        if (step.action === 'key') {
          const keyCodes = {Tab:9,Enter:13,Escape:27};
          const key = {key:step.key,code:step.key,windowsVirtualKeyCode:keyCodes[step.key]};
          await send('Input.dispatchKeyEvent', {type:'keyDown',...key});
          await send('Input.dispatchKeyEvent', {type:'keyUp',...key}); return;
        }
        throw Error('step-capability-missing');
      },
      async lookup(path, authorization) {
        const target = new URL(path,origin);
        if (target.origin !== origin || !target.pathname.startsWith('/api/web/')) throw Error('local-route-required');
        const headers = authorization ? {Authorization:authorization} : {};
        await evaluate(`fetch(${JSON.stringify(target.href)}, {method:'GET',cache:'no-store',redirect:'error',headers:${JSON.stringify(headers)}}).then(response=>response.arrayBuffer()).then(()=>true,()=>false)`);
      },
      async command(command, authorization) {
        await sendCommand(evaluate,origin,command,authorization);
      },
      async sessionCookies() {
        return hostCookies(send,origin);
      },
      async localeCommitted(language) {
        return evaluate(`(${committedLocale.toString()})(${JSON.stringify(language)})`);
      },
      async snapshot(phase, checkoutOrderId) {
        const snapshot = await evaluate(`(${privateSnapshot.toString()})(${JSON.stringify(phase.retention)},${isAccessFingerprint.toString()},${JSON.stringify(checkoutOrderId ?? null)})`);
        const cookies = await hostCookies(send,origin);
        return {...snapshot,storageWrites,storageClean:snapshot.storageClean && retentionCookiesClean(cookies,origin)};
      },
      async fact(key, phase, before) {
        if (key==='offline') return evaluate('navigator.onLine === false');
        if (key==='reduced_motion') return this.inspect('motion',phase);
        if (key==='zoom') return await this.inspect('zoom',phase) ? 2 : null;
        if (key==='private_state_count') return await this.inspect('purged',phase) ? 0 : null;
        if (key==='language_changed') {
          const alternate = {en:'ar',ar:'en'}[before?.language];
          return !!alternate && await evaluate('document.documentElement.lang') === alternate;
        }
        if (key==='retained_private_values') {
          const after = await this.snapshot(phase);
          return retainedPrivateState(before,after);
        }
        throw Error('scenario-observation-missing');
      },
      async enabled(selector) {
        return evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e && !e.matches(':disabled,[aria-disabled=true]');})()`);
      },
      async visible(selector, text) {
        return inspectVisible(evaluate, selector, text);
      },
      async inspect(name, phase) {
        if (name === 'keyboard') return this.keyboardFocus(phase,'restored');
        if (name === 'motion') return evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches");
        if (name === 'zoom') return evaluate('visualViewport.scale >= 2');
        if (name === 'purged') {
          let fingerprint;
          if (phase.activeSession) {
            // Only accept a fingerprint issued to the replacement actor after the switch began.
            const session = completed.findLast(entry => entry.sequence > phase.sessionSince
              && entry.method === 'POST' && !entry.cached && !entry.redirected
              && entry.status >= 200 && entry.status < 300
              && /^\/api\/web\/v1\/identity\/v1\/accounts\/(login|refresh)$/.test(entry.path));
            const body = await session?.body;
            if (body?.principal?.actor?.subject_id === phase.sessionActor
              && isAccessFingerprint('bt-access-context',body?.access_fingerprint)) {
              fingerprint = body.access_fingerprint;
            }
          }
          return inspectPrivateState(send, evaluate, origin, phase, fingerprint);
        }
        if (name === 'speed') {
          if (!(phase.maxFirstFrameMs > 0) || !(phase.maxBytes > 0)) return false;
          return evaluate(`(()=>{const n=performance.getEntriesByType('navigation')[0],p=performance.getEntriesByName('first-contentful-paint')[0];return !!n && !!p && p.startTime<=${Number(phase.maxFirstFrameMs)} && n.transferSize+performance.getEntriesByType('resource').reduce((s,r)=>s+r.transferSize,0)<=${Number(phase.maxBytes)};})()`);
        }
        return false;
      },
      async geometry() {
        return evaluate(`(()=>{
          const probe=document.createElement('div');
          probe.style.cssText='position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
          document.body.append(probe);
          const style=getComputedStyle(probe), insets=['Top','Right','Bottom','Left'].map(side=>parseFloat(style['padding'+side]));
          probe.remove();
          const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0 && r.height>0 && s.visibility!=='hidden' && s.display!=='none';};
          const controls=[...document.querySelectorAll('button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=link]')].filter(visible);
          const inputs=[...document.querySelectorAll('input:not([type=hidden]),select,textarea')].filter(visible);
          const fixed=[...document.querySelectorAll('body *')].filter(e=>visible(e) && ['fixed','sticky'].includes(getComputedStyle(e).position));
          return {
            overflow:document.documentElement.scrollWidth>innerWidth || document.body.scrollWidth>innerWidth,
            safe_area_insets:insets,
            safe_areas:insets[0]===24 && insets[2]===24 && [...controls,...fixed].every(e=>{
              const r=e.getBoundingClientRect();
              return r.bottom<=0 || r.top>=innerHeight || (r.top>=insets[0] && r.bottom<=innerHeight-insets[2] && r.left>=insets[3] && r.right<=innerWidth-insets[1]);
            }),
            targets_checked:controls.length,
            targets_44:controls.every(e=>{const r=e.getBoundingClientRect();return r.width>=44 && r.height>=44;}),
            coarse_pointer:matchMedia('(pointer: coarse)').matches,
            inputs_checked:inputs.length,
            inputs_16:inputs.every(e=>parseFloat(getComputedStyle(e).fontSize)>=16)
          };
        })()`);
      },
      async screenshot() {
        const result = await send('Page.captureScreenshot', {format:'png',captureBeyondViewport:false});
        return Buffer.from(result.data,'base64');
      },
      async metrics() {
        return evaluate(`({innerWidth,innerHeight,touch:navigator.maxTouchPoints>0,language:document.documentElement.lang,direction:getComputedStyle(document.documentElement).direction,theme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'})`);
      },
      async receipt(path, since, methods, exact = false, {earliest = false, networkId} = {}) {
        const entries = completed.filter(entry => matchesReceipt(entry,path,since,methods,exact,networkId));
        const entry = earliest ? entries.reduce((first, entry) =>
          !first || entry.sequence < first.sequence ? entry : first, null) : entries.at(-1);
        return entry ? {...entry, body:await entry.body} : null;
      },
      mark() { return sequence; },
    };
  } catch (error) { await close(); throw error; }
}

export function keyboardFocus(triggerSelector, dialogSelector, stage) {
  const trigger = document.querySelector(triggerSelector);
  const dialog = document.querySelector(dialogSelector);
  const open = !!dialog?.checkVisibility({visibilityProperty:true,opacityProperty:true});
  const restoreKey = Symbol.for('bt.e08.keyboardTrigger');
  if (stage === 'trigger') {
    if (open || !trigger || document.activeElement !== trigger) return false;
    document[restoreKey] = trigger;
    return true;
  }
  if (stage === 'dialog') return open && dialog.contains(document.activeElement);
  return !open && !!trigger && trigger === document[restoreKey] && document.activeElement === trigger;
}

// The manifest link comes from server metadata and is updated by the locale refresh.
export function committedLocale(language) {
  return document.documentElement.lang === language
    && document.querySelector('link[rel="manifest"]')?.getAttribute('href') === '/' + language + '/manifest.webmanifest';
}

export const retentionFields = ['file','password','options','filters','step','operationReference','query'];

export function isAccessFingerprint(key,value) {
  return key === 'bt-access-context' && typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function retentionCookiesClean(cookies, origin) {
  return new Set(cookies.map(cookie => cookie.name)).size === cookies.length && cookies.every(cookie =>
    cookie.domain === new URL(origin).hostname && cookie.path === '/' && (
      (cookie.name === 'bt_refresh' && cookie.httpOnly === true && cookie.sameSite === 'Strict')
      || (cookie.name === 'bt-locale' && cookie.httpOnly === false && cookie.sameSite === 'Lax'
        && ['en','ar'].includes(cookie.value))
    ));
}

export function retainedPrivateState(before, after, fields = retentionFields) {
  const previous = before?.privateValues;
  const current = after?.privateValues;
  const populated = value => Array.isArray(value) ? value.length > 0 : typeof value === 'string' && value.length > 0;
  const selectedOptions = options => {
    if (!Array.isArray(options)) return populated(options);
    const checkable = options.filter(option => Array.isArray(option) && typeof option[0] === 'boolean');
    return checkable.length ? checkable.some(([checked]) => checked) : populated(options);
  };
  const activeFilter = value => typeof value === 'string' ? value.trim().length > 0
    : Array.isArray(value) && (typeof value[0] === 'boolean' ? value[0] : value.some(activeFilter));
  return !!previous && !!current && before.covered === true && after.covered === true
    && before.storageClean === true && after.storageClean === true
    && Number.isSafeInteger(before.storageWrites) && before.storageWrites === after.storageWrites
    && fields.filter(key => key !== 'query').every(key => {
      const ids = before.controlIds?.[key];
      return ids?.length > 0 && ids.every(Boolean) && JSON.stringify(ids) === JSON.stringify(after.controlIds?.[key]);
    })
    && JSON.stringify(previous.query) === JSON.stringify(current.query)
    && fields.length > 0 && fields.every(key => Object.hasOwn(previous,key) && Object.hasOwn(current,key)
      && (key === 'filters' ? activeFilter(previous[key])
        : key === 'options' ? selectedOptions(previous[key]) : populated(previous[key]))
      && JSON.stringify(previous[key]) === JSON.stringify(current[key]));
}

// This function also executes inside the page.
export async function privateSnapshot(retention, allowsFingerprint, checkoutOrderId) {
  const read = async (key, element) => {
    if (element === null) return null;
    if (!element) return undefined;
    if (key === 'file') {
      if (element.type !== 'file' || !element.files?.length) return undefined;
      return Promise.all(Array.from(element.files, async file => {
        const digest = await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
        return [file.name,file.type,file.size,file.lastModified,Array.from(new Uint8Array(digest))];
      }));
    }
    if (key === 'password') return element.type === 'password' ? element.value || undefined : undefined;
    if (element instanceof HTMLSelectElement) {
      const selected = Array.from(element.selectedOptions, option => option.value);
      return selected.length && selected.every(Boolean) ? selected : undefined;
    }
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      if (['radio','checkbox'].includes(element.type)) return [element.checked,element.value];
      return element.value || undefined;
    }
    if (key === 'options' || key === 'filters') {
      const checked = element.getAttribute('aria-checked');
      const state = ['aria-pressed','aria-selected','data-value'].map(attribute => element.getAttribute(attribute));
      if (checked === 'true' || checked === 'false' || checked === 'mixed') {
        return [checked === 'true',checked === 'mixed',...state];
      }
      if (checked !== null || ['radio','checkbox','switch'].includes(element.getAttribute('role'))) return undefined;
      if (key === 'filters') {
        const [pressed,selected,value] = state;
        if (pressed !== null || selected !== null) return [pressed === 'true' || selected === 'true',...state];
        return value || undefined;
      }
      return state.some(value => value !== null) ? state : undefined;
    }
    const attribute = {step:'data-step',operationReference:'data-operation-id'}[key];
    const value = attribute && element.getAttribute(attribute);
    if (value) return value;
    if (key === 'operationReference' && element.localName === 'bdi') {
      return element.textContent.trim() || undefined;
    }
    return undefined;
  };
  const {query, ...controls} = retention;
  const state = document[Symbol.for('bt.e08.retention')] ??= (() => {
    const ids = new WeakMap();
    const forgetRemoved = records => {
      for (const record of records) for (const node of record.removedNodes) {
        ids.delete(node);
        for (const child of node.querySelectorAll?.('*') ?? []) ids.delete(child);
      }
    };
    const observer = new MutationObserver(forgetRemoved);
    observer.observe(document,{childList:true,subtree:true});
    return {ids,observer,forgetRemoved};
  })();
  state.forgetRemoved(state.observer.takeRecords());
  const mounted = Object.fromEntries(Object.entries(controls).map(([key,selectors]) =>
    [key,[selectors].flat().map(selector => selector === null ? null : document.querySelector(selector) ?? undefined)]));
  const controlIds = Object.fromEntries(Object.entries(mounted).map(([key,elements]) => [key,elements.map(element => {
    if (!element) return null;
    if (!state.ids.has(element)) state.ids.set(element,crypto.randomUUID());
    return state.ids.get(element);
  })]));
  const parameters = new URLSearchParams(location.search);
  const controlTypes = {
    file:'input[type=file]',password:'input[type=password]',
    options:'select:not([data-filter]),input[type=radio],input[type=checkbox],[role=radio],[role=checkbox],[role=switch],[data-option]',
    filters:'[data-filter],input[type=search]',step:'[data-step]',operationReference:'[data-operation-id]',
  };
  const covered = Object.entries(controlTypes).every(([key,selector]) => {
    const declared = [controls[key]].flat().filter(Boolean).map(value => document.querySelector(value));
    return Array.from(document.querySelectorAll(selector)).every(element =>
      element.closest('[hidden],[inert]') || declared.includes(element));
  }) && [...parameters.keys()].every(key => query?.includes(key));

  const entries = await Promise.all(Object.entries(mounted).map(async ([key, elements]) => {
    if (!Array.isArray(controls[key])) return [key,await read(key,elements[0])];
    const values = await Promise.all(elements.map(element => read(key,element)));
    return [key,values.length && values.every(value => value !== undefined) ? values : undefined];
  }));
  const queryState = query == null || query.every(key => parameters.has(key) && parameters.getAll(key).every(Boolean))
    ? Array.from(parameters.entries()).sort(([left],[right]) => left.localeCompare(right)) : undefined;
  const fingerprint = sessionStorage.getItem('bt-access-context');
  const clearedCheckoutKey = checkoutOrderId && allowsFingerprint('bt-access-context',fingerprint)
    ? `bt-draft:${fingerprint}:payment:${checkoutOrderId}` : null;
  const sessionClean = Array.from({length:sessionStorage.length},(_,index) => sessionStorage.key(index))
    .every(key => {
      const value = sessionStorage.getItem(key);
      return allowsFingerprint(key,value) || (clearedCheckoutKey !== null && key === clearedCheckoutKey && value === 'null');
    });
  const storageClean = !!globalThis.caches && !!globalThis.indexedDB?.databases
    && (await caches.keys()).length === 0 && (await indexedDB.databases()).length === 0
    && localStorage.length === 0 && sessionClean;
  state.forgetRemoved(state.observer.takeRecords());
  const stillMounted = Object.entries(mounted).every(([key,elements]) => elements.every((element,index) =>
    !element || state.ids.get(element) === controlIds[key][index]));
  return {language:document.documentElement.lang,covered:covered && stillMounted,controlIds,storageClean,
    privateValues:{...Object.fromEntries(entries),query:queryState}};
}

export async function inspectVisible(evaluate, selector, text) {
  return evaluate(`(()=>{
    const e=document.querySelector(${JSON.stringify(selector)});
    if (!e || !e.textContent.includes(${JSON.stringify(text)})) return false;
    const r=e.getBoundingClientRect();
    if (!(r.width>0 && r.height>0)) return false;
    if (typeof e.checkVisibility==='function' && !e.checkVisibility({opacityProperty:true,visibilityProperty:true,contentVisibilityAuto:true})) return false;
    for (let node=e; node; node=node.parentElement || node.getRootNode?.().host) {
      const style=getComputedStyle(node);
      if (style.display==='none' || style.visibility==='hidden' || style.visibility==='collapse'
        || Number(style.opacity)===0 || style.contentVisibility==='hidden') return false;
    }
    return true;
  })()`);
}

async function hostCookies(send, origin) {
  const {cookies} = await send('Storage.getCookies');
  const host = new URL(origin).hostname;
  return cookies.filter(cookie => {
    const domain = cookie.domain.replace(/^\./, '');
    return host === domain || host.endsWith(`.${domain}`);
  });
}

export async function inspectPrivateState(send, evaluate, origin, phase, fingerprint) {
          if (!phase.privateSelectors?.length || !phase.storageKeys?.length) return false;
          const cookies = await hostCookies(send,origin);
          const requireLocale = ['en','ar'].includes(phase.publicLocale);
          if (phase.allowLocale || requireLocale) {
            const preferences = cookies.filter(cookie => cookie.name === 'bt-locale');
            if (preferences.length > 1 || (requireLocale && preferences.length !== 1)) return false;
            const [preference] = preferences;
            if (preference) {
              if (preference.domain !== new URL(origin).hostname || preference.path !== '/'
                || preference.httpOnly !== false || preference.sameSite !== 'Lax'
                || !['en','ar'].includes(preference.value)
                || (requireLocale && preference.value !== phase.publicLocale)) return false;
              cookies.splice(cookies.indexOf(preference),1);
            }
          }
          if (phase.activeSession) {
            const outgoing = phase.outgoingCookies;
            if (!Array.isArray(outgoing) || !outgoing.some(cookie => cookie.name === 'bt_refresh'
              && cookie.path === '/' && cookie.httpOnly === true && cookie.value) || cookies.length !== 1) return false;
            const [refresh] = cookies;
            if (refresh.name !== 'bt_refresh' || refresh.path !== '/' || refresh.httpOnly !== true
              || !refresh.value || outgoing.some(cookie => cookie.value === refresh.value)) return false;
          } else if (cookies.length) return false;
          return evaluate(`(async()=>{
            if(!globalThis.caches || !indexedDB.databases)return false;
            const query = new URLSearchParams(location.search);
            const expected = ${JSON.stringify(phase.activeSession ? fingerprint ?? null : null)};
            return ${JSON.stringify(phase.privateQueryKeys ?? [])}.every(key=>!query.has(key))
              && (await caches.keys()).length===0 && (await indexedDB.databases()).length===0
              && ${JSON.stringify(phase.privateSelectors)}.every(s=>!document.querySelector(s))
              && localStorage.length === 0
              && (sessionStorage.length === 0 || (sessionStorage.length === 1 && expected !== null
                && sessionStorage.getItem('bt-access-context') === expected))
              && ${JSON.stringify(phase.storageKeys)}.every(k=>sessionStorage.getItem(k)===null);
          })()`);
}
