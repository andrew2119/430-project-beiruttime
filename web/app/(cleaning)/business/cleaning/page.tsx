import { Suspense } from 'react';
import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import { PageLoading } from '@/shell/foundation/page';
import BusinessCleaning from '@/features/cleaning/business';
import { businessCopy } from '@/features/cleaning/business-copy';
export async function generateMetadata():Promise<Metadata> {
  const locale=await getLocale();
  return {title:{absolute:`${businessCopy[locale].title} · ${locale==='ar'?'بيروت تايم':'Beirut Time'}`},robots:{index:false,follow:false}};
}
export default async function Page() {
  const locale=await getLocale();
  return <Suspense fallback={<PageLoading label={businessCopy[locale].loading}/>}><BusinessCleaning/></Suspense>;
}
