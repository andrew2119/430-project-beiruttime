import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import SellerView from '@/features/identity/seller-view';
export async function generateMetadata():Promise<Metadata> {
  return { title: { absolute: await getLocale() === 'ar' ? 'التحقق من البائع الفردي · بيروت تايم' : 'Private seller verification · Beirut Time' } };
}
export default function Page() { return <SellerView/>; }
