/**
 * Which page is on screen now, and whether its answer has arrived. Memory only.
 * The marker on the document root lets a reader of the page (a test, a screenshot, an accessibility
 * tool) wait for the real answer instead of a fixed delay.
 */
export type ShownPage = Readonly<{address:string;since:number;arrived:string|null}>;
let current:ShownPage|null = null;
const listeners = new Set<(page:ShownPage)=>void>();
const root = (doc:Document|undefined)=>doc ?? (typeof document === 'undefined' ? undefined : document);
/** The address on screen as the browser holds it, so a page and its answer agree on it whichever reports first. */
const here = (doc:Document|undefined)=>{const at = root(doc)?.location;return at ? at.pathname+at.search : '';};
const tell = ()=>{if (current) for (const listener of [...listeners]) listener(current);};

/** A new address on screen starts without an arrived answer. The same address again changes nothing. */
export function showPage(doc?:Document,now = Date.now(),address = here(doc)) {
  if (current?.address === address) return current;
  current = Object.freeze({address,since:now,arrived:null});
  root(doc)?.documentElement.removeAttribute('data-bt-arrived');
  tell();return current;
}
/** The answer of the page on screen reached the reader. An answer may attach before the page is reported shown. */
export function markArrived(view:string,doc?:Document) {
  if (current?.address !== here(doc)) showPage(doc);
  if (!current || current.arrived === view) return;
  current = Object.freeze({...current,arrived:view});
  root(doc)?.documentElement.setAttribute('data-bt-arrived',view);
  try {performance.mark(`bt-arrived:${view}`,{detail:{address:current.address}});} catch {/* marks are a measurement aid only */}
  tell();
}
export function shownPage() {return current;}
export function onShown(listener:(page:ShownPage)=>void) {listeners.add(listener);return ()=>{listeners.delete(listener);};}
/** Runs when the tab comes back on screen after being hidden. */
export function onBackOnScreen(run:()=>void,doc:Document = document) {
  let away = doc.hidden;
  const change = ()=>{if (doc.hidden) away = true;else if (away) {away = false;run();}};
  doc.addEventListener('visibilitychange',change);
  return ()=>doc.removeEventListener('visibilitychange',change);
}
/** Tests only: forget the page on screen. */
export function resetShown() {current = null;listeners.clear();}
