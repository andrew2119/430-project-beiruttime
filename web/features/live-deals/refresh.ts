import type { Deal } from './tracking';

export type ReadKey = readonly unknown[];

/** The page reads that show a watch, whichever page is open. */
const showsWatch = (key: ReadKey, listingId: string) =>
  (key[0] === 'discovery' && key[1] === 'public' && key[3] === listingId)
  || (['l08-watch', 'l08-listing-availability', 'listing-auction'].includes(String(key[0])) && key[1] === listingId)
  || (key[0] === 'l14' && ['offer-source', 'offer-availability', 'watch-offer'].includes(String(key[1])) && key[2] === listingId);

/** Which open lists a pop-up is about. When the pop-up arrives they are read again, so the
 * list under it never says less than the pop-up does. */
export function listsAbout(deal: Deal): (key: ReadKey) => boolean {
  switch (deal.kind) {
    case 'offer-made':
    case 'offer-answered':
      // Every offers list this tab holds, the buyer's own and each shop's, and the watch it is for.
      return key => (key[0] === 'l14' && key[2] === 'offers') || showsWatch(key, deal.offer.listing_id);
    case 'watch-reserved':
      return key => showsWatch(key, deal.listingId)
        || ['l08-orders', 'seller-listings', 'seller-workspace'].includes(String(key[0]));
    case 'inspection':
      return key => showsWatch(key, deal.listingId);
    case 'job':
      return key => key[0] === 'inbox' && key[2] === 'business' && key[3] === deal.businessId;
    case 'notice':
      return key => (key[0] === 'inbox' && key[2] === 'notices') || key[0] === 'bid-notices' || key[0] === 'bid-notice-current';
  }
}
