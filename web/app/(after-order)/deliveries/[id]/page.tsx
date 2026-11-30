import { getLocale } from '@/shell/locale';
import DeliveryPage from '@/features/orders/delivery';
export default async function Page({params,searchParams}:{params:Promise<{id:string}>;searchParams:Promise<{organization_id?:string|string[]}>}) {
  const [{id},{organization_id:organization}]=await Promise.all([params,searchParams]);
  return <DeliveryPage id={id} organization={typeof organization==='string'?organization:''}/>;
}
export async function generateMetadata() {
  return {title:{absolute:(await getLocale())==='ar'?'التسليم · بيروت تايم':'Delivery · Beirut Time'},robots:{index:false,follow:false}};
}
