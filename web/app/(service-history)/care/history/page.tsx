import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import CareHistory from '@/features/care-history/view';

export async function generateMetadata(): Promise<Metadata> {
  return {title:{absolute:(await getLocale()) === 'ar' ? 'سجل الصيانة · بيروت تايم' : 'Service history · Beirut Time'},robots:{index:false,follow:false}};
}
export default function Page() { return <CareHistory/>; }
