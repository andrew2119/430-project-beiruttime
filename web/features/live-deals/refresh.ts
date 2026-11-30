import type { Deal } from './tracking';

export type ReadKey = readonly unknown[];

/** A page read is held under ['bt-page', scope, ...its own key], a paged one under
 * ['bt-page', scope, 'paged', ...its own key]; a plain read under its own key. All are judged by their own key. */
const own = (key: ReadKey): ReadKey => {
  if (key[0] !== 'bt-page') return key;
  return key[2] === 'paged' ? key.slice(3) : key.slice(2);
};

/** The page reads that show a watch, whichever page is open. */
const showsWatch = (key: ReadKey, listingId: string) =>
  (key[0] === 'discovery' && key[1] === 'public' && key[3] === listingId)
  || (['discovery.watch.v1', 'discovery.auction.v1'].includes(String(key[0])) && key[1] === listingId)
  || (['l08-watch', 'l08-listing-availability', 'listing-auction'].includes(String(key[0])) && key[1] === listingId)
  || (key[0] === 'l14' && ['offer-source', 'offer-availability', 'watch-offer'].includes(String(key[1])) && key[2] === listingId);

/** The seller's own lists that a reservation changes: the listings page, the seller dashboard and
 * the orders a seller follows. */
const SELLER_LISTS: ReadonlySet<string> = new Set(['listing-editor', 'listing-editor.listings.v1', 'seller-listings', 'seller-workspace', 'orders.v1', 'order-record.v1', 'l08-orders']);

function matcher(deal: Deal): (key: ReadKey) => boolean {
  switch (deal.kind) {
    case 'offer-made':
    case 'offer-answered':
      // Every offers list this tab holds, the buyer's own and each shop's, and the watch it is for.
      return key => (key[0] === 'l14' && key[2] === 'offers') || showsWatch(key, deal.offer.listing_id);
    case 'watch-reserved':
      // This pop-up reaches only the seller (a private seller's sale, or a shop's own stock), so the
      // buyer's reservations are not among its lists.
      return key => showsWatch(key, deal.listingId) || SELLER_LISTS.has(String(key[0]));
    case 'inspection':
      return key => showsWatch(key, deal.listingId);
    case 'job':
      return key => key[0] === 'inbox' && key[2] === 'business' && key[3] === deal.businessId;
    case 'notice':
      return key => (key[0] === 'inbox' && key[2] === 'notices') || key[0] === 'bid-notices' || key[0] === 'bid-notice-current';
  }
}

/** Which open lists a pop-up is about. When the pop-up arrives they are read again, so the
 * list under it never says less than the pop-up does. */
export function listsAbout(deal: Deal): (key: ReadKey) => boolean {
  const matches = matcher(deal);
  return key => matches(own(key));
}
