// Shoot the screenshot gallery of a plan against the running stack, in headless Chrome.
// Usage: node .github/ci/gallery.mjs <plan.json> <gallery-dir>
//
// The plan (gallery_plan.py) names the routes, languages and themes. Every route is shot at
// desktop 1440x900 and phone 390x844 at pixel ratio 3, in every language and theme, each shot
// in its own fresh browser context. A long page is shot as several frames down its scrolling
// box, at most eight. Pictures are named <route>--<size>-<language>-<theme>-f<frame>.png, and
// index.json lists every shot, its frames and its result.
//
// A shot fails, with its route named, when the page is blank, shows the error or not-found
// screen, answers an HTTP error, lands on another address, or is in the wrong language, theme,
// size or pointer; every frame must also pass the screenshot check the browser stage uses. The
// frames of a failed shot are kept, so the gallery shows what went wrong.
// Each Chrome gets a throwaway profile, --use-mock-keychain and --password-store=basic.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inflateSync} from 'node:zlib';
import {validateScreenshot} from '../../scripts/native-browser.mjs';

const root = resolve(fileURLToPath(import.meta.url), '../../..');
const origin = 'http://localhost:3000';
const browserPath = process.env.BT_BROWSER || '/opt/google/chrome/chrome';
// The desktop size is a mouse user: the hosted machine has no mouse of its own, so its Chrome is
// launched reporting a fine pointer and hover (pointer type 4, hover type 2).
const MOUSE_SETTINGS = '--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2';
const sizes = {
  desktop: {width: 1440, height: 900, dpr: 1, mobile: false, touch: false, pointer: 'fine'},
  phone: {width: 390, height: 844, dpr: 3, mobile: true, touch: true},
};
const RTL = new Set(['ar', 'fa', 'he', 'ur']);
const ARABIC_SCRIPT = new Set(['ar', 'fa', 'ur']);
const MAX_FRAMES = 8;
const SHOT_SECONDS = 120;
const WORKERS = Math.max(1, Math.min(8, Number(process.env.BT_GALLERY_WORKERS) || 4));
const LONG_LIVED = new Set(['EventSource', 'WebSocket']);
const pause = ms => new Promise(done => setTimeout(done, ms));
const clip = (text, length = 200) => String(text).replace(/\s+/g, ' ').trim().slice(0, length);

// One headless Chrome over its debugging pipe, with a throwaway profile.
async function openBrowser(mouse) {
  const profile = await mkdtemp(join(tmpdir(), 'bt-gallery-profile-'));
  const child = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
    '--use-mock-keychain', '--password-store=basic', '--hide-scrollbars', '--mute-audio',
    '--remote-debugging-pipe', `--user-data-dir=${profile}`, ...(mouse ? [MOUSE_SETTINGS] : []), 'about:blank'],
  {stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe']});
  const pending = new Map(), listeners = new Set(), log = [];
  let sequence = 0, buffer = '', alive = true;
  const fail = reason => {
    alive = false;
    for (const item of pending.values()) {clearTimeout(item.timer); item.reject(new Error(`${reason} during ${item.method}`));}
    pending.clear();
  };
  const exited = new Promise(done => {
    child.once('exit', (code, signal) => {fail(`Chrome exited (${signal ?? code})`); done();});
    child.once('error', error => {fail(`Chrome did not start (${error.code ?? error.message})`); done();});
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {log.push(...chunk.split('\n').filter(Boolean)); log.splice(0, Math.max(0, log.length - 20));});
  child.stdio[3].on('error', () => {});
  child.stdio[4].setEncoding('utf8');
  child.stdio[4].on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (message.id === undefined) {
        for (const listener of listeners) listener(message);
        continue;
      }
      const item = pending.get(message.id);
      if (!item) continue;
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.error) item.reject(new Error(`${item.method}: ${clip(message.error.message, 120)}`));
      else item.resolve(message.result);
    }
  });
  function call(method, params = {}, sessionId = undefined, ms = 30000) {
    if (!alive) return Promise.reject(new Error(`Chrome is gone, so ${method} could not run`));
    const id = ++sequence;
    return new Promise((done, reject) => {
      const timer = setTimeout(() => {pending.delete(id); reject(new Error(`${method} timed out after ${ms / 1000}s`));}, ms);
      pending.set(id, {method, timer, resolve: done, reject});
      child.stdio[3].write(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}) + '\0');
    });
  }
  async function close() {
    if (alive) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(timer);
    // Chrome's helper processes can still write into the profile for a moment after it exits.
    await rm(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
  }
  try {
    await call('Browser.getVersion', {}, undefined, 20000);
  } catch (error) {
    await close();
    throw new Error(`${error.message}${log.length ? `; Chrome said: ${clip(log.slice(-3).join(' | '), 300)}` : ''}`);
  }
  return {call, close, listeners, mouse, alive: () => alive};
}

