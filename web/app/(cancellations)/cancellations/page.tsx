import { getLocale } from '@/shell/locale';
import Cancellations from '@/features/cancellations/page';
export default function Page() {
  return <Cancellations/>;
}
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'إلغاء حجز · بيروت تايم':'Cancel a reservation · Beirut Time'},robots:{index:false,follow:false}};
}
