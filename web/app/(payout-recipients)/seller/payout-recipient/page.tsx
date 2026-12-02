import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import RecipientPage from '@/features/payout-recipients/page';
export async function generateMetadata():Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?'مستلم العائدات · بيروت تايم':'Payout recipient · Beirut Time'},robots:{index:false,follow:false}};
}
export default function Page() { return <RecipientPage/>; }
