import { getLocale } from '@/shell/locale';
import SellerView from '@/features/identity/seller-view';
export async function generateMetadata() { return { title: await getLocale() === 'ar' ? 'التحقق من البائع الفردي' : 'Private seller verification' }; }
export default function Page() { return <SellerView/>; }
