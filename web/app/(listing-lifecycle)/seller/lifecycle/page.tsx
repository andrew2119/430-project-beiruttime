import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import LifecyclePage from '@/features/listing-lifecycle/view';

export async function generateMetadata(): Promise<Metadata> {
  return {title:{absolute:(await getLocale()) === 'ar' ? 'توفر الإعلان · بيروت تايم' : 'Listing availability · Beirut Time'},robots:{index:false,follow:false}};
}
export default function Page() { return <LifecyclePage/>; }
