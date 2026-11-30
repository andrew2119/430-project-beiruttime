import type { PrefetchKind } from 'next/dist/client/components/router-reducer/router-reducer-types';
import { matchRoute, pageFor, warmPageAnswers, warmPageCode } from './pages';
import type { ReadScope } from './scope';
import { watchForeground } from './settle';
import { IDLE_BATCH, IDLE_TIMEOUT_MS, IDLE_FALLBACK_MS, PAGE_REQUEST_HELD_MS, POINTER_REST_MS, VISIBLE_CHECK_MS } from './policy';

export type PageRouter = {prefetch: (href: string, options: {kind: PrefetchKind; onInvalidate: () => void}) => void};
export function warmingAddress(element: Element): string | null {
  const href = element.getAttribute('href');
  if (!href || element.hasAttribute('download') || element.getAttribute('aria-disabled') === 'true'
    || ![null, '', '_self'].includes(element.getAttribute('target'))) return null;
  return pageFor(href) ? href : null;
}

/** Holds dispatch stamps, not evidence that the network delivered the payload. */
export function createPageWarmer(router: PageRouter, scope: ReadScope, clock = Date.now, answers = warmPageAnswers) {
  const requested = new Map<string, {until: number}>();
  let live = true;
  return {
    warm(address: string, reads = true, stillAllowed = () => true) {
      const page = pageFor(address), key = matchRoute(address)?.address;
      const allowed = () => live && scope.valid() && stillAllowed();
      if (!page || !key || !allowed()) return;
      // Next must receive the href that will actually be pressed; the read
      // definition can still use the normalized query parameters independently.
      const payload = page.mode === 'code-only' ? key : address;
      if ((requested.get(payload)?.until ?? -Infinity) <= clock()) {
        if (requested.size >= 64) requested.delete(requested.keys().next().value!);
        const request = {until: clock() + PAGE_REQUEST_HELD_MS};
        requested.set(payload, request);
        const invalidate = () => {if (requested.get(payload) === request) requested.delete(payload);};
        try {
          if (page.mode === 'code-only') void warmPageCode(key)?.catch(invalidate);
          else router.prefetch(payload, {kind: 'full' as PrefetchKind, onInvalidate: invalidate});
        } catch {invalidate();}
      }
      if (reads && page.mode === 'safe-first-read' && allowed()) return answers(key, scope, allowed).catch(() => false);
    },
    stop() {live = false;requested.clear();},
  };
}

function idle(run: () => void) {
  if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
    const id = requestIdleCallback(run, {timeout: IDLE_TIMEOUT_MS});
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, IDLE_FALLBACK_MS);
  return () => clearTimeout(id);
}

function admitsSpeculation(doc: Document) {
  const nav = doc.defaultView?.navigator as (Navigator & {connection?: {saveData?: boolean; effectiveType?: string}}) | undefined;
  return !doc.hidden && nav?.onLine !== false && !nav?.connection?.saveData && !['2g', 'slow-2g'].includes(nav?.connection?.effectiveType ?? '');
}

