import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Offer } from '@contracts/contracts-pricing/offers';
import type { Notice } from '@contracts/contracts-comms/inbox';
import type { ReadScope } from '@/lib/page-speed/scope';
import { clearPageReadMemory, pageReadMemory, refreshReadsMatching } from '@/lib/page-speed/memory';
import { optionsFor, pagedOptionsFor, type PageRead } from '@/lib/page-speed/definition';
import { businessInboxRead, inboxRead } from '@/features/inbox/reads';
import { ordersRead } from '@/features/orders/read';
import { auctionRead, searchRead, watchRead } from '@/features/discovery/reads';
import { defaults } from '@/features/discovery/url-state';
import { sellerListingsPagesRead } from '@/features/listing-editor/reads';
import { listsAbout } from './refresh';
import type { Deal } from './tracking';

const offer = { id: 'o1', listing_id: 'w1' } as Offer;
const scope = { key: 'member:s' } as ReadScope;
/** The key a page read is really held under in the cache. */
const held = (read: PageRead<unknown>) => [...optionsFor(scope, read).queryKey];
const stale = (keys: unknown[][], deal: Deal) => keys.filter(listsAbout(deal));

describe('the lists a live deal pop-up is about', () => {
  it('names every offers list and the watch the offer is for, and nothing else', () => {
    const keys = [['l14', 'buyer', 'offers'], ['l14', 'staff:shop', 'offers'], ['l14', 'offer-source', 'w1'], ['l14', 'offer-availability', 'w1'],
      ['l14', 'offer-source', 'w2'], ['l14', 'buyer', 'minimum', 'w1'], ['inbox', 'buyer', 'notices', null]];
    const expected = keys.slice(0, 4);
    expect(stale(keys, { kind: 'offer-made', offer })).toEqual(expected);
    expect(stale(keys, { kind: 'offer-answered', offer, accepted: false })).toEqual(expected);
  });
  it('names the watch, the orders and the seller lists for a reservation', () => {
    const keys = [['discovery', 'public', 'watch', 'w1'], ['l08-watch', 'w1'], ['l08-listing-availability', 'w1'], ['l08-orders', 'seller'],
      ['seller-listings', 'seller', null], ['listing-editor', 'seller', null], held(ordersRead('seller', '')),
      ['discovery', 'public', 'watch', 'w2'], ['l14', 'buyer', 'offers']];
    expect(stale(keys, { kind: 'watch-reserved', listingId: 'w1' })).toEqual(keys.slice(0, 7));
  });
  it('names the shared watch, auction and seller listings page reads for a reservation, as the cache holds them', () => {
    const keys = [held(watchRead('w1')), held(auctionRead('w1')), [...pagedOptionsFor(scope, sellerListingsPagesRead('f', null)).queryKey],
      held(watchRead('w2')), held(searchRead(defaults))];
    expect(stale(keys, { kind: 'watch-reserved', listingId: 'w1' })).toEqual(keys.slice(0, 3));
    expect(stale(keys, { kind: 'inspection', listingId: 'w1', result: 'passed' })).toEqual(keys.slice(0, 2));
  });
  it('names only the business inbox of the business with the job, as the cache holds it', () => {
    const keys = [held(businessInboxRead('s', 'b1', null)), held(businessInboxRead('s', 'b2', null)), held(inboxRead('s', null))];
    expect(stale(keys, { kind: 'job', businessId: 'b1' })).toEqual(keys.slice(0, 1));
  });
  it('names the account inbox for a notice, as the cache holds it', () => {
    const keys = [held(inboxRead('s', null)), held(businessInboxRead('s', 'b1', null)), ['bid-notices', 's']];
    expect(stale(keys, { kind: 'notice', notice: {} as Notice })).toEqual([keys[0], keys[2]]);
  });
});

describe('story step 12: the list under a pop-up refreshes itself', () => {
  afterEach(() => { clearPageReadMemory(); vi.unstubAllGlobals(); });
  it('marks the open offers list for a fresh read when an offer pop-up arrives', () => {
    vi.stubGlobal('window', {});
    const { client } = pageReadMemory('member:staff');
    client.setQueryData(['l14', 'staff:shop', 'offers'], { items: [] });
    client.setQueryData(['l14', 'staff:shop', 'repair', 1], { items: [] });
    refreshReadsMatching(listsAbout({ kind: 'offer-made', offer }));
    expect(client.getQueryState(['l14', 'staff:shop', 'offers'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['l14', 'staff:shop', 'repair', 1])?.isInvalidated).toBe(false);
  });
  it('does nothing before any page has opened its reads', () => {
    expect(() => refreshReadsMatching(() => true)).not.toThrow();
  });
});
