import { Suspense } from 'react';
import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import { PageLoading } from '@/shell/foundation/page';
import BusinessPayoutAccount from '@/features/payout-recipients/business';
export async function generateMetadata():Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?'حساب الدفعات · بيروت تايم':'Payout account · Beirut Time'},robots:{index:false,follow:false}};
}
export default async function Page() {
  const locale=await getLocale();
  return <Suspense fallback={<PageLoading label={locale==='ar'?'جار التحميل':'Loading'}/>}><BusinessPayoutAccount/></Suspense>;
}
