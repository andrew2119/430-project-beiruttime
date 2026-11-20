import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Isolated installed browser, using its pipe transport with the sandbox enabled.
export async function open({browserPath, origin, cell}) {
  const profile = await mkdtemp(join(tmpdir(), 'bt-phone-'));
  const child = spawn(browserPath, ['--headless=new', '--remote-debugging-pipe',
    '--no-first-run', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--disable-default-apps', '--proxy-server=127.0.0.1:9',
    '--proxy-bypass-list=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank'],
  {stdio:['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
  let serial = 0, buffer = '', sessionId;
  const pending = new Map(), listeners = new Map();
  function rejectAll() { for (const p of pending.values()) p.reject(Error('browser-closed')); pending.clear(); }
  child.on('error', rejectAll); child.on('exit', rejectAll);
  child.stdio[4].on('data', chunk => {
    buffer += chunk.toString();
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const value = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      if (value.id) {
        const p = pending.get(value.id); pending.delete(value.id);
        if (p) value.error ? p.reject(Error('browser-command')) : p.resolve(value.result);
      } else for (const fn of listeners.get(value.method) ?? []) fn(value.params);
    }
  });
  function on(name, fn) { listeners.set(name, [...(listeners.get(name) ?? []), fn]); }
  async function send(method, params = {}, target = sessionId) {
    const id = ++serial;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => {pending.delete(id); reject(Error('browser-deadline'));}, 10000);
        pending.set(id, {resolve, reject});
        child.stdio[3].write(JSON.stringify({id, method, params, ...(target ? {sessionId:target} : {})}) + '\0');
      });
    } finally { clearTimeout(timer); }
  }
  async function close() {
    child.kill('SIGKILL');
    if (child.exitCode === null && child.signalCode === null) await new Promise(resolve => child.once('exit', resolve));
    rejectAll(); await rm(profile, {recursive:true, force:true});
  }
  try {
    const {targetId} = await send('Target.createTarget', {url:'about:blank'});
    sessionId = (await send('Target.attachToTarget', {targetId, flatten:true})).sessionId;
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    await send('Network.setCacheDisabled', {cacheDisabled:true});
    await send('Network.setBypassServiceWorker', {bypass:true});
    await send('Fetch.enable', {patterns:[{urlPattern:'*'}]});
    on('Fetch.requestPaused', p => {
      const url = new URL(p.request.url);
      const allowed = url.origin === origin || ['data:', 'blob:', 'about:'].includes(url.protocol);
      void send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed
        ? {requestId:p.requestId} : {requestId:p.requestId, errorReason:'BlockedByClient'}).catch(()=>{});
    });
    await send('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:1, mobile:true});
    await send('Emulation.setSafeAreaInsets', {insets:{top:24,right:0,bottom:24,left:0}});
    await send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:5});
    await send('Emulation.setLocaleOverride', {locale:cell.language});
    await send('Network.setExtraHTTPHeaders', {headers:{'Accept-Language':cell.language}});
    await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme', value:cell.theme}]});
    const responses = new Map(), requests = new Map(), completed = [];
    let sequence = 0;
    on('Network.requestWillBeSent', p => {
      let requestBody;
      try { requestBody = JSON.parse(p.request.postData); } catch { /* Only JSON mutations can establish correlation. */ }
      requests.set(p.requestId, {sequence:++sequence,method:p.request.method,requestBody});
    });
    on('Network.responseReceived', p => responses.set(p.requestId, p.response));
    on('Network.loadingFinished', p => {
      const response = responses.get(p.requestId); responses.delete(p.requestId);
      const request = requests.get(p.requestId); requests.delete(p.requestId);
      if (!request || !response || new URL(response.url).origin !== origin || !response.mimeType.includes('json')) return;
      const entry = {...request,path:new URL(response.url).pathname, status:response.status,
        cached:!!(response.fromDiskCache || response.fromServiceWorker || response.fromPrefetchCache)};
      entry.body = send('Network.getResponseBody', {requestId:p.requestId}).then(v =>
        JSON.parse(v.base64Encoded ? Buffer.from(v.body, 'base64').toString() : v.body)).catch(()=>null);
      completed.push(entry);
    });
    async function evaluate(expression) {
      const value = await send('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true});
      if (value.exceptionDetails) throw Error('page-evaluation');
      return value.result.value;
    }
    return {
      close,
      async reset() {
        completed.length = 0;
        await send('Network.emulateNetworkConditions', {offline:false, latency:0, downloadThroughput:-1, uploadThroughput:-1});
        await send('Network.clearBrowserCookies');
        await send('Storage.clearDataForOrigin', {origin, storageTypes:'all'});
      },
      async step(step) {
        if (step.action === 'navigate') {
          const url = new URL(step.path, origin);
          if (url.origin !== origin) throw Error('local-route-required');
          await send('Page.navigate', {url:url.href}); return;
        }
        if (step.action === 'offline') {
          await send('Network.emulateNetworkConditions', {offline:step.enabled, latency:0, downloadThroughput:-1, uploadThroughput:-1}); return;
        }
        if (step.action === 'reload') { await send('Page.reload'); return; }
        if (step.action === 'media') {
          await send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme',value:cell.theme},
            {name:'prefers-reduced-motion',value:step.reducedMotion ? 'reduce':'no-preference'}]}); return;
        }
        if (step.action === 'zoom') { await send('Emulation.setPageScaleFactor', {pageScaleFactor:step.value}); return; }
        const selector = JSON.stringify(step.selector);
        if (step.action === 'click') {
          const point = await evaluate(`(()=>{const e=document.querySelector(${selector}); if(!e || e.disabled)return null; e.scrollIntoView(); const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
          if (!point) throw Error('control-missing');
          await send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[point]});
          await send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]}); return;
        }
        if (step.action === 'fill') {
          if (!await evaluate(`(()=>{const e=document.querySelector(${selector});if(!e)return false;e.focus();return true;})()`)) throw Error('field-missing');
          await send('Input.insertText', {text:step.value}); return;
        }
        if (step.action === 'key') {
          await send('Input.dispatchKeyEvent', {type:'keyDown', key:step.key, code:step.key});
          await send('Input.dispatchKeyEvent', {type:'keyUp', key:step.key, code:step.key}); return;
        }
        throw Error('step-capability-missing');
      },
      async visible(selector, text) {
        return inspectVisible(evaluate, selector, text);
      },
      async inspect(name, phase) {
        if (name === 'keyboard') return evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(phase.focusSelector)});return !!e && document.activeElement===e;})()`);
        if (name === 'motion') return evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches");
        if (name === 'zoom') return evaluate('visualViewport.scale >= 2');
        if (name === 'purged') {
          return inspectPrivateState(send, evaluate, origin, phase);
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
      async receipt(path, since) {
        const entries = completed.filter(r => r.sequence > since && r.path === path);
        const entry = entries.at(-1);
        return entry ? {...entry, body:await entry.body} : null;
      },
      mark() { return sequence; },
    };
  } catch (error) { await close(); throw error; }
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

export async function inspectPrivateState(send, evaluate, origin, phase) {
          if (!phase.privateSelectors?.length || !phase.storageKeys?.length) return false;
          const {cookies} = await send('Storage.getCookies');
          const host = new URL(origin).hostname;
          if (cookies.some(cookie => {
            const domain = cookie.domain.replace(/^\./, '');
            return host === domain || host.endsWith(`.${domain}`);
          })) return false;
          return evaluate(`(async()=>{
            if(!globalThis.caches || !indexedDB.databases)return false;
            return (await caches.keys()).length===0 && (await indexedDB.databases()).length===0
              && ${JSON.stringify(phase.privateSelectors)}.every(s=>!document.querySelector(s))
              && ${JSON.stringify(phase.storageKeys)}.every(k=>localStorage.getItem(k)===null && sessionStorage.getItem(k)===null);
          })()`);
}
