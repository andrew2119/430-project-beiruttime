import type { Offer } from '@contracts/contracts-pricing/offers';
import type { Notice } from '@contracts/contracts-comms/inbox';

/** One thing that happened to a record, which the person in this tab should hear about. */
export type Deal =
  | { kind: 'offer-made'; offer: Offer }
  /** `countered`: the seller kept the offer open and asked the buyer for a different price. */
  | { kind: 'offer-answered'; offer: Offer; accepted: boolean; countered?: boolean }
  | { kind: 'watch-reserved'; listingId: string; order?: { id: string; buyerId: string } }
  | { kind: 'job'; businessId: string }
  | { kind: 'inspection'; listingId: string; result: 'passed' | 'failed' | 'inconclusive' }
  | { kind: 'notice'; notice: Notice };

/** One record as one read found it. `state` changes whenever the record has something new to say,
 * `at` is the record's own event time when it carries one, and `deal` is set when that state is
 * worth a pop-up. */
export type Row = { key: string; state: string; at?: string; deal?: Deal };
export type Fresh = Row & { deal: Deal };

/** What this tab has already seen, per source. Plain data, so a reload keeps it. */
export type Seen = Record<string, { since: number; items: Record<string, string> }>;

const KEPT = 400;
/** Where one account's memory lives in the tab. Signing out or changing account removes it. */
export const memoryKey = (viewer: string) => `bt-live-deals:${viewer}`;
const time = (value: string | undefined) => (value ? Date.parse(value) || 0 : 0);

/** Records one successful read and answers with what is new in it. The first read of a source only
 * records what already exists, so nothing old ever pops up. After that a record is new when its
 * state differs from the one recorded, and a record that carries a time must also be later than
 * everything the first read held, so an old record that scrolls into a short list stays quiet.
 * Lists run newest first: with `atMost`, the oldest news is answered now and the rest stays
 * unrecorded, so that the next read answers it. */
export function remember(seen: Seen, source: string, rows: Row[], atMost = Infinity): Fresh[] {
  if (!Object.hasOwn(seen, source)) {
    seen[source] = {
      since: Math.max(0, ...rows.map(row => time(row.at))),
      items: Object.fromEntries(rows.map(row => [row.key, row.state])),
    };
    return [];
  }
  const known = seen[source];
  const fresh = rows.filter((row): row is Fresh => known.items[row.key] !== row.state
    && !!row.deal && (row.at === undefined || time(row.at) > known.since));
  const first = Math.max(0, fresh.length - atMost);
  const later = new Set<string>(fresh.slice(0, first).map(row => row.key));
  const now = rows.filter(row => !later.has(row.key));
  for (const row of now) known.items[row.key] = row.state;
  if (Object.keys(known.items).length > KEPT) known.items = Object.fromEntries(now.map(row => [row.key, row.state]));
  return fresh.slice(first);
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Reads a saved memory back. Anything that is not the shape written here starts afresh. */
export function restore(saved: string | null): Seen {
  try {
    const value: unknown = JSON.parse(saved ?? '{}');
    if (!isRecord(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, Seen[string]] => isRecord(entry[1])
      && typeof entry[1].since === 'number' && isRecord(entry[1].items)
      && Object.values(entry[1].items).every(state => typeof state === 'string')));
  } catch {
    return {};
  }
}