async function evaluate(send, fn, ...args) {
  const result = await send('Runtime.evaluate', {expression: `(${fn})(...${JSON.stringify(args)})`,
    awaitPromise: true, returnByValue: true});
  if (result.exceptionDetails) {
    throw new Error(`page script failed: ${clip(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)}`);
  }
  return result.result.value;
}

async function until(check, ms, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= end) return false;
    await pause(step);
  }
}

// What the page shows once it settled; read in the page.
function pageState() {
  const d = document.documentElement, main = document.getElementById('main-content');
  const text = document.body?.innerText ?? '';
  return {
    lang: d.lang, dir: d.dir, theme: d.dataset.theme ?? null, width: innerWidth, height: innerHeight,
    dpr: devicePixelRatio, path: location.pathname, search: location.search, main: !!main,
    mainText: (main?.innerText ?? '').trim().length,
    mainMedia: main ? main.querySelectorAll('img,svg,canvas,video,picture').length : 0,
    letters: (text.match(/\p{L}/gu) ?? []).length, arabic: (text.match(/\p{Script=Arabic}/gu) ?? []).length,
    stateHeadings: main ? [...main.querySelectorAll('.bt-state .bt-heading')].map(h => h.textContent.trim()) : [],
    mouse: matchMedia('(pointer: fine)').matches && matchMedia('(hover: hover)').matches,
    skip: document.querySelector('.bt-shell-skip')?.textContent?.trim() ?? null,
  };
}

// Finish every animation that ends and hold the rest at their start, then hide the caret.
function holdStill() {
  for (const animation of document.getAnimations()) {
    try {
      const timing = animation.effect?.getComputedTiming?.();
      if (timing && Number.isFinite(timing.endTime)) animation.finish();
      else {animation.pause(); animation.currentTime = 0;}
    } catch {}
  }
  document.documentElement.style.caretColor = 'transparent';
  return document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
}

// The app shell scrolls inside its own box: mark the box with the most to scroll and count frames.
function markScroller(most) {
  const page = document.scrollingElement;
  const boxes = [...document.querySelectorAll('*')].filter(e => e.clientHeight > 0 && e.scrollHeight > e.clientHeight + 4
    && /(auto|scroll)/.test(getComputedStyle(e).overflowY));
  if (page && page.scrollHeight > innerHeight + 4) boxes.push(page);
  const view = box => box === page ? innerHeight : box.clientHeight;
  const large = boxes.filter(box => view(box) >= innerHeight / 2);
  const box = (large.length ? large : boxes).sort((a, b) => (b.scrollHeight - view(b)) - (a.scrollHeight - view(a)))[0];
  if (!box) return {frames: 1, step: 0};
  box.setAttribute('data-gallery-scroller', box === page ? 'page' : 'box');
  box.style.scrollBehavior = 'auto';
  const step = Math.max(1, Math.round(view(box) * 0.9));
  return {frames: Math.min(most, 1 + Math.ceil((box.scrollHeight - view(box)) / step)), step};
}

function scrollTo(top) {
  const box = document.querySelector('[data-gallery-scroller]');
  if (box?.getAttribute('data-gallery-scroller') === 'page') window.scrollTo({top, behavior: 'instant'});
  else if (box) box.scrollTop = top;
  return true;
}

