/**
 * The page engine: one place that warms a page before its press.
 *
 * A link the pointer rests on, presses or focuses is intent: its page is fetched and
 * its first reads are asked at once. A link that is only in view is a glance: its
 * page is fetched in a batch at an idle moment, and its reads wait until the page on
 * screen has settled (./settle.ts). Only the glance areas that registered themselves
 * are watched (./areas.ts); the page's own views lead each batch.
 */
import type { PrefetchKind } from 'next/dist/client/components/router-reducer/router-reducer-types';
import { watchGlanceAreas } from './areas';
import { linkAddress, pageFor, type PageMatch, type WarmDepth } from './pages';
import { ANSWER_HELD_MS, GLANCE_BATCH, IDLE_TIMEOUT_MS, NO_IDLE_CALLBACK_MS, POINTER_REST_MS, VISIBLE_CHECK_MS } from './policy';
import type { ReadScope } from './scope';
import { watchSettle, type Settle } from './settle';

export type PageRouter = {prefetch: (href: string, options: {kind: PrefetchKind}) => void};
export type PageSite = {
  router: PageRouter;
  scope: ReadScope;
  /** The signed-in person's access fingerprint, null for a guest, read at each warm. */
  person: () => string | null;
  doc?: Document;
  pages?: typeof pageFor;
  settle?: Settle;
  /** Called once, when the engine first owns the links in view. */
  onTakeOver?: () => void;
};
export type PageEngine = {look: () => void; stop: () => void};

const MARK = '[data-warm-href], a[href]';
// Areas drawn before ./areas.ts existed mark themselves with this attribute; the
// engine watches them the same way until each registers with `ref={glanceArea}`.
const MARKED_AREA = '[data-bt-glance]';
const OWN = '[data-glance-own], [data-bt-glance="page"]';

/** The address a link would open from the page at `here`, as pressed and without its
 * fragment; null for a link within the same page, a download, another window, a
 * disabled link or anything that is no page of the site. */
export function warmingAddress(el: Element, pages: typeof pageFor = pageFor, here = '/'): PageMatch | null {
  const href = el.getAttribute('data-warm-href') ?? el.getAttribute('href');
  if (!href || href.startsWith('#') || el.hasAttribute('download') || el.getAttribute('aria-disabled') === 'true') return null;
  const target = el.getAttribute('target');
  if (target && target !== '_self') return null;
  const address = linkAddress(href, here);
  return address ? pages(address) : null;
}

/** A sign the person would not want pages fetched for them ahead: a hidden tab, no
 * network, a data saver, or a very slow connection. */
export function admitsSpeculation(doc: Document) {
  const nav = doc.defaultView?.navigator as (Navigator & {connection?: {saveData?: boolean; effectiveType?: string}}) | undefined;
  return !doc.hidden && nav?.onLine !== false && !nav?.connection?.saveData && !['2g', 'slow-2g'].includes(nav?.connection?.effectiveType ?? '');
}

const later = (run: () => void): (() => void) => {
  if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
    const idle = requestIdleCallback(run, {timeout: IDLE_TIMEOUT_MS});
    return () => cancelIdleCallback(idle);
  }
  const timer = setTimeout(run, NO_IDLE_CALLBACK_MS);
  return () => clearTimeout(timer);
};

