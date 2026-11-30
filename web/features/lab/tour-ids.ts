/** The demo records the tour opens by name.
 * Each value is the record's id on the demo; one still to be looked up reads `needs-id-<name>`,
 * which opens a not-found page instead of the wrong watch, and is listed in the Lab needs list. */
export const tourIds = {
  /** A private seller's watch with photos and an inspection result. */
  inspectedWatch: '49f03e8c-fd6e-5579-ac02-c8058d380433',
  /** A live auction the buyer and the rival can both bid on. */
  auctionWatch: '5c3ae5cd-b77e-47e1-bda7-0591203857aa',
  /** An auction that ended with a winner. */
  soldAuctionWatch: '27f4da7e-c6be-4b5a-ade8-affa2a9e33a4',
  /** An auction that ended below its reserve. */
  noSaleAuctionWatch: '49f03e8c-fd6e-5579-ac02-c8058d380433',
  /** A dealer's watch on sale with Buy Now. */
  buyNowWatch: 'e3670e4a-886e-4baa-9a8f-8cd9a5aff9c4',
  /** A dealer's watch that takes offers. */
  offerWatch: 'a09de39f-41d5-49f0-8416-0ca8536e2e7b',
  /** A watch the rival reserves, so the buyer's tab shows the live pop-up. */
  rivalWatch: '9653af16-0046-400f-8765-97395c399f20',
  /** A sample listing that is safe to report. */
  reportWatch: '27f4da7e-c6be-4b5a-ade8-affa2a9e33a4',
  /** The demo staff's own business, which sells the Buy Now watch and so sees the tour's order. */
  staffBusiness: '5a39864f-1ad9-5383-9a7b-d4f2e2425f0e',
  /** The seller's public page. */
  seller: 'b8151b1f-a571-55cf-9b20-0d266c309882',
} as const;
