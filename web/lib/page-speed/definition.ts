import type { Query, QueryKey } from '@tanstack/react-query';
import { ANSWER_FRESH_MS, ANSWER_HELD_MS } from './policy';
import type { ReadScope } from './scope';

type ReadPolicy = Readonly<{
  key: QueryKey;
  warm: 'safe' | 'open-only';
  fresh: number;
  retry?: (error: Error) => boolean;
  background?: boolean;
}>;
type PolicySpec<A extends unknown[]> = Omit<ReadPolicy, 'key' | 'fresh'> & {key: (...args: A) => QueryKey; fresh?: number};
export type PageRead<T> = ReadPolicy & Readonly<{ask: (signal: AbortSignal) => Promise<T>}>;
export type PagedRead<T, P> = ReadPolicy & Readonly<{
  ask: (signal: AbortSignal, page: P) => Promise<T>;
  first: P;
  next: (last: T, all: T[]) => P | null | undefined;
}>;

function definePolicy<A extends unknown[]>({key: question, warm, fresh = ANSWER_FRESH_MS, retry, background}: PolicySpec<A>) {
  if (!Number.isFinite(fresh) || fresh < 0 || fresh > ANSWER_FRESH_MS || !['safe', 'open-only'].includes(warm)) throw new Error('Invalid page read policy');
  return (...args: A): ReadPolicy => {
    const key = question(...args);
    if (!Array.isArray(key) || !key.length || typeof key[0] !== 'string' || !key[0]) throw new Error('A page read needs a stable question key');
    return {key: Object.freeze([...key]), warm, fresh, retry, background};
  };
}

/** Intent and the mounted view share exactly one question, key and call. */
export function definePageRead<A extends unknown[], T>(spec: PolicySpec<A> & {ask: (signal: AbortSignal, ...args: A) => Promise<T>}) {
  const policy = definePolicy(spec), {ask} = spec;
  return (...args: A): PageRead<T> => Object.freeze({...policy(...args), ask: (signal: AbortSignal) => ask(signal, ...args)});
}

export function definePagedRead<A extends unknown[], T, P>(spec: PolicySpec<A> & Pick<PagedRead<T, P>, 'first' | 'next'> & {ask: (signal: AbortSignal, page: P, ...args: A) => Promise<T>}) {
  const policy = definePolicy(spec), {ask, first, next} = spec;
  return (...args: A): PagedRead<T, P> => Object.freeze({...policy(...args), first, next, ask: (signal: AbortSignal, page: P) => ask(signal, page, ...args)});
}

async function askInScope<T>(scope: ReadScope, signal: AbortSignal, ask: () => Promise<T>) {
  if (!scope.valid() || signal.aborted) throw new Error('Page access changed');
  const answer = await ask();
  if (!scope.valid() || signal.aborted) throw new Error('Page access changed');
  return answer;
}

/** Shared keys can have both tray and independent-region observers. */
export function foregroundRead(query: Query): boolean {
  return query.observers.some(({options}) => {
    if (options.meta?.pageBackground === true) return false;
    return typeof options.enabled === 'function' ? options.enabled(query) : options.enabled !== false;
  });
}

function queryPolicy(scope: ReadScope, read: ReadPolicy, speculative: boolean) {
  return {
    queryKey: ['bt-page', scope.key, ...read.key],
    staleTime: read.fresh,
    gcTime: ANSWER_HELD_MS,
    retry: speculative || !read.retry ? false as const : (count: number, error: Error) => count === 0 && scope.valid() && !!read.retry?.(error),
    meta: {pageBackground: !!read.background},
  };
}
export function optionsFor<T>(scope: ReadScope, read: PageRead<T>, speculative = false) {
  return {...queryPolicy(scope, read, speculative), queryFn: ({signal}: {signal: AbortSignal}) => askInScope(scope, signal, () => read.ask(signal))};
}
export function pagedOptionsFor<T, P>(scope: ReadScope, read: PagedRead<T, P>, speculative = false) {
  return {
    ...queryPolicy(scope, read, speculative),
    initialPageParam: read.first,
    getNextPageParam: read.next,
    queryFn: ({signal, pageParam}: {signal: AbortSignal; pageParam: P}) => askInScope(scope, signal, () => read.ask(signal, pageParam)),
  };
}

export function keptPageAnswer<T>(scope: ReadScope, answer: T | undefined, previous: Pick<Query, 'queryKey' | 'queryHash'> | undefined): T | undefined {
  return scope.valid() && previous?.queryKey[1] === scope.key && scope.client.getQueryCache().get(previous.queryHash) === previous ? answer : undefined;
}

export function warmPageRead<T>(scope: ReadScope, read: PageRead<T>): Promise<void> {
  if (!scope.valid() || read.warm !== 'safe') return Promise.resolve();
  return scope.client.prefetchQuery(optionsFor(scope, read, true));
}

export type RouteWarmRead = Readonly<{warmFirst: (scope: ReadScope) => Promise<boolean>}>;
export function asRouteWarmRead<T, P>(read: PagedRead<T, P>): RouteWarmRead {
  return Object.freeze({warmFirst: async (scope: ReadScope) => {
    if (!scope.valid() || read.warm !== 'safe') return false;
    const options = pagedOptionsFor(scope, read, true);
    const current = scope.client.getQueryState(options.queryKey);
    // The mounted owner alone refreshes a held cursor chain. A first-page
    // request against its existing key would otherwise replace that chain.
    if (current?.data !== undefined || current && current.fetchStatus !== 'idle') return true;
    await scope.client.prefetchInfiniteQuery({...options, pages: 1});
    return true;
  }});
}
