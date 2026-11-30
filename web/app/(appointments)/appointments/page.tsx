import { Suspense } from 'react';
import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import { PageLoading } from '@/shell/foundation/page';
import Appointments from '@/features/appointments/view';
import en from '@/features/appointments/en.json';
import ar from '@/features/appointments/ar.json';
export async function generateMetadata():Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?`${ar.title} · بيروت تايم`:`${en.title} · Beirut Time`},robots:{index:false,follow:false}};
}
export default async function Page() {
  const locale=await getLocale();
  return <Suspense fallback={<PageLoading label={(locale==='ar'?ar:en).loading}/>}><Appointments/></Suspense>;
}
