'use client';

import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import { QueryClientContext, skipToken, useQuery, type Query, type QueryCache } from '@tanstack/react-query';
import { ANSWER_HELD_MS } from './policy';
import { usePageReadScope } from './provider';
import type { ReadScope } from './scope';
import { keptPageAnswer, optionsFor, type PageRead } from './definition';
/** Held data is drawn during refresh. Changed filters may keep only the exact
 * preceding cache entry while it still belongs to this live access scope. */
export function usePageRead<T>(read:PageRead<T>|null,{keep=false}:{keep?:boolean} = {}) {
  const scope = usePageReadScope(), options = read ? optionsFor(scope,read) : null;
  return useQuery<T>({queryKey:options?.queryKey ?? ['bt-page',scope.key,'none'],queryFn:options?.queryFn ?? skipToken,staleTime:options?.staleTime,gcTime:ANSWER_HELD_MS,retry:false,
    placeholderData:keep ? (answer,previous)=>keptPageAnswer(scope,answer,previous) : undefined});
}
export function refreshPageReads(scope:ReadScope) {if (scope.valid()) void scope.client.refetchQueries({type:'active',stale:true},{cancelRefetch:false});}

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
const unsubscribed = () => () => {};
/** Whether one of the page's own loads is being retried. Read through the context, so
 *  a header drawn outside a query provider never shows the line. */
export function useLoadRetrying(): boolean {
  const cache = useContext(QueryClientContext)?.getQueryCache();
  const subscribe = useMemo(() => (cache ? (change: () => void) => cache.subscribe(change) : unsubscribed), [cache]);
  const read = useCallback(() => (cache ? pageLoadRetrying(cache) : false), [cache]);
  return useSyncExternalStore(subscribe, read, () => false);
}
