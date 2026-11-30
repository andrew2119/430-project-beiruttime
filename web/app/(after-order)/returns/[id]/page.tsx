import { getLocale } from '@/shell/locale';
import ReturnPage from '@/features/orders/return';
export default async function Page({params,searchParams}:{params:Promise<{id:string}>;searchParams:Promise<{organization_id?:string|string[]}>}) {
  const [{id},{organization_id:organization}]=await Promise.all([params,searchParams]);
  return <ReturnPage id={id} organization={typeof organization==='string'?organization:''}/>;
}
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'الإرجاع · بيروت تايم':'Return · Beirut Time'},robots:{index:false,follow:false}};
}
