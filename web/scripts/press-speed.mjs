/** The press walk: every row of scripts/press-rows.mjs against every column.
 *
 * Runs against a production build of the site in front of its services, the native
 * stack (scripts/native-stack.py) with the demo listings the catalog fixtures load,
 * started by the heavy suite before this runs. In headless Chromium, as a guest, for
 * every row it makes the same three presses a person makes:
 *
 *   1. first visit    - from a fresh load of the row's `from` page, the pointer rests on
 *                       the link (REST_MS), then presses it;
 *   2. revisit        - back to where they came from, then the same press again;
 *   3. six minutes on - back again, the page clock moved on six minutes so every keep
 *                       window of the browser, the router and the held answers has run
 *                       out, then the same press a third time.
 *
 * Every request is held back DELAY_MS, as on a real connection, so "nothing was waited
 * for" is unmistakable. Each drawn frame after a press records whether a loading frame
 * or the row's content is on screen; the browser's own resource timings say which
 * answers arrived between the press and the content. The verdicts are computed in
 * scripts/press-verdict.mjs.
 *
 * A row opened by its address has no press: it is loaded twice, the second load is
 * judged for refresh and frames, and the three press columns read "n/a".
 *
 * Usage: node scripts/press-speed.mjs [--origin <url>] [--seller <id>] [--only <row id or area>]...
 *          [--phone] [--runs <n>] [--out <dir>]
 *   --origin  the running site (default http://127.0.0.1:3000).
 *   --seller  the seller whose profile the seller row opens; without it that row is not measured.
 *   --runs    walks the rows this many times (default 1); every run's times go into the
 *             comparison packet that scripts/press-compare.mjs reads.
 * Writes readings.json, table.md and packet.json (with -phone for --phone) under --out,
 * by default web/test-results/press/.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { METHODS, ROWS, WAIT_SELECTOR } from './press-rows.mjs';
import { JUMP, reading, selectAttemptPresses, verdict } from './press-verdict.mjs';

/** Added to every request, each way of a real connection folded into one hold. */
export const DELAY_MS = 150;
/** How long the pointer rests on a link before the press. */
export const REST_MS = 400;
/** How long a page is watched after its content shows, for a late jump or a drop back. */
const WATCH_MS = 1200;
const SIX_MINUTES = 6 * 60_000;
/** The longest one row may take. */
const ROW_LIMIT_MS = 240_000;
/** The presses of a row, in order, and the timings each puts in the comparison packet. */
export const PRESSES = ['first', 'again', 'later'];
export const TIMINGS = { content: 'ms', change: 'change' };

const cwd = fileURLToPath(new URL('../', import.meta.url));

function value(argv, at, message) {
  const given = argv[at];
  if (typeof given !== 'string' || given === '' || given.startsWith('--')) throw Error(message);
  return given;
}

export function options(argv) {
  const picked = { origin: 'http://127.0.0.1:3000', seller: null, only: [], phone: false, runs: 1, out: resolve(cwd, 'test-results/press') };
  for (let at = 0; at < argv.length; at++) {
    const flag = argv[at];
    if (flag === '--origin') picked.origin = new URL(value(argv, ++at, '--origin needs an address')).origin;
    else if (flag === '--seller') picked.seller = value(argv, ++at, '--seller needs a seller id');
    else if (flag === '--only') picked.only.push(value(argv, ++at, '--only needs a row id or an area'));
    else if (flag === '--phone') picked.phone = true;
    else if (flag === '--out') picked.out = resolve(value(argv, ++at, '--out needs a folder'));
    else if (flag === '--runs') {
      picked.runs = Number(value(argv, ++at, '--runs needs a whole number'));
      if (!Number.isInteger(picked.runs) || picked.runs < 1) throw Error('--runs needs a whole number above 0');
    } else throw Error(`Unknown argument ${flag}`);
  }
  for (const name of picked.only) {
    if (!ROWS.some(row => row.id === name || row.area === name)) throw Error(`--only ${name} matches no row or area; areas are: ${[...new Set(ROWS.map(row => row.area))].join(', ')}`);
  }
  return picked;
}

