import type { ReadScope } from './scope';
import { foregroundRead } from './definition';

export const FOREGROUND_QUIET_MS = 1_000;
const WAIT_LIMIT_MS = 2_500;

/** Only enabled tray observers vote. Resource arrivals can keep the page busy
 * after its first answers; the deadline drops speculative work, never forces it. */
export function watchForeground(scope: ReadScope, doc: Document, clock?: () => number) {
  const win = doc.defaultView;
  const now = clock ?? (() => win?.performance?.now() ?? Date.now());
  let last = now(), loaded = !doc.readyState || doc.readyState === 'complete';
  const waiting = new Map<() => void, {expires: number; expired: () => void}>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hasForeground = () => scope.client.isFetching({type: 'active', predicate: foregroundRead}) > 0;
  let busy = hasForeground();
  const ready = (at = now()) => loaded && !busy && !hasForeground() && at - last >= FOREGROUND_QUIET_MS;
  const service = () => {
    clearTimeout(timer);
    if (!scope.valid() || doc.hidden) {
      for (const {expired} of waiting.values()) expired();
      waiting.clear();return;
    }
    const at = now();
    for (const [run, {expires, expired}] of waiting) {
      if (at >= expires) {waiting.delete(run);expired();}
      else if (ready(at)) {waiting.delete(run);run();}
    }
    if (waiting.size) {
      const expires = Math.min(...Array.from(waiting.values(), wait => wait.expires));
      const next = loaded && !busy && !hasForeground() ? Math.min(expires, last + FOREGROUND_QUIET_MS) : expires;
      timer = setTimeout(service, Math.max(1, next - at));
    }
  };
  const changed = () => {last = now();service();};
  const onLoad = () => {loaded = true;changed();};
  const unsubscribe = scope.client.getQueryCache().subscribe(() => {
    const next = hasForeground();
    if (next === busy) return;
    busy = next;
    changed();
  });
  win?.addEventListener('load', onLoad, {once: true});
  let observer: PerformanceObserver | undefined;
  if (win?.performance && typeof PerformanceObserver === 'function') {
    try {
      observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) last = Math.max(last, entry.startTime + entry.duration);
        service();
      });
      observer.observe({type: 'resource', buffered: true});
    } catch {observer?.disconnect();}
  }
  return {
    after(run: () => void, expired: () => void) {waiting.set(run, {expires: now() + WAIT_LIMIT_MS, expired});service();return () => {waiting.delete(run);};},
    changed,
    ready,
    stop() {waiting.clear();clearTimeout(timer);observer?.disconnect();unsubscribe();win?.removeEventListener('load', onLoad);},
  };
}
