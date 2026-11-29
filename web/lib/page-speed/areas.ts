/** Each glance area registers itself (`ref={glanceArea}`); the engine watches only
 * these roots, never the whole document. Mark a page's own views with
 * `data-glance-own` so they lead the first batch. */
const areas = new Set<Element>();
let changed: (() => void) | null = null;

export function glanceArea(el: Element | null): (() => void) | undefined {
  if (!el) return undefined;
  areas.add(el);
  changed?.();
  return () => {
    areas.delete(el);
    changed?.();
  };
}

export function watchGlanceAreas(run: () => void): {areas: ReadonlySet<Element>; stop: () => void} {
  changed = run;
  return {
    areas,
    stop: () => {
      if (changed === run) changed = null;
    },
  };
}
