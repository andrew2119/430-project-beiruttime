import {getLocale} from '@/shell/locale';
import BuyerWorkspace from '@/features/proxy-bid/buyer-workspace';
export default function BuyerPage() {
  return <BuyerWorkspace />;
}

export async function generateMetadata() {
  return {title:await getLocale()==='ar'?'مزايداتي ونتائجي · بيروت تايم':'My bids and results · Beirut Time'};
}
