/**
 * Warm areas: the parts of a page whose links are worth preparing while they are in view.
 * A page marks an area with data-bt-glance; data-bt-glance="first" marks the area a reader most
 * likely acts on next (results, a tab row), and its links are prepared before any other area's.
 */
export const GLANCE_AREA = '[data-bt-glance]';
export const FIRST_AREA = '[data-bt-glance="first"]';
export const GLANCE_LINKS = `${GLANCE_AREA} a[href]`;
export const inGlanceArea = (element:Element)=>!!element.closest(GLANCE_AREA);
/** 0 for a link in a first area, 1 for any other warm area. */
export const areaRank = (element:Element)=>element.closest(FIRST_AREA) ? 0 : 1;
/** Elements ordered first-area first, keeping page order inside each rank. */
export function byArea<T extends Element>(elements:Iterable<T>):T[] {
  return [...elements].map((element,index)=>({element,index,rank:areaRank(element)})).sort((a,b)=>a.rank-b.rank || a.index-b.index).map(entry=>entry.element);
}
