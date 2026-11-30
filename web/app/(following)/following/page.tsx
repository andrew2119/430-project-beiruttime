import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import FollowingPage from '@/features/seller-follows/page';
export async function generateMetadata():Promise<Metadata> {
  return {title:{absolute:(await getLocale())==='ar'?'المتابَعون · بيروت تايم':'Following · Beirut Time'},robots:{index:false,follow:false}};
}
export default function Page() {return <FollowingPage/>;}
