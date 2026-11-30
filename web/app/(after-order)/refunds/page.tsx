import { getLocale } from '@/shell/locale';
import RefundsPage from '@/features/orders/refunds';
export default function Page() {
  return <RefundsPage/>;
}
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'المبالغ المستردة · بيروت تايم':'Refunds · Beirut Time'},robots:{index:false,follow:false}};
}
