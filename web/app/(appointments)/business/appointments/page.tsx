import { Suspense } from 'react';
import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import { PageLoading } from '@/shell/foundation/page';
import BusinessAppointments from '@/features/appointments/business';
import en from '@/features/appointments/en.json';
import ar from '@/features/appointments/ar.json';
export async function generateMetadata():Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?`${ar.businessTitle} · بيروت تايم`:`${en.businessTitle} · Beirut Time`},robots:{index:false,follow:false}};
}
export default async function Page() {
  const locale=await getLocale();
  return <Suspense fallback={<PageLoading label={(locale==='ar'?ar:en).loading}/>}><BusinessAppointments/></Suspense>;
}
