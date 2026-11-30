'use client';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import ProxyBidSlot from './proxy-bid';
import en from './en.json';
import ar from './ar.json';

/** The buyer's own auction page: the shared header, with the one way back to My buying, around the canonical watch slot. */
export default function BuyerAuctionView({ listingId }: { listingId: string }) {
  const locale = useLocale(), t = locale === 'ar' ? ar : en;
  return <div className="buyer-workspace"><PageFrame>
    <PageHeader title={t.auctionBidding} count={t.privacy} back={{ href: `/${locale}/buyer`, place: t.workspace }}/>
    <PageBody><ProxyBidSlot locale={locale} resourceId={listingId}/></PageBody>
  </PageFrame></div>;
}
