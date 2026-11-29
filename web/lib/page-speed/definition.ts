import type { Query, QueryKey } from '@tanstack/react-query';
import { BACKGROUND_LOAD, isPageLoad } from '@/lib/background-load';
import { ANSWER_FRESH_MS, ANSWER_HELD_MS } from './policy';
import type { ReadScope } from './scope';

type ReadPolicy = Readonly<{
  key: QueryKey;
  warm: 'safe' | 'open-only';
  fresh: number;
  retry?: (error: Error) => boolean;
  background?: boolean;
  /** A shown answer that changes on its own is asked again at this pace while the tab is visible; the reason is required. */
  refresh?: Readonly<{every: number; why: string}>;
}>;
type PolicySpec<A extends unknown[]> = Omit<ReadPolicy, 'key' | 'fresh'> & {key: (...args: A) => QueryKey; fresh?: number};
export type PageRead<T> = ReadPolicy & Readonly<{ask: (signal: AbortSignal) => Promise<T>}>;
export type PagedRead<T, P> = ReadPolicy & Readonly<{
  ask: (signal: AbortSignal, page: P) => Promise<T>;
  first: P;
  next: (last: T, all: T[]) => P | null | undefined;
}>;

function definePolicy<A extends unknown[]>({key: question, warm, fresh = ANSWER_FRESH_MS, retry, background, refresh}: PolicySpec<A>) {
  if (!Number.isFinite(fresh) || fresh < 0 || fresh > ANSWER_FRESH_MS || !['safe', 'open-only'].includes(warm)) throw new Error('Invalid page read policy');
  if (refresh && (!Number.isFinite(refresh.every) || refresh.every < 1_000 || !refresh.why.trim())) throw new Error('A page read refresh needs a pace and a reason');
  return (...args: A): ReadPolicy => {
    const key = question(...args);
    if (!Array.isArray(key) || !key.length || typeof key[0] !== 'string' || !key[0]) throw new Error('A page read needs a stable question key');
    return {key: Object.freeze([...key]), warm, fresh, retry, background, refresh};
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

/** Shared keys can have both tray and independent-region observers; the page's own viewer decides. */
export const foregroundRead: (query: Query) => boolean = isPageLoad;

function queryPolicy(scope: ReadScope, read: ReadPolicy, speculative: boolean) {
  return {
    queryKey: ['bt-page', scope.key, ...read.key],
    staleTime: read.fresh,
    gcTime: ANSWER_HELD_MS,
    retry: speculative || !read.retry ? false as const : (count: number, error: Error) => count === 0 && scope.valid() && !!read.retry?.(error),
    meta: {...(read.background ? BACKGROUND_LOAD : {})},
  };
}
export function optionsFor<T>(scope: ReadScope, read: PageRead<T>, speculative = false) {
  return {...queryPolicy(scope, read, speculative), refetchInterval: speculative ? undefined : read.refresh?.every, queryFn: ({signal}: {signal: AbortSignal}) => askInScope(scope, signal, () => read.ask(signal))};
}
export function pagedOptionsFor<T, P>(scope: ReadScope, read: PagedRead<T, P>, speculative = false) {
  return {
    ...queryPolicy(scope, read, speculative),
    refetchInterval: speculative ? undefined : read.refresh?.every,
    initialPageParam: read.first,
    getNextPageParam: read.next,
    // The paged query hands every page call the param it chose for that page: the first or one `next` gave.
    queryFn: ({signal, pageParam}: {signal: AbortSignal; pageParam?: unknown}) => askInScope(scope, signal, () => read.ask(signal, pageParam as P)),
  };
}

export function keptPageAnswer<T>(scope: ReadScope, answer: T | undefined, previous: Pick<Query, 'queryKey' | 'queryHash'> | undefined): T | undefined {
  return scope.valid() && previous?.queryKey[1] === scope.key && scope.client.getQueryCache().get(previous.queryHash) === previous ? answer : undefined;
}

export function warmPageRead<T>(scope: ReadScope, read: PageRead<T>): Promise<void> {
  if (!scope.valid() || read.warm !== 'safe') return Promise.resolve();
  return scope.client.prefetchQuery(optionsFor(scope, read, true));
}

/** The answer a warm chain needs to ask its next question: the held answer while fresh, else one request. */
export function pageAnswer<T>(scope: ReadScope, read: PageRead<T>): Promise<T | undefined> {
  if (!scope.valid() || read.warm !== 'safe') return Promise.resolve(undefined);
  return scope.client.fetchQuery(optionsFor(scope, read, true)).catch(() => undefined);
}

export type KeepAnswer = boolean | ((previousKey: QueryKey, nextKey: QueryKey) => boolean);
function compatible(keep: KeepAnswer, previous: QueryKey, next: QueryKey) {
  if (typeof keep === 'function') return keep(previous, next);
  // The original boolean call sites are pagination, not resource changes.
  return keep && next.length > 1 && previous.length === next.length
    && previous.slice(0, -1).every((value, at) => Object.is(value, next[at]))
    && typeof previous.at(-1) === 'number' && typeof next.at(-1) === 'number';
}
/** A previous answer needs both a compatible key and a still-held live scope. */
export function keepPreviousAnswer<T>(scope: ReadScope, key: QueryKey, keep: KeepAnswer, answer: T | undefined, previous: Pick<Query, 'queryKey' | 'queryHash'> | undefined): T | undefined {
  return previous && compatible(keep, previous.queryKey.slice(2), key) ? keptPageAnswer(scope, answer, previous) : undefined;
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

/** What a page's reads receive when its link is glanced at or opened: the shared
 * scope, the person, the matched route and params, the address query and how strong the intent is. */
export type PageReadsContext = Readonly<{
  scope: ReadScope;
  /** The signed-in person's access fingerprint, null for a guest, read at the warm. */
  person: string | null;
  route: string;
  params: Readonly<Record<string, string>>;
  query: URLSearchParams;
  depth: 'glance' | 'open';
}>;
export type PageReads = (context: PageReadsContext) => Promise<unknown> | void;

const REFERENCE = /^[a-zA-Z0-9-]{1,80}$/;
const HELD_REFERENCES = 64;
const references = new WeakMap<ReadScope, {held: Map<string, string>; given: Set<string>}>();
/** An opaque reference a warm and its page must share (one operation id per subject),
 * held for the access scope's life. A saved reference (from the address) is taken only
 * while it is well formed and was never given to another key in this scope. */
export function scopeReference(scope: ReadScope, key: string, saved: string | null = null): string {
  let memory = references.get(scope);
  if (!memory) {memory = {held: new Map(), given: new Set()};references.set(scope, memory);}
  const current = memory.held.get(key);
  if (current) return current;
  const reference = saved && REFERENCE.test(saved) && !memory.given.has(saved) ? saved : crypto.randomUUID();
  if (memory.held.size >= HELD_REFERENCES) memory.held.delete(memory.held.keys().next().value!);
  memory.held.set(key, reference);memory.given.add(reference);
  return reference;
}
