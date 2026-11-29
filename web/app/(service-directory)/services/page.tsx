import { Suspense } from 'react';
import ServiceDirectory from '@/features/service-directory/view';
import { getLocale } from '@/shell/locale';
import ServicesLoading from './loading';
export async function generateMetadata() { return {title:{absolute:(await getLocale()) === 'ar' ? 'العناية الرسمية · بيروت تايم' : 'Official care · Beirut Time'}}; }
export default function ServicesPage() {
  return <Suspense fallback={<ServicesLoading/>}><ServiceDirectory/></Suspense>;
}
