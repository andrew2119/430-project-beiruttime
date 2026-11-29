/**
 * "The page on screen has settled": the document has finished loading, none of its
 * own reads is on the way and nothing has arrived over the network for SETTLE_MS.
 * A request still on its way is seen only when it finishes. Reads of links that are
 * only in view wait for this; a sign of intent never does. The engine's own warms
 * observe nothing and shell or dock loads carry the background mark, so neither holds
 * the next glance back. Resource timings report code, pages, images and reads alike.
 */
import type { QueryClient } from '@tanstack/react-query';
import { isPageLoad } from '@/lib/background-load';
import { SETTLE_MS } from './policy';

export type Settle = {
  after: (run: () => void) => () => void;
  stop: () => void;
};

export function watchSettle(client: QueryClient, {now = () => performance.now(), doc = document}: {now?: () => number; doc?: Document} = {}): Settle {
  const win = doc.defaultView;
  let lastArrival = now();
  let busy = client.isFetching({type: 'active', predicate: isPageLoad}) > 0;
  let documentComplete = doc.readyState === 'complete';
  const waiting = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const check = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!waiting.size || busy || !documentComplete) return;
    const left = SETTLE_MS - (now() - lastArrival);
    if (left > 0) {
      timer = setTimeout(check, left);
      return;
    }
    const due = [...waiting];
    waiting.clear();
    for (const run of due) run();
  };

  const onDocumentLoad = () => {
    documentComplete = true;
    lastArrival = Math.max(lastArrival, now());
    check();
  };
  if (!documentComplete) win?.addEventListener('load', onDocumentLoad);

  const stopCache = client.getQueryCache().subscribe(() => {
    const was = busy;
    busy = client.isFetching({type: 'active', predicate: isPageLoad}) > 0;
    if (was && !busy) lastArrival = Math.max(lastArrival, now());
    if (was !== busy) check();
  });

  let arrivals: PerformanceObserver | null = null;
  if (typeof PerformanceObserver === 'function') {
    try {
      arrivals = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) lastArrival = Math.max(lastArrival, entry.startTime + entry.duration);
        check();
      });
      arrivals.observe({type: 'resource', buffered: true});
    } catch {
      arrivals = null;
    }
  }

  return {
    after: run => {
      waiting.add(run);
      check();
      return () => {waiting.delete(run);};
    },
    stop: () => {
      waiting.clear();
      if (timer !== null) clearTimeout(timer);
      timer = null;
      stopCache();
      win?.removeEventListener('load', onDocumentLoad);
      arrivals?.disconnect();
    },
  };
}
