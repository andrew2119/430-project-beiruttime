import type { Query, QueryKey } from '@tanstack/react-query';
import { ANSWER_FRESH_MS, ANSWER_HELD_MS, FOLLOW, FRESH, type FollowClock, type FreshClock } from './policy';
import type { ReadScope } from './scope';
export { FOLLOW, FRESH, type FollowClock, type FreshClock };
export type PageRead<T> = Readonly<{key:QueryKey;ask:(signal:AbortSignal)=>Promise<T>;warm:'safe'|'open-only';fresh:number}>;
/** A read answered page by page. Every view of it, and a warm, share the first page and how the next is found. */
/** ask and next are written as methods so any paged read can stand where a paged read of unknown pages is expected. */
export type PagedRead<T,P> = Readonly<{key:QueryKey;ask(signal:AbortSignal,page:P):Promise<T>;first:P;next(last:T,all:T[]):P|undefined|null;warm:'safe'|'open-only';fresh:number;paged:true}>;
export type AnyPageRead = PageRead<unknown>|PagedRead<unknown,unknown>;
/** One freshness clock per read: a clock name from the policy, or an exact time no longer than the list clock. */
function clock(fresh:number|FreshClock|undefined) {
  const value = fresh === undefined ? ANSWER_FRESH_MS : typeof fresh === 'string' ? (Object.hasOwn(FRESH,fresh) ? FRESH[fresh] : NaN) : fresh;
  if (!Number.isFinite(value) || value < 0 || value > ANSWER_FRESH_MS) throw new Error('Invalid page read policy');
  return value;
}
function questionKey(key:unknown):QueryKey {
  if (!Array.isArray(key) || !key.length || typeof key[0] !== 'string' || !key[0]) throw new Error('A page read needs a stable question key');
  return Object.freeze([...key]);
}
const warmPolicy = (warm:unknown)=>{if (!['safe','open-only'].includes(warm as string)) throw new Error('Invalid page read policy');};
/** Intent and the mounted view share exactly one question, key and call. */
export function definePageRead<A extends unknown[],T>(spec:{key:(...args:A)=>QueryKey;ask:(signal:AbortSignal,...args:A)=>Promise<T>;warm:'safe'|'open-only';fresh?:number|FreshClock}) {
  const fresh = clock(spec.fresh), {key:question,ask,warm} = spec;warmPolicy(warm);
  return (...args:A):PageRead<T>=>Object.freeze({key:questionKey(question(...args)),ask:(signal:AbortSignal)=>ask(signal,...args),warm,fresh});
}
export function definePagedRead<A extends unknown[],T,P>(spec:{key:(...args:A)=>QueryKey;ask:(signal:AbortSignal,page:P,...args:A)=>Promise<T>;first:P;next:(last:T,all:T[])=>P|undefined|null;warm:'safe'|'open-only';fresh?:number|FreshClock}) {
  const fresh = clock(spec.fresh), {key:question,ask,first,next,warm} = spec;warmPolicy(warm);
  return (...args:A):PagedRead<T,P>=>Object.freeze({key:questionKey(question(...args)),ask:(signal:AbortSignal,page:P)=>ask(signal,page,...args),first,next,warm,fresh,paged:true as const});
}
export const isPagedRead = (read:AnyPageRead):read is PagedRead<unknown,unknown> => 'paged' in read && read.paged === true;
const guarded = <T,>(scope:ReadScope,ask:(signal:AbortSignal)=>Promise<T>)=>async({signal}:{signal:AbortSignal})=>{
  if (!scope.valid() || signal.aborted) throw new Error('Page access changed');
  const answer = await ask(signal);
  if (!scope.valid() || signal.aborted) throw new Error('Page access changed');
  return answer;
};
export function optionsFor<T>(scope:ReadScope,read:PageRead<T>) {
  return {queryKey:['bt-page',scope.key,...read.key],queryFn:guarded(scope,read.ask),staleTime:read.fresh,gcTime:ANSWER_HELD_MS,retry:false as const};
}
export function pagedOptionsFor<T,P>(scope:ReadScope,read:PagedRead<T,P>) {
  return {queryKey:['bt-page',scope.key,'paged',...read.key],queryFn:({signal,pageParam}:{signal:AbortSignal;pageParam?:unknown})=>guarded(scope,s=>read.ask(s,pageParam as P))({signal}),
    initialPageParam:read.first,getNextPageParam:(last:T,all:T[])=>read.next(last,all) ?? undefined,staleTime:read.fresh,gcTime:ANSWER_HELD_MS,retry:false as const};
}
export function keptPageAnswer<T>(scope:ReadScope,answer:T|undefined,previous:Pick<Query,'queryKey'|'queryHash'>|undefined):T|undefined {
  return scope.valid() && previous?.queryKey[1] === scope.key && scope.client.getQueryCache().get(previous.queryHash) === previous ? answer : undefined;
}
/** A view on screen whose read failed asks again from its own retry; a warm never asks behind it. */
export function failedOnScreen(scope:ReadScope,queryKey:QueryKey) {
  const query = scope.client.getQueryCache().find({queryKey,exact:true});
  return !!query && query.state.status === 'error' && query.getObserversCount() > 0;
}
/** A page read some view on screen is waiting for. A warm with no view yet is background work. */
export const isPageLoad = (query:Pick<Query,'queryKey'|'getObserversCount'>) => query.queryKey[0] === 'bt-page' && query.getObserversCount() > 0;
export function warmPageRead<T>(scope:ReadScope,read:PageRead<T>):Promise<void> {
  if (!scope.valid() || read.warm !== 'safe') return Promise.resolve();
  const options = optionsFor(scope,read);
  return failedOnScreen(scope,options.queryKey) ? Promise.resolve() : scope.client.prefetchQuery(options);
}
/** Only the first page is warmed; later pages are asked when the reader moves on. */
export function warmPagedRead<T,P>(scope:ReadScope,read:PagedRead<T,P>):Promise<void> {
  if (!scope.valid() || read.warm !== 'safe') return Promise.resolve();
  const options = pagedOptionsFor(scope,read);
  return failedOnScreen(scope,options.queryKey) ? Promise.resolve() : scope.client.prefetchInfiniteQuery<T,Error,T,QueryKey,P>(options);
}
export function warmAnyRead(scope:ReadScope,read:AnyPageRead):Promise<void> {return isPagedRead(read) ? warmPagedRead(scope,read) : warmPageRead(scope,read);}
