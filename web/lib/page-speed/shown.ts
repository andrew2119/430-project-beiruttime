/** A view shown again (a tab returned to, a kept panel opened) asks the engine to
 * refresh what is on screen and no longer fresh, behind the content. */
let refresh: (() => void) | null = null;

export function viewShown(): void {
  refresh?.();
}

export function onViewShown(run: () => void): () => void {
  refresh = run;
  return () => {
    if (refresh === run) refresh = null;
  };
}

/** Tells the engine a view is shown again when the tab comes back into sight or the
 * browser restores the page from its back and forward memory. A network that comes
 * back needs nothing here: the query client asks stale shown reads again on its own. */
export function watchViewShown(doc: Document): () => void {
  const view = doc.defaultView;
  const visible = () => {
    if (doc.visibilityState === 'visible') viewShown();
  };
  const restored = (event: Event) => {
    if ((event as PageTransitionEvent).persisted) viewShown();
  };
  doc.addEventListener('visibilitychange', visible);
  view?.addEventListener('pageshow', restored);
  return () => {
    doc.removeEventListener('visibilitychange', visible);
    view?.removeEventListener('pageshow', restored);
  };
}
