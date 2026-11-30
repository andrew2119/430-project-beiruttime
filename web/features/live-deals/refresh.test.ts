import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Offer } from '@contracts/contracts-pricing/offers';
import { clearPageReadMemory, pageReadMemory, refreshPageReads } from '@/lib/page-speed/memory';
import { listsAbout } from './refresh';
import type { Deal } from './tracking';

const offer = { id: 'o1', listing_id: 'w1' } as Offer;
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
      ['seller-listings', 'seller', null], ['discovery', 'public', 'watch', 'w2'], ['l14', 'buyer', 'offers']];
    expect(stale(keys, { kind: 'watch-reserved', listingId: 'w1' })).toEqual(keys.slice(0, 5));
  });
  it('names only the business inbox of the business with the job', () => {
    const keys = [['inbox', 's', 'business', 'b1', null], ['inbox', 's', 'business', 'b2', null], ['inbox', 's', 'notices', null]];
    expect(stale(keys, { kind: 'job', businessId: 'b1' })).toEqual(keys.slice(0, 1));
  });
});

describe('story step 12: the list under a pop-up refreshes itself', () => {
  afterEach(() => { clearPageReadMemory(); vi.unstubAllGlobals(); });
  it('marks the open offers list for a fresh read when an offer pop-up arrives', () => {
    vi.stubGlobal('window', {});
    const { client } = pageReadMemory('member:staff');
    client.setQueryData(['l14', 'staff:shop', 'offers'], { items: [] });
    client.setQueryData(['l14', 'staff:shop', 'repair', 1], { items: [] });
    refreshPageReads(listsAbout({ kind: 'offer-made', offer }));
    expect(client.getQueryState(['l14', 'staff:shop', 'offers'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['l14', 'staff:shop', 'repair', 1])?.isInvalidated).toBe(false);
  });
  it('does nothing before any page has opened its reads', () => {
    expect(() => refreshPageReads(() => true)).not.toThrow();
  });
});
