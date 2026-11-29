import OffersPage from '@/features/offers/page';
import { getLocale } from '@/shell/locale';
export async function generateMetadata() { return { title: await getLocale() === 'ar' ? 'العروض' : 'Offers' }; }
export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
 const query=await searchParams;const listing=typeof query.listing==='string'&&/^[0-9a-f-]{36}$/i.test(query.listing)?query.listing:undefined;
 return <OffersPage initialListing={listing}/>;
}
