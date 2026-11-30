import { Suspense } from 'react';
import { PageLoading } from '@/shell/foundation/page';
import ServiceDirectory from '@/features/service-directory/view';
import { getLocale } from '@/shell/locale';
export async function generateMetadata() {
  return { title: { absolute: (await getLocale()) === 'ar' ? 'خدمات العناية بالساعات · بيروت تايم' : 'Watch care services · Beirut Time' } };
}
export default async function ServicesPage() {
  const locale = await getLocale();
  return <Suspense fallback={<PageLoading label={locale==='ar'?'جارٍ تحميل الدليل…':'Loading the directory…'}/>}><ServiceDirectory/></Suspense>;
}
