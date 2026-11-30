import type { Records } from './transport';

export type RecordKind = 'orders' | 'offers' | 'bids';
export type HeldState = 'awaiting_notification' | 'awaiting_payment' | 'payment_unknown' | 'paid_held' | 'expired_fenced' |
  'open' | 'acceptance_pending' | 'leading' | 'outbid';
export type Held = { key: string; kind: RecordKind; state: HeldState; href: string };

const OPEN_ORDER: ReadonlySet<string> = new Set(['awaiting_notification', 'awaiting_payment', 'payment_unknown', 'paid_held', 'expired_fenced']);
const KINDS: RecordKind[] = ['orders', 'offers', 'bids'];

/** What is still open for this member. A business's records are the business's, not the member's own. */
export function openRecords(records: Records, viewer: string) {
  const own = (row: { buyer_id: string; seller_id: string; organization_id: string | null }) =>
    row.buyer_id === viewer || (row.seller_id === viewer && !row.organization_id);
  const held: Held[] = [];
  if (records.orders.read) for (const order of records.orders.items) {
    if (own(order) && OPEN_ORDER.has(order.state)) held.push({key: `order-${order.id}`, kind: 'orders',
      state: order.state as HeldState, href: `/checkout/${encodeURIComponent(order.id)}`});
  }
  if (records.offers.read) for (const offer of records.offers.items) {
    if (own(offer) && (offer.state === 'open' || offer.state === 'acceptance_pending')) held.push({key: `offer-${offer.id}`,
      kind: 'offers', state: offer.state, href: '/offers'});
  }
  if (records.bids.read) for (const bid of records.bids.items) {
    if (bid.status !== 'ended') held.push({key: `bid-${bid.auction_id}`, kind: 'bids', state: bid.my_status,
      href: `/watches/${encodeURIComponent(bid.listing_id)}`});
  }
  return {
    held,
    unread: KINDS.filter(kind => !records[kind].read),
    partial: KINDS.filter(kind => { const list = records[kind]; return list.read && list.more; }),
  };
}
