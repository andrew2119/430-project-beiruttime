import { notFound } from 'next/navigation';
import { getLocale } from '@/shell/locale';
import BuyerAuctionView from '@/features/proxy-bid/auction-page';

export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'المزايدة في المزاد · بيروت تايم':'Auction bidding · Beirut Time'},robots:{index:false,follow:false}};
}
/** Workspace shortcut composes the same canonical watch slot, not another bid engine. */
export default async function BuyerAuctionPage({params}:{params:Promise<{listingId:string}>}) {
  const {listingId}=await params;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(listingId)) notFound();
  return <BuyerAuctionView listingId={listingId}/>;
}
