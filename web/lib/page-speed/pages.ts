/**
 * The page table: every page the site declares (web/shell/foundation/page-registry.ts),
 * by its route, with the reads the engine asks ahead of the press that opens it
 * (./engine.ts). Each page's reads are loaded on demand from here, so the table adds
 * no page's reads to any first load; the reads are the page's own definitions, kept
 * beside the page, so a warm and the page share one held answer.
 *
 * An entry is one of:
 *  - `reads`: the page's first reads, asked on intent;
 *  - `reads: null` with `why`: the page reads nothing of its own; its code is fetched;
 *  - `own`: the page's code is fetched in full and its own view still asks its reads;
 *    the area moves onto a loader here in its own change, and this kind is gone when
 *    the last one has;
 *  - `warm: false` with `why`: an address that is never fetched ahead.
 */
import { shellPath } from '@/shell/foundation/path';
import { PAGE_CONTRACTS, type PageContract } from '@/shell/foundation/page-registry';
import { warmPageRead, type PageReads } from './definition';

export type WarmDepth = 'glance' | 'open';
export type PageEntry = Readonly<{route: string; contract: PageContract} & (
  | {reads: () => Promise<PageReads>}
  | {reads: null; why: string}
  | {own: string}
  | {warm: false; why: string}
)>;

const discovery = () => import('@/features/discovery/reads');
/** One loader per read id; a reads row whose id is not here is `own`. */
export const PAGE_LOADERS: Readonly<Record<string, () => Promise<PageReads>>> = Object.freeze({
  'page-demo': () => import('@/internal/page/reads').then(({demoRead, demoRequest}): PageReads =>
    ({scope, query}) => warmPageRead(scope, demoRead(demoRequest(query.get('data'), query.get('page'))))),
  'web/features/discovery/reads.ts#browseRead': () => discovery().then(module => module.browsePageReads),
  'web/features/discovery/reads.ts#watchRead': () => discovery().then(module => module.watchPageReads),
  'web/features/seller-profile/read.ts#sellerRead': () => import('@/features/seller-profile/read').then(module => module.sellerPageReads),
  'web/features/business/reads.ts#directoryRead': () => import('@/features/business/reads').then(module => module.directoryPageReads),
  'web/features/service-directory/reads.ts#directoryRead': () => import('@/features/service-directory/reads').then(module => module.directoryPageReads),
});

const ownerOf = (contract: PageContract) => contract.view?.match(/^web\/features\/([a-z0-9-]+)\//)?.[1] ?? contract.route;
function entryOf(contract: PageContract): PageEntry {
  const route = contract.route;
  if (contract.kind === 'redirect') return Object.freeze({route, contract, warm: false, why: contract.reason});
  if (contract.kind === 'static') return Object.freeze({route, contract, reads: null, why: contract.reason});
  const reads = Object.hasOwn(PAGE_LOADERS, contract.read) ? PAGE_LOADERS[contract.read] : undefined;
  return Object.freeze(reads ? {route, contract, reads} : {route, contract, own: ownerOf(contract)});
}
export const PAGES: readonly PageEntry[] = Object.freeze(PAGE_CONTRACTS.map(entryOf));

type Part = {kind: 'word'; word: string} | {kind: 'one' | 'some' | 'any'; name: string};
function partsOf(route: string): Part[] {
  return route.split('/').filter(Boolean).map(part => {
    const any = part.match(/^\[\[\.\.\.(.+)\]\]$/);
    if (any) return {kind: 'any', name: any[1]};
    const some = part.match(/^\[\.\.\.(.+)\]$/);
    if (some) return {kind: 'some', name: some[1]};
    const one = part.match(/^\[(.+)\]$/);
    return one ? {kind: 'one', name: one[1]} : {kind: 'word', word: part};
  });
}
// The closest route wins, as in Next: a word before a `[name]`, a `[name]` before a
// `[...rest]`, part by part from the left.
const RANK = {word: 'a', one: 'b', some: 'c', any: 'd'} as const;
const ordered = PAGES.map(entry => ({entry, parts: partsOf(entry.route)}))
  .map(page => ({...page, rank: page.parts.map(part => RANK[part.kind]).join('')}))
  .sort((left, right) => left.rank < right.rank ? -1 : left.rank > right.rank ? 1 : 0);

function paramsOf(parts: Part[], segments: string[]): Record<string, string> | null {
  const params: Record<string, string> = {};
  for (let at = 0; at < parts.length; at++) {
    const part = parts[at];
    if (part.kind === 'some' || part.kind === 'any') {
      if (part.kind === 'some' && segments.length <= at) return null;
      params[part.name] = segments.slice(at).join('/');
      return params;
    }
    const segment = segments[at];
    if (segment === undefined) return null;
    if (part.kind === 'word') {
      if (part.word !== segment) return null;
    } else params[part.name] = segment;
  }
  return segments.length === parts.length ? params : null;
}

export type PageMatch = Readonly<{
  entry: PageEntry;
  params: Readonly<Record<string, string>>;
  query: URLSearchParams;
  /** The address as pressed, without its fragment: what the router fetches. */
  address: string;
}>;
const ORIGIN = 'https://beirut-time.invalid';
const UNSAFE = /[\\\u0000- ]/;
/** A link's href as the address it opens from the page at `here` (path and query):
 * relative hrefs resolve against that page, and anything off the site is null. */
export function linkAddress(href: string, here: string): string | null {
  if (UNSAFE.test(href) || UNSAFE.test(here)) return null;
  try {
    const url = new URL(href, new URL(here, ORIGIN));
    return url.origin === ORIGIN ? url.pathname + url.search + url.hash : null;
  } catch {
    return null;
  }
}
/** The table's entry for a same-site address, with the values of its `[name]` parts;
 * null for any other origin or an address that is no page of the site. A language
 * prefix never makes a second page, and a fragment never changes which page it is. */
export function pageFor(address: string): PageMatch | null {
  if (UNSAFE.test(address)) return null;
  let url: URL, segments: string[];
  try {
    url = new URL(address, ORIGIN);
    if (url.origin !== ORIGIN) return null;
    segments = shellPath(url.pathname).split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  for (const {entry, parts} of ordered) {
    const params = paramsOf(parts, segments);
    if (params) return Object.freeze({entry, params: Object.freeze(params), query: url.searchParams, address: url.pathname + url.search});
  }
  return null;
}