/** The comparison packet of a walk: one sample per row, screen, press and timing, each
 *  holding that timing from every run. scripts/press-compare.mjs compares two of them. */
export function packet(revision, context, runs) {
  const samples = new Map();
  for (const results of runs) {
    for (const result of results) {
      for (const press of PRESSES) {
        const taken = result[press];
        if (!taken || taken.missing) continue;
        for (const [metric, field] of Object.entries(TIMINGS)) {
          const key = `${result.row.id} ${context.screen} ${press} ${metric}`;
          if (!samples.has(key)) samples.set(key, { page: result.row.id, screen: context.screen, press, metric, values: [] });
          samples.get(key).values.push(taken[field]);
        }
      }
    }
  }
  return { schema: 1, revision, context, samples: [...samples.values()] };
}

/** Runs in every document: what each frame after a press shows, on the browser's own
 *  timeline. The page clock is one the walk can move on, and it replaces `performance`
 *  whole, so stamps come from the real `performance` when this runs before it is
 *  replaced, or from the document timeline, which no clock touches; requests and layout
 *  moves come from observers, which stay on the real timeline. */
function sampler([waitSelector, armed]) {
  if (window.__press) return;
  const press = (window.__press = { run: null, shifts: [], answers: [], pages: [], document: null });
  const real = performance instanceof Performance ? performance : null;
  const clock = () => (real ? real.now() : document.timeline.currentTime ?? 0);
  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const result = originalFetch.apply(this, args);
    let entry = null;
    try {
      const [input, init] = args;
      const request = input instanceof Request ? input : null;
      const url = new URL(request?.url ?? String(input), location.href);
      const headers = new Headers(init?.headers ?? request?.headers);
      // The router's own page request, never one it makes ahead of a press.
      if (url.searchParams.has('_rsc') && !headers.has('next-router-prefetch') && !headers.has('next-router-segment-prefetch')) {
        entry = { path: url.pathname, sent: clock(), answered: null, done: null };
        press.pages.push(entry);
      }
    } catch { entry = null; }
    if (entry) {
      void result.then(() => { entry.answered = clock(); }, () => { entry.answered = clock(); entry.done = entry.answered; });
    }
    return result;
  };
  if (armed) press.run = { path: armed[0], content: armed[1], pressed: 0, shown: null, frames: [], armedAnswers: 0, armedPages: 0 };
  // A press that loads a whole new document hands its run and the moment of the press to
  // the next document through the tab's session store, so its time still runs from the press.
  const epoch = () => (real ? real.timeOrigin + real.now() : Date.now());
  const HANDOVER = '__press_handover';
  if (window.top === window) {
    try {
      const left = JSON.parse(sessionStorage.getItem(HANDOVER) ?? 'null');
      sessionStorage.removeItem(HANDOVER);
      if (left?.pressed && epoch() - left.pressed < 30_000) press.run = { path: left.path, content: left.content, pressed: clock() - (epoch() - left.pressed), shown: null, frames: [], fullLoad: true, armedAnswers: 0, armedPages: 0 };
    } catch { /* no session store here */ }
  }
  const handOver = run => {
    try {
      if (run) sessionStorage.setItem(HANDOVER, JSON.stringify({ path: run.path, content: run.content, pressed: run.pressed === null ? null : epoch() - (clock() - run.pressed) }));
      else sessionStorage.removeItem(HANDOVER);
    } catch { /* no session store here */ }
  };
  const onScreen = el => {
    const box = el.getBoundingClientRect();
    if (box.width < 2 || box.height < 2 || box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth) return false;
    return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };
  // The page region and any window open over it; the shell's own placeholders never count.
  const regions = () => [document.querySelector('main') ?? document.body, ...document.querySelectorAll('[role="dialog"]')];
  const waiting = () => {
    for (const region of regions()) {
      for (const el of region.querySelectorAll(waitSelector)) if (onScreen(el)) return el.className.toString().split(/\s+/).find(name => /skel|shimmer|wait|loading|placeholder|shape/i.test(name)) ?? 'busy';
    }
    return '';
  };
  const drawn = content => {
    if (content.css) {
      for (const el of document.querySelectorAll(content.css)) if (onScreen(el)) return true;
      return false;
    }
    const region = regions()[0];
    if (!region.textContent.includes(content.text)) return false;
    const words = JSON.stringify(content.text);
    const found = document.evaluate(`.//*[contains(., ${words}) and not(.//*[contains(., ${words})])]`, region, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let at = 0; at < found.snapshotLength; at++) if (onScreen(found.snapshotItem(at))) return true;
    return false;
  };
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) press.shifts.push({ at: entry.startTime, value: entry.value });
  }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver(list => {
    // `stored`: answered from the browser's own store, so never over the network.
    for (const entry of list.getEntries()) press.answers.push({ url: entry.name, type: entry.initiatorType, from: entry.startTime, to: entry.responseEnd, status: entry.responseStatus, stored: entry.transferSize === 0 && entry.decodedBodySize > 0 });
  }).observe({ type: 'resource', buffered: true });
  new PerformanceObserver(list => {
    const entry = list.getEntries().at(-1);
    if (entry) press.document = { from: entry.startTime, to: entry.responseEnd, status: entry.responseStatus, stored: entry.transferSize === 0 && entry.decodedBodySize > 0 };
  }).observe({ type: 'navigation', buffered: true });
  addEventListener('pointerdown', () => {
    if (press.run && press.run.pressed === null) {
      press.run.pressed = clock();
      handOver(press.run);
    }
  }, true);
  // The page's first drawn change after the press is a frame, the content, or a move of
  // what was on screen; the move is read from where the page region's first child sits.
  const anchor = () => {
    const first = (document.querySelector('main') ?? document.body).firstElementChild;
    return first ? `${first.tagName}:${first.className}:${Math.round(first.getBoundingClientRect().height)}` : '';
  };
  const frame = () => {
    const run = press.run;
    if (run && run.pressed !== null) {
      const wait = waiting();
      const content = location.pathname === run.path && drawn(run.content);
      const at = clock() - run.pressed;
      const where = anchor();
      run.anchor ??= where;
      const moved = where !== run.anchor;
      const last = run.frames.at(-1);
      if (!last || last.wait !== wait || last.content !== content || (moved && !last.moved)) run.frames.push({ at, wait, content, moved });
      if (content && !wait && run.shown === null) run.shown = at;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // The six-minute mark: the moment the walk moves the clock on. The next arm takes it,
  // so the late revisit counts fresh reads from the mark on.
  press.mark = () => { press.marked = { at: clock(), answers: press.answers.length }; };
  press.arm = (path, content) => {
    const marked = press.marked;
    press.marked = null;
    press.run = { path, content, pressed: null, shown: null, frames: [], armed: clock(), anchor: anchor(), ...(marked ? { marked: marked.at } : {}), armedAnswers: marked ? marked.answers : press.answers.length, armedPages: press.pages.length };
  };
  press.isDrawn = drawn;
  press.read = () => {
    const run = press.run;
    press.run = null;
    handOver(null);
    const since = run.pressed ?? 0;
    const answers = press.answers.slice(run.armedAnswers ?? 0);
    const relative = answer => ({ ...answer, from: answer.from - since, to: answer.to - since });
    return {
      ...run,
      shifts: press.shifts.filter(shift => shift.at >= since).map(shift => ({ at: shift.at - since, value: shift.value })),
      watched: press.answers.length,
      armed: typeof run.armed === 'number' ? run.armed - since : undefined,
      marked: typeof run.marked === 'number' ? run.marked - since : undefined,
      before: answers.filter(answer => answer.to <= since).map(relative),
      answers: answers.filter(answer => answer.to > since).map(relative),
      document: press.document ? relative(press.document) : null,
      pageRequests: press.pages.slice(run.armedPages ?? 0).map(entry => ({ path: entry.path, sent: entry.sent - since, answered: entry.answered === null ? null : entry.answered - since, done: entry.done === null ? null : entry.done - since })),
    };
  };
}

/** The pages the press itself asked the server for and had answered before the content. */
export function waitedNavigations(entries, path, shown) {
  return entries.filter(entry => entry.path === path && entry.sent >= 0 && (shown === null || (entry.answered !== null && entry.answered <= shown) || (entry.done !== null && entry.done <= shown))).map(entry => entry.path);
}

/** Open requests by page, so the walk can wait until a page is quiet. */
export function trafficTracker() {
  const active = new Map();
  const state = { open: 0, changed: Date.now(), paths: [] };
  const update = () => { state.open = active.size; state.changed = Date.now(); state.paths = [...active.values()]; };
  return {
    state,
    start(request, path) { active.set(request, path); update(); },
    commit(documentRequest) {
      const path = active.get(documentRequest);
      active.clear();
      if (path !== undefined) active.set(documentRequest, path);
      update();
    },
    finish(request) { if (active.delete(request)) update(); },
  };
}

async function quiet(page, { floor = 700, ceiling = 45_000 } = {}) {
  // Quiet: nothing has started or finished for half a second.
  const state = page.__traffic;
  const began = Date.now();
  await page.waitForTimeout(floor);
  while (Date.now() - began < ceiling) {
    if (state.open === 0 && Date.now() - state.changed >= 500) return;
    await page.waitForTimeout(100);
  }
  throw Error(`the page did not settle within ${ceiling / 1000} seconds; open requests: ${state.paths.join(', ')}`);
}

function watchTraffic(page) {
  const tracker = trafficTracker();
  let pending = null;
  page.__traffic = tracker.state;
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) pending = request;
    tracker.start(request, new URL(request.url()).pathname);
  });
  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame() || (!pending && frame.url() !== 'about:blank')) return;
    tracker.commit(pending);
    pending = null;
  });
  page.on('requestfinished', request => tracker.finish(request));
  page.on('requestfailed', request => {
    tracker.finish(request);
    if (request === pending) pending = null;
  });
}

