import BuyingPage from '@/features/pricing/buying';
import { getLocale } from '@/shell/locale';
export async function generateMetadata() { return { title: await getLocale() === 'ar' ? 'جاهزية الشراء' : 'Buying readiness' }; }
export default async function Page({searchParams}:{searchParams:Promise<{reservation_id?:string;quote_id?:string}>}) {const query=await searchParams;return <BuyingPage reservationId={query.reservation_id} quoteId={query.quote_id}/>;}
