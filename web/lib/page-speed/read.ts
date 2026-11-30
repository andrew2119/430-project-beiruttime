'use client';

import { skipToken, useInfiniteQuery, useQuery, type InfiniteData, type Query, type QueryKey } from '@tanstack/react-query';
import { ANSWER_HELD_MS } from './policy';
import { usePageReadScope } from './provider';
import type { ReadScope } from './scope';
import { foregroundRead, keptPageAnswer, optionsFor, pagedOptionsFor, type PageRead, type PagedRead } from './definition';

type KeepAnswer = boolean | ((previousKey: QueryKey, nextKey: QueryKey) => boolean);
function compatible(keep: KeepAnswer, previous: QueryKey, next: QueryKey) {
  if (typeof keep === 'function') return keep(previous, next);
  // The original boolean call sites are pagination, not resource changes.
  return keep && next.length > 1 && previous.length === next.length
    && previous.slice(0, -1).every((value, at) => Object.is(value, next[at]))
    && typeof previous.at(-1) === 'number' && typeof next.at(-1) === 'number';
}
function keepPrevious<T>(scope: ReadScope, key: QueryKey, keep: KeepAnswer) {
  return (answer: T | undefined, previous: Pick<Query, 'queryKey' | 'queryHash'> | undefined) =>
    previous && compatible(keep, previous.queryKey.slice(2), key) ? keptPageAnswer(scope, answer, previous) : undefined;
}

/** A previous answer needs both a compatible key and a still-held live scope. */
export function usePageRead<T>(read: PageRead<T> | null, {keep = false}: {keep?: KeepAnswer} = {}) {
  const scope = usePageReadScope(), options = read ? optionsFor(scope, read) : null;
  return useQuery<T>({
    ...options,
    queryKey: options?.queryKey ?? ['bt-page', scope.key, 'none'],
    queryFn: options?.queryFn ?? skipToken,
    gcTime: ANSWER_HELD_MS,
    placeholderData: read && keep ? keepPrevious<T>(scope, read.key, keep) : undefined,
  });
}
export function usePagedRead<T, P>(read: PagedRead<T, P> | null, {keep = false}: {keep?: KeepAnswer} = {}) {
  const scope = usePageReadScope(), options = read ? pagedOptionsFor(scope, read) : null;
  return useInfiniteQuery<T, Error, InfiniteData<T, P>, QueryKey, P>({
    ...options,
    queryKey: options?.queryKey ?? ['bt-page', scope.key, 'none'],
    queryFn: options?.queryFn ?? skipToken,
    initialPageParam: options?.initialPageParam as P,
    getNextPageParam: options?.getNextPageParam ?? (() => undefined),
    gcTime: ANSWER_HELD_MS,
    placeholderData: read && keep ? keepPrevious<InfiniteData<T, P>>(scope, read.key, keep) : undefined,
  });
}
export function isPageRetrying(result: {data: unknown; isFetching: boolean; failureCount: number}, read: {background?: boolean}) {
  return !read.background && result.data === undefined && result.isFetching && result.failureCount > 0;
}
export function refreshPageReads(scope: ReadScope) {
  if (!scope.valid()) return;
  void scope.client.refetchQueries({type: 'active', stale: true, predicate: query =>
    query.state.data !== undefined && foregroundRead(query)}, {cancelRefetch: false});
}