// True when every pixel of the picture is the same colour. The picture passed validateScreenshot,
// so it is 8-bit RGB or RGBA, not interlaced, with the cell's geometry.
function blankPicture(bytes) {
  let offset = 8, width = 0, height = 0, channels = 0;
  const data = [];
  while (offset < bytes.length) {
    const size = bytes.readUInt32BE(offset), type = bytes.toString('ascii', offset + 4, offset + 8);
    if (type === 'IHDR') {
      width = bytes.readUInt32BE(offset + 8); height = bytes.readUInt32BE(offset + 12);
      channels = bytes[offset + 17] === 6 ? 4 : 3;
    }
    if (type === 'IDAT') data.push(bytes.subarray(offset + 8, offset + 8 + size));
    offset += 12 + size;
  }
  const stride = width * channels, raw = inflateSync(Buffer.concat(data));
  let previous = Buffer.alloc(stride), first = null;
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)], line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    const current = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? current[i - channels] : 0, b = previous[i], c = i >= channels ? previous[i - channels] : 0;
      let value = line[i];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      current[i] = value & 0xff;
    }
    first ??= current.subarray(0, channels);
    for (let i = 0; i < stride; i += channels) if (current.compare(first, 0, channels, i, i + channels) !== 0) return false;
    previous = current;
  }
  return true;
}

function address(locale, path) {
  if (path === '/') return new URL(`/${locale}`, origin);
  if (path.startsWith('/?')) return new URL(`/${locale}${path.slice(1)}`, origin);
  return new URL(`/${locale}${path}`, origin);
}

const canonical = path => path.length > 1 ? path.replace(/\/+$/, '') : path;

function judge(state, shot, cell, texts) {
  const problems = [];
  const own = texts[cell.locale] ?? {};
  const others = Object.entries(texts).filter(([locale]) => locale !== cell.locale).map(([, value]) => value);
  if (!state.main) problems.push('the app shell did not render (no #main-content)');
  else if (state.mainText === 0 && state.mainMedia === 0) problems.push('blank page: the main content has no text or picture');
  const all = Object.values(texts);
  const error = state.stateHeadings.find(title => all.some(t => t.errorTitle && t.errorTitle === title));
  if (error) problems.push(`the page shows the error screen ("${clip(error, 80)}")`);
  const missing = state.stateHeadings.find(title => all.some(t => t.notFound && t.notFound === title));
  if (missing) problems.push(`page not found ("${clip(missing, 80)}")`);
  const wanted = new URL(shot.url);
  // The bare language address has no page of its own: Watches is the front, so "/" may land there.
  const landings = [canonical(wanted.pathname), ...(shot.path === '/' ? [`/${cell.locale}/watches`] : [])];
  if (!landings.includes(canonical(state.path)) || state.search !== wanted.search) {
    problems.push(`landed on ${clip(state.path + state.search, 160)} instead of ${wanted.pathname}${wanted.search}`);
  }
  if (state.lang !== cell.locale) problems.push(`wrong language: the page says lang="${clip(state.lang, 20)}"`);
  const direction = RTL.has(cell.locale) ? 'rtl' : 'ltr';
  if (state.dir !== direction) problems.push(`wrong direction: dir="${clip(state.dir, 10)}", expected ${direction}`);
  if (state.skip !== null && state.skip !== own.skip && others.some(t => t.skip === state.skip)) {
    problems.push(`wrong language: the shell reads "${clip(state.skip, 60)}"`);
  }
  if (state.letters >= 40) {
    const share = state.arabic / state.letters;
    if (ARABIC_SCRIPT.has(cell.locale) && share < 0.2) problems.push(`wrong language: only ${Math.round(share * 100)}% of the text is in Arabic script`);
    if (!ARABIC_SCRIPT.has(cell.locale) && share > 0.5) problems.push(`wrong language: ${Math.round(share * 100)}% of the text is in Arabic script`);
  }
  if (state.theme !== cell.theme) problems.push(`wrong theme: data-theme="${clip(state.theme, 20)}"`);
  if (state.width !== cell.width || state.dpr !== cell.dpr) problems.push(`wrong size: ${state.width}px wide at pixel ratio ${state.dpr}`);
  if (state.mouse !== (cell.pointer === 'fine')) problems.push(`wrong device: the ${cell.size} page ${state.mouse ? 'sees a mouse' : 'sees no mouse'}`);
  return problems;
}

