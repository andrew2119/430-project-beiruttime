import { afterEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import BuyerAuctionPage from '../app/(buyer)/buyer/auctions/[listingId]/page';
import BuyerAuctionView from '../features/proxy-bid/auction-page';
import ProxyBidSlot from '../features/proxy-bid/proxy-bid';
import { PageHeader } from '../shell/foundation/page';
import en from '../features/proxy-bid/en.json';
import ar from '../features/proxy-bid/ar.json';

const state = vi.hoisted(() => ({locale:'en' as 'en'|'ar'}));
vi.mock('@/shell/locale', () => ({getLocale:async () => state.locale}));
vi.mock('@/shell/locale-context', () => ({useLocale:() => state.locale}));
vi.mock('../features/proxy-bid/proxy-bid', () => ({default:() => null}));
afterEach(() => {state.locale='en';});

type Part = ReactElement<Record<string,unknown>>;
it('the auction page draws the shared header with its one way back to My buying around the same slot in each language', async () => {
  const listingId='12345678-1234-1234-1234-123456789012';
  const route=await BuyerAuctionPage({params:Promise.resolve({listingId})}) as Part;
  expect(route.type).toBe(BuyerAuctionView);
  expect(route.props.listingId).toBe(listingId);
  for (const [locale,t] of [['en',en],['ar',ar]] as const) {
    state.locale=locale;
    const frame=(BuyerAuctionView({listingId}) as Part).props.children as Part;
    const [header,body]=frame.props.children as [Part,Part];
    expect(header.type).toBe(PageHeader);
    expect(header.props).toMatchObject({title:t.auctionBidding,count:t.privacy,back:{href:`/${locale}/buyer`,place:t.workspace}});
    expect(header.props.lead,'no second back link beside the shared one').toBeUndefined();
    const slot=body.props.children as Part;
    expect(slot.type).toBe(ProxyBidSlot);
    expect(slot.props).toEqual({locale,resourceId:listingId});
  }
});
