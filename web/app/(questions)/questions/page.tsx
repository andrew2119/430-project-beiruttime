import ListingQuestionsPage from '@/features/listing-questions/view';
import { getLocale } from '@/shell/locale';

export async function generateMetadata() {
 const locale=await getLocale();
 return {title:locale==='ar'?'أسئلة عن الساعة · بيروت تايم':'Watch questions · Beirut Time'};
}
export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
 const query=await searchParams;const listing=typeof query.listing==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.listing)?query.listing:undefined;
 return <ListingQuestionsPage initialListing={listing}/>;
}