async function pressRow(page, target) {
  const spot = page.locator(target.press).filter({ visible: true }).first();
  await spot.scrollIntoViewIfNeeded({ timeout: 8000 });
  await page.evaluate(([path, content]) => window.__press.arm(path, content), [target.path, target.content]);
  await spot.hover();
  await page.waitForTimeout(REST_MS);
  if (await page.evaluate(content => window.__press.isDrawn(content), target.content)) {
    await page.evaluate(() => window.__press.read());
    return { missing: 'the content was already on screen before the press' };
  }
  await spot.click();
  await page.waitForFunction(() => window.__press.run?.shown != null, null, { timeout: 12_000 }).catch(() => {});
  await page.waitForTimeout(WATCH_MS);
  const raw = await page.evaluate(() => window.__press.read());
  raw.navigations = waitedNavigations(raw.pageRequests, target.path, raw.shown);
  // A press that loaded a whole new document asked the server for all of it.
  if (raw.fullLoad) raw.navigations.push(target.path);
  return raw;
}

async function load(page, target) {
  // By way of a blank page, so the second load is a load, not the same document again.
  await page.goto('about:blank');
  await page.goto(target.address);
  await page.waitForFunction(() => window.__press?.run?.shown != null, null, { timeout: 12_000 }).catch(() => {});
  await page.waitForTimeout(WATCH_MS);
  return page.evaluate(() => window.__press.read());
}

