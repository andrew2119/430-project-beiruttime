'use client';

import { skipToken, useQueries, useQuery } from '@tanstack/react-query';
import { isPageLoad } from '@/lib/background-load';
import { ANSWER_HELD_MS } from './policy';
import { usePageReadScope } from './provider';
import type { ReadScope } from './scope';
import { keepPreviousAnswer, optionsFor, scopeReference, type KeepAnswer, type PageRead } from './definition';

export { usePagedRead } from './paged';

/** A previous answer needs both a compatible key and a still-held live scope. */
export function usePageRead<T>(read: PageRead<T> | null, {keep = false}: {keep?: KeepAnswer} = {}) {
  const scope = usePageReadScope(), options = read ? optionsFor(scope, read) : null;
  return useQuery<T>({
    ...options,
    queryKey: options?.queryKey ?? ['bt-page', scope.key, 'none'],
    queryFn: options?.queryFn ?? skipToken,
    gcTime: ANSWER_HELD_MS,
    placeholderData: read && keep ? (answer, previous) => keepPreviousAnswer(scope, read.key, keep, answer, previous) : undefined,
  });
}

/** Several reads of one kind on one view (a comparison), each on the same clock as its single read. */
export function usePageReads<T>(reads: readonly PageRead<T>[]) {
  const scope = usePageReadScope();
  return useQueries({queries: reads.map(read => ({...optionsFor(scope, read), gcTime: ANSWER_HELD_MS}))});
}

export function isPageRetrying(result: {data: unknown; isFetching: boolean; failureCount: number}, read: {background?: boolean}) {
  return !read.background && result.data === undefined && result.isFetching && result.failureCount > 0;
}

/** What is on screen and no longer fresh is asked again behind the content; the shell's own loads are left alone. */
export function refreshPageReads(scope: ReadScope) {
  if (!scope.valid()) return;
  void scope.client.refetchQueries({type: 'active', stale: true, predicate: query =>
    query.state.data !== undefined && isPageLoad(query)}, {cancelRefetch: false});
}


/** The page's side of scopeReference: null while rendering on the server, where no
 * reference is made and the read waits for the browser. */
export function useScopeReference(key: string, saved: () => string | null): string | null {
  const scope = usePageReadScope();
  return typeof window === 'undefined' ? null : scopeReference(scope, key, saved());
}
