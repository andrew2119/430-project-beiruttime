'use client';

import { skipToken, useInfiniteQuery, type InfiniteData, type QueryKey } from '@tanstack/react-query';
import { ANSWER_HELD_MS } from './policy';
import { usePageReadScope } from './provider';
import type { ReadScope } from './scope';
import { asRouteWarmRead, keepPreviousAnswer, pagedOptionsFor, type KeepAnswer, type PagedRead } from './definition';

export { definePagedRead, type PagedRead } from './definition';

/**
 * A paged list on the same clock and warming as a single read. Its first page is
 * the one a pointer rest warms; later pages are asked only by the mounted list.
 * `standIn` draws a first page in the final shape while no kept answer exists, so
 * the list holds its height instead of growing when the answer lands.
 */
export function usePagedRead<T, P>(read: PagedRead<T, P> | null, {keep = false, standIn}: {keep?: KeepAnswer; standIn?: T} = {}) {
  const scope = usePageReadScope(), options = read ? pagedOptionsFor(scope, read) : null;
  return useInfiniteQuery<T, Error, InfiniteData<T, P>, QueryKey, P>({
    ...options,
    queryKey: options?.queryKey ?? ['bt-page', scope.key, 'none'],
    queryFn: options?.queryFn ?? skipToken,
    initialPageParam: options?.initialPageParam as P,
    getNextPageParam: options?.getNextPageParam ?? (() => undefined),
    gcTime: ANSWER_HELD_MS,
    placeholderData: read && (keep || standIn !== undefined)
      ? (answer, previous) => (keep ? keepPreviousAnswer(scope, read.key, keep, answer, previous) : undefined)
        ?? (standIn !== undefined ? {pages: [standIn], pageParams: [read.first]} : undefined)
      : undefined,
  });
}

/** Warms a paged list's first page, as a route's reads do on intent. */
export function warmPagedRead<T, P>(scope: ReadScope, read: PagedRead<T, P>): Promise<boolean> {
  return asRouteWarmRead(read).warmFirst(scope);
}
