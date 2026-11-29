import PricingPage from '@/features/pricing/quotes';
import { getLocale } from '@/shell/locale';
export async function generateMetadata() { return { title: await getLocale() === 'ar' ? 'الأسعار الدقيقة' : 'Exact prices' }; }
export default async function Page({searchParams}:{searchParams:Promise<{quote_id?:string}>}) { const query=await searchParams; return <PricingPage initialId={query.quote_id}/>; }