async function leave(page, row) {
  const back = page.locator(row.back ?? `a[href="${row.from}"]`).filter({ visible: true }).first();
  if (await back.count()) await back.click();
  else await page.goBack();
  await page.waitForURL(url => url.pathname === row.from, { timeout: 10_000 }).catch(() => {});
  await quiet(page);
}

async function guest(browser, origin, viewport, armed = null) {
  const phone = viewport.width < 600;
  const context = await browser.newContext({ baseURL: origin, viewport, serviceWorkers: 'block', ...(phone ? { deviceScaleFactor: 3, isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript(sampler, [WAIT_SELECTOR, armed]);
  const page = await context.newPage();
  watchTraffic(page);
  await page.clock.install();
  const wire = await context.newCDPSession(page);
  await wire.send('Network.enable');
  await wire.send('Network.emulateNetworkConditions', { offline: false, latency: DELAY_MS, downloadThroughput: -1, uploadThroughput: -1 });
  return { context, page, wire };
}

async function measureRow(row, seat, origin, path) {
  const target = { address: new URL(path, origin).toString(), path, content: row.content, press: row.press ?? `a[href="${path}"]` };
  if (row.open === 'address') {
    return { first: reading(await load(seat.page, target), origin), again: reading(await load(seat.page, target), origin) };
  }
  // A genuine first visit, whatever ran before: the browser's store of the site is
  // emptied, so it holds only what the `from` page fetches for itself.
  await seat.page.goto('about:blank');
  await seat.wire.send('Network.clearBrowserCache');
  await seat.wire.send('Storage.clearDataForOrigin', { origin, storageTypes: 'cache_storage,service_workers,local_storage,session_storage' });
  await seat.page.goto(row.from);
  await quiet(seat.page, { floor: 1500 });
  const once = async () => {
    const raw = await pressRow(seat.page, target);
    return raw.missing ? raw : reading(raw, origin);
  };
  const out = { first: await once() };
  if (out.first.missing) return out;
  await leave(seat.page, row);
  out.again = await once();
  if (out.again.missing) return out;
  await leave(seat.page, row);
  await seat.page.evaluate(() => window.__press.mark());
  await seat.page.clock.fastForward(SIX_MINUTES);
  await quiet(seat.page, { floor: 1500 });
  out.later = await once();
  return out;
}

function within(ms, work) {
  let timer;
  const limit = new Promise((_, refuse) => { timer = setTimeout(() => refuse(Error(`the row took longer than ${ms / 1000} seconds`)), ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

const mark = pass => (pass === null ? 'n/a' : pass ? 'pass' : 'FAIL');
export const passes = result => METHODS.every(method => result.verdict[method.id] !== false);
const ms = press => (press?.ms === undefined ? 'none' : `${press.ms} ms`);

function seenOnRevisit({ row, again, later }) {
  const seen = new Set();
  for (const press of row.open === 'address' ? [again] : [again, later]) {
    if (!press || press.missing) { seen.add(press?.missing ?? 'no content'); continue; }
    if (press.frame.length) seen.add(`loading frame (${press.frame.join(', ')})`);
    if (press.dropped || press.jump >= JUMP) seen.add('drop or jump');
  }
  if (row.open !== 'address' && !row.fixed && later && !later.missing && !later.dropped && !later.fresh?.length) seen.add('no refresh seen');
  return seen.size ? [...seen].join('; ') : 'neither';
}

export function table(results, { revision, screen }) {
  const lines = [
    '# Press table',
    '',
    'Written by `web/scripts/press-speed.mjs`; do not edit by hand.',
    `Measured on ${revision}, ${screen}, with ${DELAY_MS} ms added to every request and a ${REST_MS} ms rest on each link before the press.`,
    '',
    `**${results.filter(passes).length} of ${results.length} rows pass every column.**`,
    '',
    ...METHODS.map(method => `- **${method.label}**: ${method.means}`),
    '- **First visit** and **Revisit**: from the press to the page\'s own content on screen with no loading frame left; for a row opened by its address, the two loads.',
    '',
  ];
  for (const area of [...new Set(results.map(result => result.row.area))]) {
    lines.push(`## ${area}`, '', `| Page or tab | ${METHODS.map(method => method.label).join(' | ')} | First visit | Revisit | On a revisit |`, `|---|${METHODS.map(() => '---|').join('')}---|---|---|`);
    for (const result of results.filter(entry => entry.row.area === area)) {
      lines.push(`| ${result.row.name} | ${METHODS.map(method => mark(result.verdict[method.id])).join(' | ')} | ${ms(result.first)} | ${ms(result.again)} | ${seenOnRevisit(result)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function walk(browser, picked, viewport, rows) {
  const results = [];
  const shared = await guest(browser, picked.origin, viewport);
  let listing = null;
  for (const row of rows) {
    let path = row.path;
    try {
      if (path.includes('{listing}')) {
        if (!listing) {
          await shared.page.goto('/en/watches');
          listing = await shared.page.locator('a.discovery-card-link').first().getAttribute('href', { timeout: 15_000 });
        }
        path = path.replace('{listing}', listing);
      }
      if (path.includes('{seller}')) {
        if (!picked.seller) throw Error('no seller given with --seller');
        path = path.replace('{seller}', encodeURIComponent(picked.seller));
      }
    } catch (error) {
      results.push({ row, first: { missing: error.message.split('\n')[0] }, verdict: verdict({}, { byAddress: row.open === 'address', fixed: Boolean(row.fixed) }) });
      continue;
    }
    const own = row.open === 'address';
    // A row opened by its address gets a browser of its own, so its first load is a first load.
    const seat = own ? await guest(browser, picked.origin, viewport, [path, row.content]) : shared;
    let presses;
    try {
      const attempts = [];
      do attempts.push(await within(ROW_LIMIT_MS, measureRow(row, seat, picked.origin, path)));
      while (attempts.length < 3
        && PRESSES.every(name => attempts.at(-1)[name] && !attempts.at(-1)[name].missing)
        && PRESSES.some(name => attempts.at(-1)[name].early.length));
      presses = { ...selectAttemptPresses(attempts), tries: attempts.length };
    } catch (error) {
      presses = { first: { missing: error.message.split('\n')[0].slice(0, 160) } };
    }
    if (own) await seat.context.close().catch(() => {});
    const result = { row: { ...row, path }, ...presses, verdict: verdict(presses, { byAddress: own, fixed: Boolean(row.fixed) }) };
    results.push(result);
    console.log(`${row.id.padEnd(12)} ${METHODS.map(method => `${method.id}=${mark(result.verdict[method.id])}`).join(' ')} first=${ms(presses.first)} again=${ms(presses.again)} later=${ms(presses.later)}`);
  }
  await shared.context.close().catch(() => {});
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const picked = options(process.argv.slice(2));
  const { chromium } = await import('@playwright/test');
  const viewport = picked.phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const screen = `${viewport.width} by ${viewport.height}`;
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd }).toString().trim();
  const rows = ROWS.filter(row => !picked.only.length || picked.only.includes(row.id) || picked.only.includes(row.area));
  const suffix = picked.phone ? '-phone' : '';
  mkdirSync(picked.out, { recursive: true });
  const browser = await chromium.launch({ args: ['--disable-gpu'] });
  const runs = [];
  try {
    for (let run = 0; run < picked.runs; run++) runs.push(await walk(browser, picked, viewport, rows));
  } finally {
    await browser.close().catch(() => {});
  }
  const last = runs.at(-1);
  writeFileSync(resolve(picked.out, `readings${suffix}.json`), JSON.stringify(runs, null, 1));
  writeFileSync(resolve(picked.out, `table${suffix}.md`), table(last, { revision, screen }));
  const context = { kind: 'press-walk', screen, delay: DELAY_MS, rest: REST_MS, rows: rows.map(row => row.id), node: process.version, platform: process.platform, architecture: process.arch };
  writeFileSync(resolve(picked.out, `packet${suffix}.json`), JSON.stringify(packet(revision, context, runs), null, 1));
  const failed = last.filter(result => !passes(result));
  console.log(`${last.length - failed.length} of ${last.length} rows pass every column`);
  if (failed.length) process.exitCode = 1;
}
