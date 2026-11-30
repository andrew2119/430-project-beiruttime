import { getLocale } from '@/shell/locale';
import SellerProfile from '@/features/seller-profile/view';
export async function generateMetadata() {
 const locale=await getLocale();
 return {title:locale==='ar'?'صفحة البائع · بيروت تايم':'Seller profile · Beirut Time'};
}
export default async function Page({params}:{params:Promise<{id:string}>}) {
 const {id}=await params;
 return <SellerProfile key={id} id={id}/>;
}
