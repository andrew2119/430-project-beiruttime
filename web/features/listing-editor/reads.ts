import { definePagedRead } from "@/lib/page-speed/definition";
import type { Page } from "@contracts/contracts-catalog/listings/v1";
import { listingApiFor } from "./api";

/**
 * A seller's own listings, newest first, asked one page at a time. Private, so only the open page asks;
 * every later page continues from the cursor the previous page returned. Fresh "now": the seller creates,
 * edits, publishes and removes listings on other pages, so coming back to the list always asks again.
 */
export const sellerListingsPagesRead = definePagedRead({
  key: (fingerprint: string | null, organization: string | null) => ["listing-editor.listings.v1", fingerprint, organization],
  ask: (_signal: AbortSignal, cursor: string | undefined, fingerprint: string | null, organization: string | null) =>
    listingApiFor(fingerprint, organization).list(cursor),
  first: undefined as string | undefined,
  next: (last: Page) => last.next_cursor ?? undefined,
  warm: "open-only",
  fresh: "now",
});
