import {notFound} from 'next/navigation';
import {getLocale} from '@/shell/locale';
import {BuyerAuctionView} from '@/features/proxy-bid/proxy-bid';

export default async function BuyerAuctionPage({params}:{params:Promise<{listingId:string}>}) {
  const {listingId}=await params;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(listingId)) notFound();
  const locale=await getLocale();
  return <BuyerAuctionView locale={locale} listingId={listingId}/>;
}

export async function generateMetadata() {
  return {title:await getLocale()==='ar'?'مزايداتي ونتائجي · بيروت تايم':'My bids and results · Beirut Time'};
}
