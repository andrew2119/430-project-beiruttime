/** The demo records the tour opens by name.
 * Each value is the record's id on the demo; one still to be looked up reads `needs-id-<name>`,
 * which opens a not-found page instead of the wrong watch, and is listed in the Lab needs list. */
export const tourIds = {
  /** A private seller's watch with photos and an inspection result. */
  inspectedWatch: 'needs-id-inspected-watch',
  /** A live auction the buyer and the rival can both bid on. */
  auctionWatch: 'needs-id-auction-watch',
  /** An auction that ended with a winner. */
  soldAuctionWatch: 'needs-id-sold-auction-watch',
  /** An auction that ended below its reserve. */
  noSaleAuctionWatch: 'needs-id-no-sale-auction-watch',
  /** A dealer's watch on sale with Buy Now. */
  buyNowWatch: 'needs-id-buy-now-watch',
  /** A dealer's watch that takes offers. */
  offerWatch: 'needs-id-offer-watch',
  /** A watch the rival reserves, so the buyer's tab shows the live pop-up. */
  rivalWatch: 'needs-id-rival-watch',
  /** A sample listing that is safe to report. */
  reportWatch: 'needs-id-report-watch',
  /** The seller's public page. */
  seller: 'needs-id-seller',
} as const;
