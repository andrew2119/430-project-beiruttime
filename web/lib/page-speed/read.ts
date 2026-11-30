'use client';

import { skipToken, useInfiniteQuery, useQueries, useQuery, type InfiniteData, type QueryKey } from '@tanstack/react-query';
import { ANSWER_HELD_MS } from './policy';
import { usePageReadScope } from './provider';
import type { ReadScope } from './scope';
import { FOLLOW, keptPageAnswer, optionsFor, pagedOptionsFor, type FollowClock, type PageRead, type PagedRead } from './definition';
export type ReadView = {
  /** Draw the exact preceding answer while changed filters ask again. */
  keep?:boolean;
  /** Ask again on this clock, and when the window or the network comes back, while the view stays open. */
  follow?:FollowClock|false;
  /** Draw only an answer some other view already holds; this view never asks. */
  held?:boolean;
  /** Without a clock, still ask again when the window or the network comes back. */
  back?:boolean;
};
/** How a view asks again while it stays open: on its clock, or only when the window or network returns. */
export const following = (follow:FollowClock|false|undefined,back=false)=>follow ? {refetchInterval:FOLLOW[follow],refetchOnWindowFocus:true,refetchOnReconnect:true} : back ? {refetchOnWindowFocus:true,refetchOnReconnect:true} : {};
/** Held data is drawn during refresh. Changed filters may keep only the exact
 * preceding cache entry while it still belongs to this live access scope. */
export function usePageRead<T>(read:PageRead<T>|null,{keep=false,follow,held=false,back=false}:ReadView = {}) {
  const scope = usePageReadScope(), options = read ? optionsFor(scope,read) : null;
  return useQuery<T>({queryKey:options?.queryKey ?? ['bt-page',scope.key,'none'],queryFn:options?.queryFn ?? skipToken,staleTime:options?.staleTime,gcTime:ANSWER_HELD_MS,retry:false,
    enabled:held ? false : undefined,...following(held ? false : follow,!held && back),
    placeholderData:keep ? (answer,previous)=>keptPageAnswer(scope,answer,previous) : undefined});
}
/** Several answers of one kind side by side, each under the key its own page would use. */
export function usePageReads<T>(reads:readonly PageRead<T>[],{follow}:Pick<ReadView,'follow'> = {}) {
  const scope = usePageReadScope();
  return useQueries({queries:reads.map(read=>({...optionsFor(scope,read),...following(follow)}))});
}
/** A list asked page by page. The first page is the one a warm may already hold. */
export function usePagedRead<T,P>(read:PagedRead<T,P>,{follow}:Pick<ReadView,'follow'> = {}) {
  const scope = usePageReadScope();
  return useInfiniteQuery<T,Error,InfiniteData<T,P>,QueryKey,P>({...pagedOptionsFor(scope,read),...following(follow)});
}
export function refreshPageReads(scope:ReadScope) {if (scope.valid()) void scope.client.refetchQueries({type:'active',stale:true},{cancelRefetch:false});}
/** A page coming back on screen asks again only for the answers it shows that have aged past their clock. */
export function refreshShownReads(scope:ReadScope) {
  if (scope.valid()) void scope.client.refetchQueries({type:'active',stale:true,predicate:query=>query.queryKey[0] === 'bt-page' && query.state.data !== undefined},{cancelRefetch:false});
}
