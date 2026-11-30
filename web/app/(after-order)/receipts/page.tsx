import { getLocale } from '@/shell/locale';
import ReceiptsPage from '@/features/orders/receipts';
export default function Page() {
  return <ReceiptsPage/>;
}
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'الإيصالات · بيروت تايم':'Receipts · Beirut Time'},robots:{index:false,follow:false}};
}
