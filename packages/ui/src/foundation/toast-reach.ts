import { inToastRegion } from './surface-context';
import { markMotionInput } from '../motion-tokens';

/** Alt+T reaches the notice stack even while a modal window traps focus. The
 * first press is held back until the bridge has paused the modal focus owner;
 * `enter` then hands the same shortcut to the library, which moves focus into
 * the stack. Pointer actions never release the bridge. */
export function attachToastReach(region:()=>HTMLElement|null,change:(reaching:boolean)=>void) {
  let on = false, replaying = false, cameFrom:HTMLElement|null = null, watch:MutationObserver|undefined, returnTimer:number|undefined, settleTimer:number|undefined;
  const set = (next:boolean) => {
    if (on === next) return;
    on = next;watch?.disconnect();watch = undefined;change(next);
    if (!next) {cameFrom = null;return;}
    watch = new MutationObserver(()=>{
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      if (cameFrom?.isConnected) cameFrom.focus({preventScroll:true});else set(false);
    });
    watch.observe(document.body,{childList:true,subtree:true});
  };
  const clear = (timer:number|undefined) => {if (timer !== undefined) window.clearTimeout(timer);};
  const pointer = (event:PointerEvent) => {const own = region();if (event.target instanceof Element && own?.contains(event.target)) markMotionInput(own,'pointer');};
  const mouse = (event:MouseEvent) => {if (inToastRegion(event.target) && document.activeElement?.closest('[role="dialog"],[role="alertdialog"]') && !inToastRegion(document.activeElement)) event.preventDefault();};
  const inside = (event:FocusEvent) => {if (!inToastRegion(event.target)) set(false);};
  const enter = () => {
    if (!on) return;
    replaying = true;
    try {document.dispatchEvent(new KeyboardEvent('keydown',{altKey:true,code:'KeyT',key:'t',bubbles:true}));} finally {replaying = false;}
    clear(settleTimer);
    settleTimer = window.setTimeout(()=>{settleTimer = undefined;if (!inToastRegion(document.activeElement)) set(false);},0);
  };
  const key = (event:KeyboardEvent) => {
    if (replaying) return;
    if (event.altKey && event.code === 'KeyT') {
      const own = region();
      if (!own?.querySelector('[data-sonner-toast]')) return;
      // The shortcut never types its character and waits for the bridge.
      event.preventDefault();event.stopPropagation();markMotionInput(own,'keyboard');
      if (on) {enter();return;}
      const active = document.activeElement;cameFrom = active instanceof HTMLElement && !inToastRegion(active) ? active : null;
      set(true);
    } else if (on && event.key === 'Escape' && inToastRegion(document.activeElement)) {
      // Escape leaves the stack without closing the window underneath it.
      event.preventDefault();const back = cameFrom;clear(returnTimer);
      returnTimer = window.setTimeout(()=>{returnTimer = undefined;if (!inToastRegion(document.activeElement)) return;if (back?.isConnected) back.focus({preventScroll:true});else set(false);},0);
    }
  };
  window.addEventListener('pointerdown',pointer,true);window.addEventListener('mousedown',mouse,true);window.addEventListener('focusin',inside,true);window.addEventListener('keydown',key,true);
  return {
    enter,
    dispose:()=>{watch?.disconnect();clear(returnTimer);clear(settleTimer);window.removeEventListener('pointerdown',pointer,true);window.removeEventListener('mousedown',mouse,true);window.removeEventListener('focusin',inside,true);window.removeEventListener('keydown',key,true);},
  };
}
