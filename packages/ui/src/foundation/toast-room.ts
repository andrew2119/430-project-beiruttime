const RESTING = '[data-sonner-toast][data-mounted="true"]:not([data-removed="true"]):not([data-visible="false"])';
const WATCHED = ['data-front','data-mounted','data-removed','data-visible','data-expanded'];
function scrollFrame(node:HTMLElement):HTMLElement|null {
  for (let candidate:HTMLElement|null = node; candidate; candidate = candidate.parentElement) if (/auto|scroll/.test(getComputedStyle(candidate).overflowY) && candidate.scrollHeight > candidate.clientHeight + 1) return candidate;
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}
/** The space the resting notice stack covers above the viewport foot, or 0. */
export function stackReserve(region:HTMLElement, viewport:number):number {
  let top = Infinity;
  for (const item of region.querySelectorAll<HTMLElement>(RESTING)) top = Math.min(top,item.getBoundingClientRect().top);
  return top === Infinity ? 0 : Math.max(0,Math.ceil(viewport - top));
}
/** Keeps the page's last content clear of the notice stack. It measures after
 * each stack change and each finished transition, so a moving notice only
 * settles the reserve once it rests. */
export function reserveToastSpace(region:HTMLElement, content:()=>HTMLElement|null) {
  let owned:HTMLElement|null = null, original = '', frame:number|undefined;
  const restore = () => {if (owned) owned.style.paddingBlockEnd = original;};
  const measure = () => {
    frame = undefined;const target = content();if (!target) return;
    if (target !== owned) {restore();owned = target;original = target.style.paddingBlockEnd;}
    const scroll = scrollFrame(target), atFoot = !!scroll && scroll.scrollTop >= scroll.scrollHeight-scroll.clientHeight-1;
    restore();
    const base = Number.parseFloat(getComputedStyle(target).paddingBlockEnd) || 0, reserve = stackReserve(region,window.innerHeight);
    if (reserve) target.style.paddingBlockEnd = `${base + reserve}px`;
    if (atFoot && scroll) scroll.scrollTop = scroll.scrollHeight;
  };
  const schedule = () => {if (frame === undefined) frame = window.requestAnimationFrame(measure);};
  const watch = new MutationObserver(schedule);watch.observe(region,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:WATCHED});
  region.addEventListener('transitionend',schedule);window.addEventListener('resize',schedule);measure();
  return {measure,dispose:()=>{watch.disconnect();region.removeEventListener('transitionend',schedule);window.removeEventListener('resize',schedule);if (frame !== undefined) window.cancelAnimationFrame(frame);restore();owned = null;}};
}
