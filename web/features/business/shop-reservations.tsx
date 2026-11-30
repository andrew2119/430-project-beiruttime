'use client';
import { Badge, Button, Card } from '@beirut-time/ui/foundation';
import type { Order } from '@contracts/contracts-orders/allocation';
import orderAr from '@/features/buy-now/ar.json';
import orderEn from '@/features/buy-now/en.json';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import { request } from '@/lib/api/client';
import { useAccessContext } from '@/shell/access-context';
import { BusinessName } from '@/shell/business-name';
import { useLocale } from '@/shell/locale-context';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { BusinessLoading } from './components';
import { useBusinessRead } from './reads';
import { shopCopy } from './shop-reservations-copy';
import { Failed, ShopCareJobs, ShopOffers, ShopStock, useWatchName } from './shop-sections';

type Answer={items:Order[];buyer_names?:Record<string,string>};
/** The newest reservations only: this section is a glance at the shop, not its archive. */
const SHOWN=20;
const tones:Record<Order['state'],'neutral'|'success'|'warning'|'error'>={
  awaiting_notification:'neutral',awaiting_payment:'warning',payment_unknown:'warning',paid_held:'success',expired_fenced:'error',expired_released:'error',
};

const WORK=['business.jobs.write','business.records.read'];

/** The shops the signed-in person works in, each with what their grants there allow. */
export function useStaffShops(){
  const session=useSession();
  return (session?.principal.organization_grants??[]).filter(grant=>
    grant.permissions.some(permission=>[...WORK,'business.stock.write','identity.listings.publish'].includes(permission)));
}

/** A shop's public name as stored, or nothing while it loads or when no shop is asked for. */
export function useShopName(organization:string|undefined){
  const business=useBusinessRead({
    queryKey:['business-v2','shop-name',organization],
    queryFn:()=>request<{public_name:string}>(`/api/web/v1/identity/v1/businesses/${encodeURIComponent(organization??'')}`),
    enabled:!!organization,
  });
  return business.data?.public_name;
}

/** The business start page for shop staff: for each shop, only what their grants there let them see. */
export default function ShopStart(){
  const shops=useStaffShops();
  return <>{shops.map(grant=><Shop key={grant.organization_id} organization={grant.organization_id} permissions={grant.permissions} named={shops.length>1}/>)}</>;
}

function Shop({organization,permissions,named}:{organization:string;permissions:string[];named:boolean}){
  const locale=useLocale(),t=shopCopy[locale];
  const name=useShopName(organization);
  const holds=(permission:string)=>permissions.includes(permission);
  // Each part keeps its heading close to its own content; the parts sit further apart.
  return <>
    {named&&<BusinessName name={name??t.shop}/>}
    {holds('business.records.read')&&<section className="business-shop-part"><Reservations organization={organization}/></section>}
    {holds('identity.listings.publish')&&<section className="business-shop-part"><ShopOffers organization={organization}/></section>}
    {holds('business.stock.write')&&<section className="business-shop-part"><ShopStock organization={organization}/></section>}
    {WORK.some(holds)&&<section className="business-shop-part"><ShopCareJobs organization={organization}/></section>}
  </>;
}

function Reservations({organization}:{organization:string}){
  const locale=useLocale(),t=shopCopy[locale],access=useAccessContext();
  const orders=useBusinessRead({
    queryKey:['business-v2','shop-reservations',access.fingerprint,organization],
    queryFn:()=>authenticatedRequest<Answer>(`/api/web/v1/orders/v1/orders?organization_id=${encodeURIComponent(organization)}`),
  });
  return <>
    <h2 className="bt-heading">{t.title}</h2>
    <p className="bt-text">{t.intro}</p>
    {orders.isPending?<BusinessLoading/>
      :orders.isError?<Failed message={t.unavailable} retry={()=>void orders.refetch()}/>
      :<>
        {orders.data.items.length===0?<p className="bt-text">{t.empty}</p>
          :<div className="business-grid">{orders.data.items.slice(0,SHOWN).map(order=><Reservation key={order.id} order={order} buyer={orders.data.buyer_names?.[order.buyer_id]}/>)}</div>}
        <div><Button raised variant="outline" disabled={orders.isFetching} onClick={()=>void orders.refetch()}>{t.refresh}</Button></div>
      </>}
  </>;
}

function Reservation({order,buyer}:{order:Order;buyer?:string}){
  const locale=useLocale(),t=shopCopy[locale],states=locale==='ar'?orderAr:orderEn,listing=order.listing_id;
  const name=useWatchName(listing);
  const time=order.deadline?formatBeirutDateTime(order.deadline,locale,states.zone):null;
  const open=order.state==='awaiting_notification'||order.state==='awaiting_payment'||order.state==='payment_unknown';
  const clock=time?(open?t.payBy:t.payTimeWas).replace('{time}',()=>time):open?t.payNotStarted:null;
  return <Card className="business-card">
    <h3 className="bt-heading"><bdi>{name}</bdi></h3>
    <p className="bt-text">{t.buyer}: <bdi>{buyer??t.buyerUnnamed}</bdi></p>
    {clock&&<p className="bt-text">{clock}</p>}
    <div><Badge tone={tones[order.state]}>{states[order.state]}</Badge></div>
  </Card>;
}
