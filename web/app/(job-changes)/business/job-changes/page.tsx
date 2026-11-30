import { Suspense } from 'react';
import JobChanges from '@/features/job-changes/view';
import en from '@/features/job-changes/en.json';
import ar from '@/features/job-changes/ar.json';
import { PageLoading } from '@/shell/foundation/page';
import { getLocale } from '@/shell/locale';
export async function generateMetadata(){return {title:{absolute:(await getLocale())==='ar'?'مراجعة تغيير جوهري في العمل · بيروت تايم':'Review a material job change · Beirut Time'}};}
export default async function Page(){
 const t=await getLocale()==='ar'?ar:en;
 return <Suspense fallback={<PageLoading label={t.loading}/>}><JobChanges/></Suspense>;
}
