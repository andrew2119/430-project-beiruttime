import { getLocale } from '@/shell/locale';
import DeliveriesPage from '@/features/orders/deliveries';
export default function Page() {
  return <DeliveriesPage/>;
}
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'التسليم · بيروت تايم':'Deliveries · Beirut Time'},robots:{index:false,follow:false}};
}
