import type { ReadScope } from './scope';
import { isPageLoad } from './definition';
import { SETTLE_MS } from './policy';

/**
 * Waits for the page to go quiet before more background warming: the document has finished loading,
 * no read a view is waiting for is still asking, and no file has arrived for SETTLE_MS.
 * A person's own intent (a resting pointer, a press, focus) never waits for this.
 */
export function startSettle(scope:ReadScope,doc:Document = document,clock:()=>number = Date.now) {
  let live = true, last = -Infinity, timer:ReturnType<typeof setTimeout>|undefined;
  const waiting = new Set<()=>void>();
  const asking = ()=>scope.client.getQueryCache().getAll().some(query=>query.state.fetchStatus === 'fetching' && isPageLoad(query));
  const loading = ()=>doc.readyState !== 'complete' || asking();
  const check = ()=>{
    clearTimeout(timer);timer = undefined;
    if (!live || !waiting.size) return;
    if (loading()) last = clock();
    const wait = last+SETTLE_MS-clock();
    if (wait > 0) {timer = setTimeout(check,wait);return;}
    const runs = [...waiting];waiting.clear();for (const run of runs) run();
  };
  const busy = ()=>{last = clock();if (waiting.size && !timer) check();};
  // A file that arrived just before the engine started still counts.
  const recent = typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function' ? [] : performance.getEntriesByType('resource');
  if (recent.some(entry=>performance.now()-(entry as PerformanceResourceTiming).responseEnd < SETTLE_MS)) last = clock();
  const release = scope.client.getQueryCache().subscribe(event=>{if (isPageLoad(event.query) && event.query.state.fetchStatus === 'fetching') busy();});
  let files:PerformanceObserver|null = null;
  try {files = typeof PerformanceObserver === 'undefined' ? null : new PerformanceObserver(busy);files?.observe({type:'resource'});} catch {files = null;}
  doc.addEventListener('readystatechange',busy);
  return {
    quiet:()=>!loading() && clock()-last >= SETTLE_MS,
    /** Runs once the page is quiet; the returned function withdraws it. */
    after(run:()=>void) {if (!live) return ()=>{};waiting.add(run);check();return ()=>{waiting.delete(run);};},
    stop() {live = false;clearTimeout(timer);waiting.clear();release();files?.disconnect();doc.removeEventListener('readystatechange',busy);},
  };
}
export type Settle = ReturnType<typeof startSettle>;
