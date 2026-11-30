const ENTRY_FIELD = 'btScrollVisit';
const BOX = '[data-bt-scroll-key]';
const INPUT = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
const VISIT_LIMIT = 48;
const BOX_LIMIT = 16;
export const SCROLL_RESTORE_LIMIT_MS = 1_500;

type ScrollVisit = {top: number; inner: ReadonlyMap<string, number>};
function innerBoxes(tray: HTMLElement) {
  const boxes = new Map<string, HTMLElement>();
  for (const node of tray.querySelectorAll<HTMLElement>(BOX)) {
    const key = node.dataset.btScrollKey;
    if (key && /^[\w-]{1,64}$/.test(key) && !boxes.has(key)) boxes.set(key, node);
    if (boxes.size >= BOX_LIMIT) break;
  }
  return boxes;
}

/** A short-lived lease to write history positions, relinquished on live input. */
export function restoreVisit(tray: HTMLElement, visit: ScrollVisit, done: () => void, view: Window = window) {
  const pending = new Map(visit.inner);
  let trayPending = true, live = true, frame = 0;
  const stop = () => {
    if (!live) return;
    live = false;view.cancelAnimationFrame(frame);view.clearTimeout(timer);
    for (const type of INPUT) view.removeEventListener(type, stop, true);
    done();
  };
  const step = () => {
    if (!tray.isConnected || view.document.hidden) {stop();return;}
    if (!tray.querySelector('[data-bt-page-wait], .bt-page-wait')) {
      if (trayPending && tray.scrollHeight - tray.clientHeight >= visit.top - 1) {
        tray.scrollTop = visit.top;trayPending = false;
      }
      if (pending.size) for (const [key, box] of innerBoxes(tray)) {
        const top = pending.get(key);
        if (top !== undefined && box.scrollHeight - box.clientHeight >= top - 1) {
          box.scrollTop = top;pending.delete(key);
        }
      }
      if (!trayPending && !pending.size) {stop();return;}
    }
    frame = view.requestAnimationFrame(step);
  };
  const timer = view.setTimeout(stop, SCROLL_RESTORE_LIMIT_MS);
  for (const type of INPUT) view.addEventListener(type, stop, {capture: true, passive: true});
  frame = view.requestAnimationFrame(step);
  return stop;
}

let returnedAddress: string | undefined;
const contentPath = (path: string) => path.replace(/^\/(?:ar|en)(?=\/|$)/, '').replace(/\/$/, '') || '/';
const addressOf = (location: Location) => contentPath(location.pathname) + location.search;
/** An answer can commit before the route's layout effects run after popstate. */
export function isHistoryReturn() {
  return typeof window !== 'undefined' && returnedAddress === addressOf(window.location);
}

/** History state keeps only an opaque entry key. Scroll positions are memory-only,
 * tied to this mounted tray and cleared on access changes. */
