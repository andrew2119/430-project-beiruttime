import { getLocale } from '@/shell/locale';
import OrdersList from '@/features/orders/list';
export default function Page() { return <OrdersList/>; }
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'الطلبات · بيروت تايم':'Orders · Beirut Time'},robots:{index:false,follow:false}};
}
