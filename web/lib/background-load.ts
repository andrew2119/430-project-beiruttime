import type { Query } from '@tanstack/react-query';

/** The mark a shell or dock load carries so it never counts as the page's own. */
export const BACKGROUND_LOAD = Object.freeze({background: true} as const);

/**
 * A load the page itself shows: some active viewer of it does not carry the mark.
 * Judged per viewer, because a query's own options are those of whichever viewer
 * drew last, so a read a dock and the page under it both show is the page's.
 * The one rule for refreshing a shown view and for the settle wait.
 */
export function isPageLoad(query: Query): boolean {
  return query.observers.some(observer => {
    const enabled = observer.options.enabled;
    const active = typeof enabled === 'function' ? enabled(query) : enabled !== false;
    return active && observer.options.meta?.background !== true;
  });
}
