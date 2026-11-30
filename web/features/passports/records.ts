import type { Listing } from '@contracts/contracts-catalog/listings/v1';
import { listingApiFor } from '@/features/listing-editor/api';
import { definePageRead } from '@/lib/page-speed/definition';
import { watchPassports, type WatchPassport } from './watch-reads';

export type SellerRecords = {
  listings: Listing[]; next: string | null;
  /** Null when passport status could not be read; an empty list means no passport is recorded. */
  passports: WatchPassport[] | null;
};

export const sellerRecordsRead = definePageRead({
  key: (access: string, organization: string, cursor: string) => ['passports.records.v1', access, organization, cursor],
  warm: 'open-only',
  ask: async (signal, access: string, organization: string, cursor: string): Promise<SellerRecords> => {
    const page = await listingApiFor(access, organization || null).list(cursor || undefined);
    let passports: WatchPassport[] | null;
    try {
      passports = await watchPassports(page.items.map(listing => listing.id), signal);
    } catch (error) {
      if (signal.aborted) throw error;
      passports = null;
    }
    return {listings: page.items, next: page.next_cursor ?? null, passports};
  },
});
