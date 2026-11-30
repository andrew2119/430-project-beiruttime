import { getLocale } from '@/shell/locale';
import OrderPage from '@/features/orders/detail';
export default async function Page({params,searchParams}:{params:Promise<{id:string}>;searchParams:Promise<{organization_id?:string|string[]}>}) {
  const [{id},{organization_id:organization}]=await Promise.all([params,searchParams]);
  return <OrderPage id={id} organization={typeof organization==='string'?organization:''}/>;
}
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'الطلبات · بيروت تايم':'Orders · Beirut Time'},robots:{index:false,follow:false}};
}
