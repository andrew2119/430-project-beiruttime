import { Suspense } from 'react';
import { getLocale } from '@/shell/locale';
import { PageLoading } from '@/shell/foundation/page';
import ReductionView from '@/features/reduction/view';
import { copy } from '@/features/reduction/copy';
export async function generateMetadata() {return {title:{absolute:await getLocale()==='ar'?'طلب تصغير السوار · بيروت تايم':'Request bracelet reduction · Beirut Time'},robots:{index:false,follow:false}};}
export default async function Page() {
  const locale=await getLocale();
  return <Suspense fallback={<PageLoading label={copy[locale].loading}/>}><ReductionView/></Suspense>;
}
