import { definePageRead, pageAnswer, warmPageRead, type PageReads } from '@/lib/page-speed/definition';
import { discoveryApi } from './api';
import { defaults, readSearch, requestSearch, searchRangeError, type SearchState } from './url-state';

/** A listing's price and sale state change while its page is open. */
const LIVE_LISTING = Object.freeze({every: 15_000, why: 'a listing price and sale state change while its page is open'});

/** The Watches list for one search; the question is the request the service receives. */
export const browseRead = definePageRead({
  key: (state: SearchState) => ['catalogue-search.v1', requestSearch(state)],
  warm: 'safe',
  ask: (signal, state: SearchState) => discoveryApi.search(state, signal),
});

/** One listing as its detail page and the comparison show it. */
export const watchRead = definePageRead({
  key: (id: string) => ['catalogue-watch.v1', id],
  warm: 'safe',
  refresh: LIVE_LISTING,
  ask: (signal, id: string) => discoveryApi.detail(id, signal),
});

/** The seller's other listings beside a detail. */
export const sellerListingsRead = definePageRead({
  key: (seller: string, cursor: string) => ['catalogue-seller-listings.v1', seller, cursor],
  warm: 'safe',
  ask: (signal, seller: string, cursor: string) => discoveryApi.sellerListings(seller, cursor, signal),
});

/** Older history pages are asked only when the reader pages back. */
export const watchHistoryRead = definePageRead({
  key: (id: string, revision: number, historyRevision: number, cursor: string) => ['catalogue-watch-history.v1', id, revision, historyRevision, cursor],
  warm: 'open-only',
  ask: (signal, id: string, revision: number, historyRevision: number, cursor: string) => discoveryApi.history(id, cursor, revision, historyRevision, signal),
});

/** The brand search the detail's similar section draws from. */
export function similarRead(brand: string) {
  return browseRead({...defaults, brand});
}

/** Watches: the list for the address's search. */
export const browsePageReads: PageReads = ({scope, query}) => {
  const state = readSearch(query);
  return searchRangeError(state) ? undefined : warmPageRead(scope, browseRead(state));
};

/** A listing: its record on any intent; on an open, the seller's listings and the
 * similar watches its record names, on the same intent and not after the click. */
export const watchPageReads: PageReads = async ({scope, params, depth}) => {
  const id = params.id;
  if (!id) return;
  if (depth === 'glance') return warmPageRead(scope, watchRead(id));
  const watch = await pageAnswer(scope, watchRead(id));
  if (!watch) return;
  await Promise.all([
    watch.seller.id ? warmPageRead(scope, sellerListingsRead(watch.seller.id, '')) : undefined,
    warmPageRead(scope, similarRead(watch.brand)),
  ]);
};