export function mountHistoryScroll(tray: HTMLElement, view: Window = window) {
  const history = view.history, visits = new Map<string, ScrollVisit>();
  const originalMode = history.scrollRestoration;
  let current: {key: string; path: string} | undefined;
  let traversal: {key: string | undefined; path: string; interrupted: boolean} | undefined;
  let entryFrame = 0, sequence = 0, active = true;
  let restore: (() => void) | undefined;
  const salt = Math.random().toString(36).slice(2);
  const entryKey = () => typeof history.state?.[ENTRY_FIELD] === 'string' ? history.state[ENTRY_FIELD] as string : undefined;
  const newKey = () => `${salt}:${++sequence}`;
  const originalPush = history.pushState, originalReplace = history.replaceState;
  const stateWithKey = (state: unknown, key: string) => ({...(state && typeof state === 'object' ? state : {}), [ENTRY_FIELD]: key});
  const stamp = () => {
    const existing = entryKey();
    if (existing) return existing;
    const key = newKey();
    try {originalReplace.call(history, stateWithKey(history.state, key), '');} catch { /* Keep native navigation available. */ }
    return key;
  };
  const record = () => {
    if (!current || restore || traversal || current.key !== entryKey() || current.path !== contentPath(view.location.pathname)) return;
    const {key} = current;
    const top = Math.max(0, tray.scrollTop);
    const inner = new Map(Array.from(innerBoxes(tray), ([name, box]) => [name, Math.max(0, box.scrollTop)]));
    visits.delete(key);visits.set(key, {top, inner});
    if (visits.size > VISIT_LIMIT) visits.delete(visits.keys().next().value!);
  };
  const commit = (path: string) => {
    if (path !== contentPath(view.location.pathname)) return;
    const old = current, existing = entryKey();
    const returning = traversal?.key === existing && traversal?.path === path ? traversal : undefined;
    const cancelled = returning?.interrupted;
    const visit = returning && !cancelled && existing ? visits.get(existing) : undefined;
    if (old && !returning && old.path === path && existing === old.key) return;
    restore?.();
    traversal = undefined;
    if (!returning && old?.path !== path) returnedAddress = undefined;
    current = {path, key: stamp()};
    if (visit) {
      restore = restoreVisit(tray, visit, () => {restore = undefined;record();}, view);
    } else {
      if (old && old.path !== path && !cancelled && !view.location.hash) tray.scrollTop = 0;
      record();
    }
  };
  const syncSamePath = () => {
    view.cancelAnimationFrame(entryFrame);
    entryFrame = view.requestAnimationFrame(() => {
      if (current && contentPath(view.location.pathname) === current.path) commit(current.path);
    });
  };
  const onPop = () => {
    traversal = {key: entryKey(), path: contentPath(view.location.pathname), interrupted: false};
    restore?.();returnedAddress = addressOf(view.location);syncSamePath();
  };
  // Wrap the already-installed router methods. A push gets its own visit;
  // replaces (locale/filter edits and router state updates) keep the entry.
  const push: History['pushState'] = function (this: History, state, unused, url) {
    if (!active) return originalPush.call(this, state, unused, url);
    originalPush.call(this, stateWithKey(state, newKey()), unused, url);
    traversal = undefined;returnedAddress = undefined;restore?.();
    syncSamePath();
  };
  const replace: History['replaceState'] = function (this: History, state, unused, url) {
    if (!active) return originalReplace.call(this, state, unused, url);
    originalReplace.call(this, stateWithKey(state, entryKey() ?? newKey()), unused, url);
    if (traversal && traversal.path !== contentPath(view.location.pathname)) {
      traversal = undefined;returnedAddress = undefined;restore?.();
    }
    syncSamePath();
  };
  history.pushState = push;history.replaceState = replace;
  const onInput = () => {if (traversal) traversal.interrupted = true;};
  const purge = () => {onInput();restore?.();visits.clear();};
  try {history.scrollRestoration = 'manual';} catch { /* Keep native behavior if unavailable. */ }
  tray.addEventListener('scroll', record, {capture: true, passive: true});
  view.addEventListener('pointerdown', record, true);view.addEventListener('keydown', record, true);
  for (const type of INPUT) view.addEventListener(type, onInput, {capture: true, passive: true});
  view.addEventListener('popstate', onPop, true);
  view.addEventListener('bt:access-change', purge);
  return {commit, purge, stop() {
    active = false;restore?.();view.cancelAnimationFrame(entryFrame);returnedAddress = undefined;
    if (history.pushState === push) history.pushState = originalPush;
    if (history.replaceState === replace) history.replaceState = originalReplace;
    tray.removeEventListener('scroll', record, true);view.removeEventListener('popstate', onPop, true);view.removeEventListener('bt:access-change', purge);
    view.removeEventListener('pointerdown', record, true);view.removeEventListener('keydown', record, true);
    for (const type of INPUT) view.removeEventListener(type, onInput, true);
    try {history.scrollRestoration = originalMode;} catch { /* No native setting was changed. */ }
    visits.clear();
  }};
}