export function startPageWarming(site: PageSite): PageEngine {
  const doc = site.doc ?? document, pages = site.pages ?? pageFor, {router, scope} = site;
  const settle = site.settle ?? watchSettle(scope.client, {doc});
  const glanced = new Map<string, {at: number}>();
  let live = true, handedOver = false;
  const takeOver = () => {
    if (handedOver) return;
    handedOver = true;
    site.onTakeOver?.();
  };
  const canWarm = () => live && scope.valid() && admitsSpeculation(doc);
  const here = () => doc.location.pathname + doc.location.search;
  const isCurrent = (address: string) => address === here();

  /** Fetches the page and asks its reads; true when its reads were asked or will be. */
  const warm = (page: PageMatch, depth: WarmDepth, {pageOnly = false, stillGlanced}: {pageOnly?: boolean; stillGlanced?: () => boolean} = {}) => {
    const {entry, address} = page;
    if (!canWarm() || isCurrent(address) || 'warm' in entry) return false;
    // Asking for a page the router still holds costs nothing.
    try {
      router.prefetch(address, {kind: 'full' as PrefetchKind});
    } catch {
      return false;
    }
    if (pageOnly || !('reads' in entry) || !entry.reads) return false;
    const load = entry.reads, person = site.person();
    const still = () => canWarm() && site.person() === person && (!stillGlanced || stillGlanced());
    const ask = () => {
      if (!still()) return;
      void load().then(reads => {
        if (!still()) return;
        return reads({scope, person, route: entry.route, params: page.params, query: page.query, depth});
      }).catch(() => undefined);
    };
    if (depth === 'glance') settle.after(ask);
    else ask();
    return true;
  };

  const destinationOf = (target: EventTarget | null): Element | null => target instanceof Element ? target.closest(MARK) : null;
  const open = (el: Element) => {
    const page = warmingAddress(el, pages, here());
    if (page) warm(page, 'open');
  };
  let resting: {el: Element; timer: ReturnType<typeof setTimeout>} | null = null;
  const rest = () => {
    if (resting) clearTimeout(resting.timer);
    resting = null;
  };
  const onOver = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    const el = destinationOf(event.target);
    if (!el || resting?.el === el) return;
    rest();
    resting = {el, timer: setTimeout(() => {resting = null;open(el);}, POINTER_REST_MS)};
  };
  const onOut = (event: PointerEvent) => {
    if (resting && !(event.relatedTarget instanceof Node && resting.el.contains(event.relatedTarget))) rest();
  };
  const now = (event: Event) => {
    rest();
    const pointer = event as PointerEvent;
    if (event.type === 'pointerdown' && (pointer.button !== 0 || pointer.metaKey || pointer.ctrlKey || pointer.altKey || pointer.shiftKey)) return;
    const el = destinationOf(event.target);
    if (el) open(el);
  };
  const intents = [['pointerover', onOver], ['pointerout', onOut], ['pointerdown', now], ['focusin', now]] as const;
  for (const [type, handler] of intents) doc.addEventListener(type, handler as EventListener);
  const hovered = destinationOf([...doc.querySelectorAll(':hover')].at(-1) ?? null);
  if (hovered) open(hovered);
  const focused = destinationOf(doc.activeElement);
  if (focused && focused !== hovered) open(focused);

  const inView = new Set<Element>();
  const queued = new Map<Element, boolean>();
  let cancelDrain: (() => void) | null = null;
  // The page's own views always lead a batch: they are the likeliest next press, and
  // a menu drawn before them would otherwise fill the batch. The router serves the
  // prefetch asked last first, so a batch is asked in reverse: the page's own views
  // come back first, then the rest in the order they came into view.
  const isOwn = (el: Element) => el.closest(OWN) !== null;
  const drain = () => {
    cancelDrain = null;
    if (!canWarm()) {
      queued.clear();
      return;
    }
    const batch = [...queued].sort(([a], [b]) => Number(isOwn(b)) - Number(isOwn(a))).slice(0, GLANCE_BATCH).reverse();
    for (const [el, pageOnly] of batch) {
      queued.delete(el);
      const page = el.isConnected ? warmingAddress(el, pages, here()) : null;
      if (!page) continue;
      const {address} = page, at = Date.now();
      // A link glanced at once has its reads asked once while their answers are held;
      // after that only its page is fetched again, as the router's window runs out.
      const again = at - (glanced.get(address)?.at ?? -Infinity) < ANSWER_HELD_MS;
      const mark = !again && !pageOnly ? {at} : null;
      if (mark) glanced.set(address, mark);
      const stillGlanced = mark ? () => {
        const isMark = glanced.get(address) === mark;
        const valid = isMark && el.isConnected && inView.has(el) && warmingAddress(el, pages, here())?.address === address && !isCurrent(address);
        if (!valid && isMark) glanced.delete(address);
        return valid;
      } : undefined;
      const scheduled = warm(page, 'glance', {pageOnly: pageOnly || again, stillGlanced});
      if (!scheduled && mark && glanced.get(address) === mark) glanced.delete(address);
    }
    takeOver();
    if (queued.size) cancelDrain = later(drain);
  };
  const queue = (els: Iterable<Element>, pageOnly = false) => {
    if (!canWarm()) return;
    for (const el of els) queued.set(el, (queued.get(el) ?? true) && pageOnly);
    if (queued.size && !cancelDrain) cancelDrain = later(drain);
  };
  const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) inView.add(entry.target);
      else {
        inView.delete(entry.target);
        queued.delete(entry.target);
      }
    }
    queue(entries.filter(entry => entry.isIntersecting).map(entry => entry.target));
    if (!queued.size) takeOver();
  }) : null;

  const watched = new Map<Element, MutationObserver>();
  const marked = new Set<Element>();
  const lookAt = (root: Element) => root.querySelectorAll(MARK).forEach(el => seen?.observe(el));
  const registered = watchGlanceAreas(() => syncAreas());
  function syncAreas() {
    if (!seen || !live) return;
    marked.clear();
    doc.querySelectorAll(MARKED_AREA).forEach(root => {if (root.isConnected) marked.add(root);});
    const areas = new Set([...registered.areas, ...marked]);
    for (const [root, changes] of watched) {
      if (areas.has(root) && root.isConnected) continue;
      changes.disconnect();
      watched.delete(root);
      root.querySelectorAll(MARK).forEach(el => {
        seen.unobserve(el);
        inView.delete(el);
        queued.delete(el);
      });
    }
    for (const root of areas) {
      if (watched.has(root) || typeof MutationObserver !== 'function') continue;
      lookAt(root);
      const changes = new MutationObserver(records => {
        if (records.some(record => record.addedNodes.length)) lookAt(root);
        queue(records.filter(record => record.type === 'attributes' && inView.has(record.target as Element)).map(record => record.target as Element));
      });
      changes.observe(root, {childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'data-warm-href', 'aria-disabled', 'target', 'download']});
      watched.set(root, changes);
    }
  }
  syncAreas();
  if (!seen || ![...watched.keys()].some(root => root.querySelector(MARK))) takeOver();

  const keep = () => {
    if (doc.visibilityState !== 'visible') return;
    syncAreas();
    queue(inView, true);
  };
  const keeping = setInterval(keep, VISIBLE_CHECK_MS);
  doc.addEventListener('visibilitychange', keep);

  return {
    look: () => {
      syncAreas();
      queue(inView);
    },
    stop: () => {
      live = false;
      handedOver = true;
      rest();
      cancelDrain?.();
      cancelDrain = null;
      queued.clear();
      settle.stop();
      clearInterval(keeping);
      doc.removeEventListener('visibilitychange', keep);
      registered.stop();
      seen?.disconnect();
      for (const changes of watched.values()) changes.disconnect();
      watched.clear();
      inView.clear();
      glanced.clear();
      for (const [type, handler] of intents) doc.removeEventListener(type, handler as EventListener);
    },
  };
}
