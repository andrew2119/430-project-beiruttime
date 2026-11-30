import { getLocale } from '@/shell/locale';
import ReviewsScreen from '@/features/transaction-reviews/screen';
export async function generateMetadata() {
 const locale=await getLocale();
 return {title:locale==='ar'?'التقييمات · بيروت تايم':'Reviews · Beirut Time'};
}
export default async function Page({searchParams}:{searchParams:Promise<{seller?:string|string[]}>}) {
 const {seller}=await searchParams;
 const id=typeof seller==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(seller)?seller:null;
 return <ReviewsScreen key={id??''} seller={id}/>;
}
