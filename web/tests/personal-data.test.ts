import { describe, expect, it } from 'vitest';
import { openRecords } from '@/features/personal-data/obligations';
import type { Records } from '@/features/personal-data/transport';

const ME = 'member-1', OTHER = 'member-2';
const order = (id: string, state: string, buyer = ME, seller = OTHER, organization: string | null = null) =>
  ({id, listing_id: 'watch-1', buyer_id: buyer, seller_id: seller, organization_id: organization, state, order_kind: 'sale'});
const empty: Records = {
  orders: {read: true, items: [], more: false}, offers: {read: true, items: [], more: false},
  bids: {read: true, items: [], more: false}, requests: {read: true, items: [], more: false},
};

describe('what must stay on a member account', () => {
  it('lists only the member\'s own unfinished orders', () => {
    const found = openRecords({...empty, orders: {read: true, more: false, items: [
      order('a', 'awaiting_payment'), order('b', 'completed'), order('c', 'paid_held', OTHER, ME),
      order('d', 'paid_held', OTHER, ME, 'shop-1'), order('e', 'paid_held', OTHER, OTHER),
    ]}}, ME);
    expect(found.held.map(item => [item.key, item.state, item.href])).toEqual([
      ['order-a', 'awaiting_payment', '/checkout/a'], ['order-c', 'paid_held', '/checkout/c']]);
  });

  it('never treats an unread or cut-short list as clear', () => {
    const found = openRecords({...empty, orders: {read: false}, offers: {read: true, items: [], more: true}}, ME);
    expect(found).toEqual({held: [], unread: ['orders'], partial: ['offers']});
  });

  it('keeps a bid until its auction has ended', () => {
    const bid = (auction_id: string, status: 'live' | 'ended') =>
      ({auction_id, listing_id: 'watch-9', status, my_status: 'outbid'}) as never;
    const found = openRecords({...empty, bids: {read: true, more: false, items: [bid('x', 'live'), bid('y', 'ended')]}}, ME);
    expect(found.held).toEqual([{key: 'bid-x', kind: 'bids', state: 'outbid', href: '/watches/watch-9'}]);
  });
});
