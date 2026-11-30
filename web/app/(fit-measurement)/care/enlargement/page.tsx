import { Suspense } from 'react';
import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import { PageLoading } from '@/shell/foundation/page';
import FitMeasurement from '@/features/fit-measurement/view';
import { pageCopy } from '@/features/fit-measurement/copy';
export async function generateMetadata():Promise<Metadata> {
  const locale=await getLocale();
  return {title:{absolute:`${pageCopy(locale,true).title} · ${locale==='ar'?'بيروت تايم':'Beirut Time'}`},robots:{index:false,follow:false}};
}
export default async function Page() {
  const locale=await getLocale();
  return <Suspense fallback={<PageLoading label={pageCopy(locale,true).loading}/>}><FitMeasurement addLinks/></Suspense>;
}

import '@/features/fit-measurement/styles.css';
