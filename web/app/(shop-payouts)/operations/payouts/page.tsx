import { getLocale } from '@/shell/locale';
import PayoutsView from '@/features/shop-payouts/view';
export default function ShopPayoutsPage() { return <PayoutsView/>; }
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'الدفعات · بيروت تايم':'Payouts · Beirut Time'},robots:{index:false,follow:false}};
}
