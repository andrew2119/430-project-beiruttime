import { getLocale } from '@/shell/locale';
import ReturnsPage from '@/features/orders/returns';
export default function Page() {
  return <ReturnsPage/>;
}
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'الإرجاع · بيروت تايم':'Returns · Beirut Time'},robots:{index:false,follow:false}};
}
