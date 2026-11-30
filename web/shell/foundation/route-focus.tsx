'use client';

import { useEffect, type RefObject } from 'react';
import { usePathname } from 'next/navigation';
import { shellPath } from './path';

/** Focus only the committed destination, not its loading bars or a hidden tray. */
export function focusWhenReady(main: HTMLElement, doc: Document = document) {
  const view = doc.defaultView;
  if (!view) return () => {};
  let frame = 0, parked = false, live = true;
  const stop = () => {
    if (!live) return;
    live = false;
    view.cancelAnimationFrame(frame);observer.disconnect();
    doc.removeEventListener('keydown', stop, true);doc.removeEventListener('pointerdown', stop, true);
  };
  const tryFocus = () => {
    if (!live || !main.isConnected) return;
    const heading = main.querySelector<HTMLElement>('h1:not([data-bt-wait-heading])');
    if (!heading || heading.closest('[inert], [aria-hidden="true"]') || !heading.getClientRects().length
      || view.getComputedStyle(heading).visibility !== 'visible') {
      if (!parked && !main.closest('[inert], [aria-hidden="true"]') && main.getClientRects().length) {
        parked = true;main.focus({preventScroll: true});
      }
      return;
    }
    stop();
    heading.tabIndex = -1;
    heading.setAttribute('data-bt-heading-focus', '');
    heading.focus({preventScroll: true});
  };
  const observer = new MutationObserver(() => {view.cancelAnimationFrame(frame);frame = view.requestAnimationFrame(tryFocus);});
  observer.observe(doc.body, {childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['inert', 'aria-hidden', 'hidden', 'class', 'style']});
  doc.addEventListener('keydown', stop, true);doc.addEventListener('pointerdown', stop, true);
  frame = view.requestAnimationFrame(tryFocus);
  return stop;
}

export function FoundationRouteFocus({main}: {main?: RefObject<HTMLElement | null>}) {
  const path = shellPath(usePathname() ?? '/');
  useEffect(() => {
    const target = main?.current ?? document.getElementById('main-content');
    if (!target || window.location.hash || document.activeElement?.matches('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
    return focusWhenReady(target);
  }, [path, main]);
  return null;
}