async function shoot(chrome, cell, route, folder, texts) {
  const url = address(cell.locale, route.path);
  const shot = {route: route.name, path: route.path, size: cell.size, locale: cell.locale, theme: cell.theme,
    url: url.href, ok: false, problems: [], status: null, landed: null, frames: [], page_errors: [], console_errors: [], network_settled: true};
  if (url.origin !== origin) {shot.problems.push('the route leaves the app'); return shot;}
  const started = Date.now();
  const {browserContextId} = await chrome.call('Target.createBrowserContext', {disposeOnDetach: true});
  let sessionId = null;
  const inflight = new Map();
  let quietSince = Date.now(), mainFrame = null;
  const listener = message => {
    if (message.sessionId !== sessionId) return;
    const {method, params} = message;
    if (method === 'Network.requestWillBeSent' && !LONG_LIVED.has(params.type)) {inflight.set(params.requestId, true);}
    else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      if (inflight.delete(params.requestId) && inflight.size === 0) quietSince = Date.now();
    } else if (method === 'Network.responseReceived' && params.type === 'Document' && params.frameId === mainFrame) {
      shot.status = params.response.status;
    } else if (method === 'Runtime.exceptionThrown' && shot.page_errors.length < 3) {
      shot.page_errors.push(clip(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? 'error', 300));
    } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error' && shot.console_errors.length < 3) {
      shot.console_errors.push(clip((params.args ?? []).map(arg => arg.value ?? arg.description ?? '').join(' ') || 'console.error', 300));
    } else if (method === 'Log.entryAdded' && params.entry?.level === 'error' && shot.console_errors.length < 3) {
      // The browser's own error lines, such as a request the server refused ("Failed to load resource").
      shot.console_errors.push(clip(`${params.entry.text}${params.entry.url ? ` (${params.entry.url})` : ''}`, 300));
    } else if (method === 'Page.javascriptDialogOpening') {
      shot.page_errors.length < 3 && shot.page_errors.push(`a ${params.type} dialog opened: ${clip(params.message, 120)}`);
      chrome.call('Page.handleJavaScriptDialog', {accept: false}, sessionId).catch(() => {});
    }
  };
  chrome.listeners.add(listener);
  try {
    await chrome.call('Browser.setDownloadBehavior', {behavior: 'deny', browserContextId});
    const {targetId} = await chrome.call('Target.createTarget', {url: 'about:blank', browserContextId});
    // A page's main frame has the page's own id, known before the document's response can arrive.
    mainFrame = targetId;
    ({sessionId} = await chrome.call('Target.attachToTarget', {targetId, flatten: true}));
    const send = (method, params, ms) => chrome.call(method, params, sessionId, ms);
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('Log.enable');
    await send('Network.setExtraHTTPHeaders', {headers: {'Accept-Language': cell.locale}});
    for (const [name, value] of [['bt-theme', cell.theme], ['bt-locale', cell.locale]]) {
      await send('Network.setCookie', {name, value, url: origin, path: '/', sameSite: 'Lax'});
    }
    await send('Emulation.setDeviceMetricsOverride', {width: cell.width, height: cell.height, deviceScaleFactor: cell.dpr, mobile: cell.mobile});
    // Only a touch cell sets touch: sending "touch off" is not needed for a mouse cell.
    if (cell.touch) await send('Emulation.setTouchEmulationEnabled', {enabled: true});
    await send('Emulation.setLocaleOverride', {locale: cell.locale});
    await send('Emulation.setTimezoneOverride', {timezoneId: 'Asia/Beirut'});
    await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'},
      ...(['light', 'dark'].includes(cell.theme) ? [{name: 'prefers-color-scheme', value: cell.theme}] : [])]});
    const navigation = await send('Page.navigate', {url: url.href});
    if (navigation.errorText) {shot.problems.push(`the page did not load (${clip(navigation.errorText, 80)})`); return shot;}
    const loaded = await until(() => evaluate(send, () => document.readyState === 'complete').catch(() => false), 30000);
    if (!loaded) {shot.problems.push('the page did not finish loading within 30s'); return shot;}
    await until(() => evaluate(send, () => !!document.getElementById('main-content')).catch(() => false), 10000);
    shot.network_settled = await until(() => inflight.size === 0 && Date.now() - quietSince >= 500, 15000, 50);
    await evaluate(send, holdStill);
    const state = await evaluate(send, pageState);
    shot.landed = state.path + state.search;
    shot.problems.push(...judge(state, shot, cell, texts));
    if (shot.status !== null && shot.status >= 400) shot.problems.push(`the server answered ${shot.status}`);
    for (const error of shot.page_errors) shot.problems.push(`page error: ${error}`);
    for (const error of shot.console_errors) shot.problems.push(`console error: ${error}`);
    const {frames, step} = await evaluate(send, markScroller, MAX_FRAMES);
    for (let index = 0; index < frames; index++) {
      if (index > 0) {
        await evaluate(send, scrollTo, index * step);
        await until(() => inflight.size === 0 && Date.now() - quietSince >= 250, 3000, 50);
        await evaluate(send, holdStill);
      }
      const file = `${route.name}--${cell.size}-${cell.locale}-${cell.theme}-f${index + 1}.png`;
      const path = join(folder, file);
      const picture = await send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false}, 60000);
      const bytes = Buffer.from(picture.data, 'base64');
      await writeFile(path, bytes);
      const frame = {file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
      shot.frames.push(frame);
      try {
        await validateScreenshot(path, cell);
        if (index === 0 && blankPicture(bytes)) shot.problems.push('blank picture: every pixel is the same colour');
      } catch (error) {
        shot.problems.push(`frame ${index + 1}: ${error.message}`);
      }
    }
    return shot;
  } finally {
    chrome.listeners.delete(listener);
    await chrome.call('Target.disposeBrowserContext', {browserContextId}, undefined, 15000).catch(() => {});
    shot.ok = shot.problems.length === 0 && shot.frames.length > 0;
    shot.seconds = Math.round((Date.now() - started) / 100) / 10;
  }
}

