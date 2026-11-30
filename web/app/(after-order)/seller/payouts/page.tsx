import { getLocale } from '@/shell/locale';
import PayoutsPage from '@/features/orders/payouts';
export default function Page() {
  return <PayoutsPage/>;
}
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'الدفعات للبائع · بيروت تايم':'Payouts · Beirut Time'},robots:{index:false,follow:false}};
}
