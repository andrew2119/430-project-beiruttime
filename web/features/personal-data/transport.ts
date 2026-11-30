import type { DeletionCommand, DeletionState, IdentityExport } from '@contracts/contracts-identity/data-requests/current';
import type { AuctionMyBidV1 } from '@contracts/contracts-auction/core/my-bids';
import type { Offer } from '@contracts/contracts-pricing/offers';
import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
import type { OrderFact } from '@/features/live-deals/sources';
import { ApiError } from '@/lib/api/client';

const api = '/api/web/v1';
const base = `${api}/identity/v1/data-requests`;
/** The most each list answers at once; a full answer may leave older records out. */
const ORDERS = 100, OFFERS = 50, BID_PAGES = 5;

/** One list of the member's records. `more` means older records may not be in it. */
export type Part<T> = { read: true; items: T[]; more: boolean } | { read: false };
export type Records = {
  orders: Part<OrderFact>; offers: Part<Offer>; bids: Part<AuctionMyBidV1>; requests: Part<unknown>;
};

function checked(value: DeletionState): DeletionState {
  if (value.schema_version !== 1 || !['none', 'requested'].includes(value.state) ||
      (value.state === 'requested') !== (typeof value.requested_at === 'string')) throw new Error('unavailable');
  return {schema_version: 1, state: value.state, requested_at: value.requested_at};
}

export const deletionRead = definePageRead({
  key: (fingerprint: string) => ['data-deletion-v1', fingerprint],
  warm: 'open-only', fresh: 0,
  ask: async (signal, fingerprint: string) => checked(await authenticatedRequest<DeletionState>(base, {signal, accessFingerprint: fingerprint})),
});

function command<T>(path: string, body: object, fingerprint: string) {
  return authenticatedRequest<T>(base + path, {
    method: 'POST', accessFingerprint: fingerprint,
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
}

export async function changeDeletion(change: DeletionCommand, fingerprint: string) {
  return checked(await command<DeletionState>('/deletion', change, fingerprint));
}

export async function identityExport(password: string, fingerprint: string) {
  const result = await command<IdentityExport>('/export', {password}, fingerprint);
  if (result.schema_version !== 1) throw new Error('unavailable');
  return result;
}

/** A list that cannot be read is reported as unread, never as empty. A lost sign-in is not hidden. */
async function part<T>(ask: () => Promise<{ items: T[]; more: boolean }>): Promise<Part<T>> {
  try {
    const answer = await ask();
    if (!Array.isArray(answer.items)) return {read: false};
    return {read: true, ...answer};
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw error;
    return {read: false};
  }
}

export async function readRecords(signal: AbortSignal | undefined, fingerprint: string): Promise<Records> {
  const get = <T,>(path: string) => authenticatedRequest<T>(api + path, {signal, accessFingerprint: fingerprint});
  const listed = <T,>(path: string, limit: number) => part<T>(async () => {
    const {items} = await get<{ items: T[] }>(path);
    return {items, more: items.length >= limit};
  });
  const paged = <T,>(path: string, pages: number) => part<T>(async () => {
    const items: T[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < pages; page++) {
      const answer: { items: T[]; next_cursor: string | null } = await get(`${path}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      items.push(...answer.items);
      cursor = answer.next_cursor;
      if (!cursor) break;
    }
    return {items, more: !!cursor};
  });
  const [orders, offers, bids, requests] = await Promise.all([
    listed<OrderFact>('/orders/v1/orders', ORDERS),
    listed<Offer>('/pricing/v1/offers', OFFERS),
    paged<AuctionMyBidV1>('/auction/v1/my-bids', BID_PAGES),
    // The newest requests; this list pages by another name, so it is read once.
    part<unknown>(async () => {
      const answer = await get<{ items: unknown[]; next_cursor: string | null }>('/catalog/v1/customization-requests?limit=100');
      return {items: answer.items, more: !!answer.next_cursor};
    }),
  ]);
  return {orders, offers, bids, requests};
}

export const recordsRead = definePageRead({
  key: (fingerprint: string) => ['data-records-v1', fingerprint],
  warm: 'open-only', fresh: 0,
  ask: (signal, fingerprint: string) => readRecords(signal, fingerprint),
});
