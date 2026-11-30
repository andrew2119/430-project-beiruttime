'use client';

import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { Query, QueryCache } from '@tanstack/react-query';

/** The mark for a load the shell runs beside every page (a count in the navigation,
 *  say): pass it as a query's `meta`, and its retries never raise the page's line. */
export const BACKGROUND_LOAD = { background: true } as const;
/** A load the page itself shows: some active viewer of it is not marked as background. */
export function isPageLoad(query: Query): boolean {
  return query.observers.some(observer => {
    const enabled = observer.options.enabled;
    const active = typeof enabled === 'function' ? enabled(query) : enabled !== false;
    return active && observer.options.meta?.background !== true;
  });
}
/** A load with nothing to show yet that has failed at least once and is trying again. */
export function isLoadRetrying(query: Query): boolean {
  const { data, fetchStatus, fetchFailureCount } = query.state;
  return data === undefined && fetchStatus === 'fetching' && fetchFailureCount > 0;
}
/** Whether any of the page's own active loads is being retried, read from the cache. */
export const pageLoadRetrying = (cache: QueryCache) => cache.findAll({ type: 'active', predicate: isPageLoad }).some(isLoadRetrying);

const LoadRetrying = createContext(false);
/** Whether one of the page's own loads is being retried. A header drawn outside the
 *  page scope never shows the line. */
export const useLoadRetrying = () => useContext(LoadRetrying);
/** Follows `cache` and tells every header inside whether a page load is being retried;
 *  the server's first draw is always quiet. */
export function LoadRetryingScope({ cache, children }: { cache: QueryCache; children: ReactNode }) {
  const subscribe = useCallback((change: () => void) => cache.subscribe(change), [cache]);
  const read = useCallback(() => pageLoadRetrying(cache), [cache]);
  const retrying = useSyncExternalStore(subscribe, read, () => false);
  return <LoadRetrying value={retrying}>{children}</LoadRetrying>;
}
