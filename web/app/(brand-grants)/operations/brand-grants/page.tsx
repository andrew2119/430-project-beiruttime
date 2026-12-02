import { getLocale } from '@/shell/locale';
import GrantsView from '@/features/brand-grants/view';
export default function BrandGrantsPage() { return <GrantsView/>; }
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'موافقات العلامات التجارية · بيروت تايم':'Brand approvals · Beirut Time'},robots:{index:false,follow:false}};
}
