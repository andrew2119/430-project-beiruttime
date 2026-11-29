/** Cap the CSS dvh frame to the unzoomed visual viewport while a keyboard or
 * browser bar takes space. This is measured layout, never authored motion;
 * zoom keeps its native canvas and the previous inline cap is restored. */
export function fitVisualViewport(element:HTMLElement,view:Window = window) {
  const viewport = view.visualViewport, prior = element.style.maxBlockSize;
  if (!viewport) return ()=>{};
  const fit = ()=>{
    const height = Math.min(viewport.height,view.innerHeight);
    element.style.maxBlockSize = viewport.scale === 1 && Number.isFinite(height) && height > 0 ? `${height}px` : prior;
  };
  viewport.addEventListener('resize',fit);view.addEventListener('resize',fit);fit();
  return ()=>{viewport.removeEventListener('resize',fit);view.removeEventListener('resize',fit);element.style.maxBlockSize = prior;};
}

const TYPING = 'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"]),textarea,[contenteditable="true"]';
/** Mark the document while a phone's software keyboard covers the bottom of the
 * visual viewport, so bars pinned there step aside instead of riding above it. */
export function watchKeyboard(view:Window = window) {
  const viewport = view.visualViewport, root = view.document.documentElement, media = view.matchMedia('(max-width: 850px)');
  if (!viewport) return ()=>{};
  const check = ()=>{
    const typing = view.document.activeElement?.matches(TYPING) ?? false;
    root.toggleAttribute('data-keyboard-open',media.matches && typing && viewport.scale === 1 && viewport.height < view.innerHeight * 0.8);
  };
  viewport.addEventListener('resize',check);view.document.addEventListener('focusin',check);view.document.addEventListener('focusout',check);media.addEventListener('change',check);check();
  return ()=>{viewport.removeEventListener('resize',check);view.document.removeEventListener('focusin',check);view.document.removeEventListener('focusout',check);media.removeEventListener('change',check);root.removeAttribute('data-keyboard-open');};
}