function failedShot(cell, route, problem) {
  return {route: route.name, path: route.path, size: cell.size, locale: cell.locale, theme: cell.theme,
    url: address(cell.locale, route.path).href, ok: false, problems: [clip(problem, 300)], status: null,
    landed: null, frames: [], page_errors: [], console_errors: [], network_settled: false, seconds: 0};
}

// One shot with a deadline: a hung page fails its own shot, not the run. A hung shot also
// closes its Chrome, so the next shot starts on a fresh one.
async function bounded(chrome, cell, route, folder, texts) {
  let timer;
  const deadline = new Promise((_, reject) => {timer = setTimeout(() => reject(new Error(`the shot took longer than ${SHOT_SECONDS}s`)), SHOT_SECONDS * 1000);});
  try {
    return await Promise.race([shoot(chrome, cell, route, folder, texts), deadline]);
  } catch (error) {
    if (/took longer/.test(error.message)) await chrome.close().catch(() => {});
    return failedShot(cell, route, error.message);
  } finally {
    clearTimeout(timer);
  }
}

async function worker(queue, plan, folder, texts, results) {
  let chrome = null;
  try {
    for (let cell = queue.shift(); cell; cell = queue.shift()) {
      for (const route of plan.routes) {
        if (!chrome?.alive() || chrome.mouse !== (cell.pointer === 'fine')) {
          await chrome?.close().catch(() => {});
          chrome = null;
          try {
            chrome = await openBrowser(cell.pointer === 'fine');
          } catch (error) {
            results.push(failedShot(cell, route, error.message));
            console.log(`FAIL ${route.name} ${cell.size} ${cell.locale} ${cell.theme}: ${error.message}`);
            continue;
          }
        }
        const shot = await bounded(chrome, cell, route, folder, texts);
        results.push(shot);
        const where = `${shot.route} ${shot.size} ${shot.locale} ${shot.theme}`;
        console.log(shot.ok ? `PASS ${where} (${shot.frames.length} frames, ${shot.seconds}s)` : `FAIL ${where}: ${shot.problems.join('; ')}`);
      }
    }
  } finally {
    await chrome?.close().catch(() => {});
  }
}

