import {notFound} from 'next/navigation';
import {AccountLayout} from '@/shell/layouts';
import {PageLayout,PageHeader} from '@/shell/page-header';
import {getLocale} from '@/shell/locale';
import {BackControl} from '@/shell/foundation/back';
import {LANDING_PAGES} from '@/shell/foundation/landing';
import ProxyBidSlot from '@/features/proxy-bid/proxy-bid';
import en from '@/features/proxy-bid/en.json';
import ar from '@/features/proxy-bid/ar.json';
/** Workspace shortcut composes the same canonical watch slot, not another bid engine. */
export default async function BuyerAuctionPage({params}:{params:Promise<{listingId:string}>}) {
  const {listingId}=await params;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(listingId)) notFound();
  const locale=await getLocale(),t=locale==='ar'?ar:en;
  return <AccountLayout><PageLayout className="buyer-workspace">
    <PageHeader title={t.auctionBidding} count={t.privacy} tag={<span className="hx-tag">{t.eyebrow}</span>}
      lead={<BackControl locale={locale} href={`/${locale}/buyer`} place={LANDING_PAGES.buyer.name[locale]}/>}/>
    <ProxyBidSlot locale={locale} resourceId={listingId}/>
  </PageLayout></AccountLayout>;
}