export function startPageWarming(router: PageRouter, scope: ReadScope, doc: Document = document, onHandoff: () => void = () => {}) {
  const warmer = createPageWarmer(router, scope), foreground = watchForeground(scope, doc);
  const visible = new Set<Element>(), queued = new Map<Element, boolean>(), observed = new Map<Element, string>();
  const waiting = new Map<Element, () => void>();
  const readGlances = new Map<string, number>(), inFlight = new Map<string, symbol>();
  let live = true, revision = 0, handedOff = false;
  const handoff = () => {
    if (handedOff || !seen || !changes) return;
    handedOff = true;onHandoff();
  };
  let rest: ReturnType<typeof setTimeout> | undefined, resting: Element | null = null;
  let cancelIdle: (() => void) | null = null;
  const cancelRest = () => {clearTimeout(rest);resting = null;};
  const cancelRead = (el: Element) => {waiting.get(el)?.();waiting.delete(el);};
  const destination = (target: EventTarget | null) => target instanceof Element ? target.closest('a[href]') : null;
  const canWarm = () => live && scope.valid() && admitsSpeculation(doc);
  const isCurrent = (address: string) => {
    const current = doc.location.pathname + doc.location.search;
    return (matchRoute(address)?.address ?? address) === (matchRoute(current)?.address ?? current);
  };
  const allowed = (el: Element, address: string, at: number, glance: boolean) =>
    canWarm() && at === revision && el.isConnected && warmingAddress(el) === address
    && (!glance || visible.has(el) && !!el.closest('[data-bt-glance]')) && !isCurrent(address);
  const warmIntent = (el: Element) => {
    const address = warmingAddress(el), at = revision;
    if (!address || !allowed(el, address, at, false)) return;
    cancelRead(el);
    warmer.warm(address, true, () => allowed(el, address, at, false));
  };
  const warmGlance = (el: Element, reads: boolean, retried = false) => {
    const address = warmingAddress(el), key = address && matchRoute(address)?.address, at = revision;
    if (!reads || !address || !key || !allowed(el, address, at, true) || pageFor(address)?.mode !== 'safe-first-read' || waiting.has(el)) return;
    const still = () => allowed(el, address, at, true);
    const held = () => inFlight.has(key) || (readGlances.get(key) ?? 0) > Date.now();
    if (held() || waiting.size + inFlight.size >= IDLE_BATCH * 2) return;
    const ask = () => {
      waiting.delete(el);
      if (!still() || held()) return;
      const mark = Symbol();inFlight.set(key, mark);
      const request = warmer.warm(address, true, () => still() && foreground.ready());
      void Promise.resolve(request).then(started => {
        if (inFlight.get(key) !== mark) return;
        inFlight.delete(key);
        if (started) {
          if (readGlances.size >= 64) readGlances.delete(readGlances.keys().next().value!);
          readGlances.set(key, Date.now() + PAGE_REQUEST_HELD_MS);
        } else if (!retried && allowed(el, address, revision, true)) {
          // Losing the lease is not a read. Re-enter the settle queue once;
          // a rejected optional import cannot cause an unbounded loop.
          warmGlance(el, true, true);
        }
      });
    };
    let finished = false;
    const cancel = foreground.after(() => {finished = true;ask();}, () => {finished = true;waiting.delete(el);});
    if (!finished) waiting.set(el, cancel);
  };
  const own = (el: Element) => Number(!!el.closest('[data-bt-glance="page"]'));
  const drain = () => {
    cancelIdle = null;
    if (!canWarm()) {queued.clear();return;}
    const batch = [...queued].sort(([a], [b]) => own(b) - own(a)).slice(0, IDLE_BATCH);
    // The newest full Next request runs first. Put the likely first press last.
    for (const [el] of [...batch].reverse()) {
      queued.delete(el);
      const address = warmingAddress(el), at = revision;
      if (address) warmer.warm(address, false, () => allowed(el, address, at, true));
    }
    for (const [el, reads] of batch) warmGlance(el, reads);
    if (batch.length) handoff();
    if (queued.size) cancelIdle = idle(drain);
  };
  const enqueue = (elements: Iterable<Element>, reads: boolean) => {
    if (!canWarm()) return;
    for (const el of elements) if (visible.has(el)) queued.set(el, !!queued.get(el) || reads);
    if (queued.size && !cancelIdle) cancelIdle = idle(drain);
  };
  const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting && observed.has(target)) {visible.add(target);enqueue([target], true);}
      else {visible.delete(target);queued.delete(target);cancelRead(target);}
    }
  }) : null;
  const scan = () => {
    for (const [el, address] of observed) {
      if (el.isConnected && el.closest('[data-bt-glance]') && warmingAddress(el) === address) continue;
      seen?.unobserve(el);observed.delete(el);visible.delete(el);queued.delete(el);cancelRead(el);
    }
    if (seen) doc.querySelectorAll('[data-bt-glance] a[href]').forEach(el => {
      const address = warmingAddress(el);
      if (address && !observed.has(el)) {observed.set(el, address);seen.observe(el);}
    });
  };
  const changes = typeof MutationObserver === 'function' ? new MutationObserver(scan) : null;
  changes?.observe(doc.documentElement, {childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'data-bt-glance', 'aria-disabled', 'target', 'download']});
  scan();
  const over = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || !canWarm()) return;
    const el = destination(event.target);
    if (!el || el === resting) return;
    cancelRest();resting = el;rest = setTimeout(() => {resting = null;warmIntent(el);}, POINTER_REST_MS);
  };
  const out = (event: PointerEvent) => {if (resting && !(event.relatedTarget instanceof Node && resting.contains(event.relatedTarget))) cancelRest();};
  const intent = (event: Event) => {
    cancelRest();
    const pointer = event as PointerEvent;
    if (event.type === 'pointerdown' && (pointer.button !== 0 || pointer.metaKey || pointer.ctrlKey || pointer.altKey || pointer.shiftKey)) return;
    const el = destination(event.target);
    if (el) warmIntent(el);
  };
  const cancelQueue = () => {
    cancelRest();cancelIdle?.();cancelIdle = null;queued.clear();
    for (const el of waiting.keys()) cancelRead(el);
  };
  const keep = () => {if (!canWarm()) cancelQueue();else enqueue(visible, false);};
  const handlers = [['pointerover', over], ['pointerout', out], ['pointerdown', intent], ['focusin', intent], ['visibilitychange', keep]] as const;
  for (const [type, handler] of handlers) doc.addEventListener(type, handler as EventListener);
  const focused = destination(doc.activeElement);
  if (focused) warmIntent(focused);
  const hovered = destination([...doc.querySelectorAll(':hover')].at(-1) ?? null);
  if (hovered && hovered !== focused) warmIntent(hovered);
  const timer = setInterval(keep, VISIBLE_CHECK_MS);
  return {
    ownsGlance: !!seen && !!changes,
    look() {revision++;cancelQueue();foreground.changed();scan();enqueue(visible, true);},
    stop() {
      live = false;cancelQueue();clearInterval(timer);changes?.disconnect();seen?.disconnect();foreground.stop();warmer.stop();
      visible.clear();observed.clear();readGlances.clear();inFlight.clear();
      for (const [type, handler] of handlers) doc.removeEventListener(type, handler as EventListener);
    },
  };
}