async function summarize(index) {
  const target = process.env.GITHUB_STEP_SUMMARY;
  const lines = [`## Screenshot gallery`, '',
    `${index.summary.passed} of ${index.summary.shots} shots passed (${index.summary.frames} pictures, ${index.summary.seconds}s), ` +
    `${index.routes.length} routes x ${index.locales.length} languages x ${index.themes.length} themes x 2 sizes.`, ''];
  const failed = index.shots.filter(shot => !shot.ok);
  if (failed.length) {
    lines.push('| Route | Size | Language | Theme | Problem |', '| --- | --- | --- | --- | --- |');
    for (const shot of failed) {
      lines.push(`| \`${shot.route}\` | ${shot.size} | ${shot.locale} | ${shot.theme} | ${shot.problems.join('; ').replace(/[|\n]/g, ' ')} |`);
    }
  }
  if (target) await appendFile(target, lines.join('\n') + '\n');
}

const [planPath, folderArg] = process.argv.slice(2);
if (!planPath || !folderArg) throw new Error('Usage: node .github/ci/gallery.mjs <plan.json> <gallery-dir>');
const plan = JSON.parse(await readFile(planPath, 'utf8'));
if (plan.schema_version !== 2 || !plan.routes?.length || !plan.locales?.length || !plan.themes?.length) throw new Error('Invalid gallery plan');
const folder = resolve(folderArg);
await mkdir(folder, {recursive: true});
// What each language's error and not-found screens and skip link read, from the app's own copy.
const shellCopy = await readFile(join(root, 'web/shell/foundation/copy.ts'), 'utf8').catch(() => '');
const texts = {};
for (const locale of plan.locales) {
  const messages = await readFile(join(root, 'packages/i18n/messages', `${locale}.json`), 'utf8')
    .then(JSON.parse).catch(() => ({}));
  const skip = shellCopy.match(new RegExp(`^\\s*${locale}:\\{[^\\n]*?\\bskip:'([^']*)'`, 'm'))?.[1];
  texts[locale] = {errorTitle: messages.errorTitle, notFound: messages.notFound, skip};
  if (!messages.errorTitle || !messages.notFound || !skip) console.log(`Note: some ${locale} copy is missing, so fewer checks apply.`);
}
const cells = Object.entries(sizes).flatMap(([size, metrics]) => plan.locales.flatMap(locale =>
  plan.themes.map(theme => ({size, ...metrics, locale, theme}))));
const started = Date.now();
const results = [];
const queue = [...cells];
await Promise.all(Array.from({length: Math.min(WORKERS, cells.length)}, () => worker(queue, plan, folder, texts, results)));
// The index lists shots route by route, then by size, language and theme.
const order = shot => [plan.routes.findIndex(route => route.name === shot.route), Object.keys(sizes).indexOf(shot.size),
  plan.locales.indexOf(shot.locale), plan.themes.indexOf(shot.theme)];
results.sort((a, b) => {
  const x = order(a), y = order(b);
  const at = x.findIndex((value, i) => value !== y[i]);
  return at < 0 ? 0 : x[at] - y[at];
});
const expected = cells.length * plan.routes.length;
const passed = results.filter(shot => shot.ok).length;
const problems = results.length === expected ? [] : [`expected ${expected} shots, got ${results.length}`];
const index = {
  schema_version: 2, ok: problems.length === 0 && passed === expected, problems,
  commit: process.env.GITHUB_SHA ?? null, pull_request: process.env.BT_PULL_REQUEST ?? null, origin,
  sizes, locales: plan.locales, themes: plan.themes, routes: plan.routes,
  summary: {shots: results.length, passed, failed: results.length - passed,
    frames: results.reduce((sum, shot) => sum + shot.frames.length, 0), seconds: Math.round((Date.now() - started) / 1000)},
  shots: results,
  // gallery.py adds the browser specs' results when the plan has specs.
  specs: null,
};
await writeFile(join(folder, 'index.json'), JSON.stringify(index, null, 2) + '\n');
await summarize(index);
console.log(`${passed} of ${expected} shots passed; ${index.summary.frames} pictures in ${index.summary.seconds}s.`);
process.exit(index.ok ? 0 : 1);
