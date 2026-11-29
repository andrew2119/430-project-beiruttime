import { Suspense } from 'react';
import BrandDecisions from '@/features/brand-decisions/view';
import en from '@/features/brand-decisions/en.json';
import ar from '@/features/brand-decisions/ar.json';
import { PageLoading } from '@/shell/foundation/page';
import { getLocale } from '@/shell/locale';
export async function generateMetadata(){return {title:{absolute:(await getLocale())==='ar'?'قرارات طلبات التخصيص · بيروت تايم':'Brand customization decisions · Beirut Time'}};}
export default async function Page(){
 const t=await getLocale()==='ar'?ar:en;
 return <Suspense fallback={<PageLoading label={t.loading}/>}><BrandDecisions/></Suspense>;
}
