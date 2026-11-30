const EDITABLE = 'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="button"], [type="submit"], [type="reset"], [type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="color"])';

/** Fit the unzoomed visual viewport without mistaking browser bars or rotation
 * for an editing keyboard. Only the phone dock responds to that keyboard. */
export function fitVisualViewport(element: HTMLElement, view: Window = window) {
  const viewport = view.visualViewport, prior = element.style.maxBlockSize;
  if (!viewport) return () => {};
  const doc = view.document;
  let width = view.innerWidth, restingHeight = view.innerHeight, keyShown = false;
  const fit = () => {
    const height = Math.min(viewport.height, view.innerHeight);
    const unzoomed = viewport.scale === 1 && Number.isFinite(height) && height > 0;
    element.style.maxBlockSize = unzoomed ? `${height}px` : prior;
    if (width !== view.innerWidth) {width = view.innerWidth;restingHeight = view.innerHeight;}
    const editing = !!doc?.activeElement?.matches(EDITABLE);
    if (unzoomed && !editing && !keyShown) restingHeight = Math.max(restingHeight, view.innerHeight);
    const keyboard = unzoomed && editing && Math.max(restingHeight, view.innerHeight) - height > 100;
    if (keyboard !== keyShown) {keyShown = keyboard;element.toggleAttribute('data-bt-keyboard', keyboard);}
  };
  viewport.addEventListener('resize', fit);view.addEventListener('resize', fit);
  doc?.addEventListener('focusin', fit);doc?.addEventListener('focusout', fit);
  fit();
  return () => {
    viewport.removeEventListener('resize', fit);view.removeEventListener('resize', fit);
    doc?.removeEventListener('focusin', fit);doc?.removeEventListener('focusout', fit);
    if (keyShown) element.removeAttribute('data-bt-keyboard');
    element.style.maxBlockSize = prior;
  };
}
