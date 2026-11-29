'use client';
import { Badge, Button, Card } from '@beirut-time/ui/foundation';
import type { Order } from '@contracts/contracts-orders/allocation';
import { buyNowApi, watchSummary } from '@/features/buy-now/api';
import orderAr from '@/features/buy-now/ar.json';
import orderEn from '@/features/buy-now/en.json';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import { request } from '@/lib/api/client';
import { useAccessContext } from '@/shell/access-context';
import { businessLabel } from '@/shell/business-name';
import { useLocale } from '@/shell/locale-context';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { BusinessLoading } from './components';
import { useBusinessRead } from './reads';
import { shopCopy } from './shop-reservations-copy';

type Answer={items:Order[];buyer_names?:Record<string,string>};
/** The newest reservations only: this section is a glance at the shop, not its archive. */
const SHOWN=20;
const tones:Record<Order['state'],'neutral'|'success'|'warning'|'error'>={
  awaiting_notification:'neutral',awaiting_payment:'warning',payment_unknown:'warning',paid_held:'success',expired_fenced:'error',expired_released:'error',
};

/** Shop staff see the reservations of each shop whose records they may read. Anyone else sees nothing. */
export default function ShopReservations(){
  const session=useSession();
  const shops=(session?.principal.organization_grants??[]).filter(grant=>grant.permissions.includes('business.records.read'));
  return <>{shops.map(grant=><Shop key={grant.organization_id} organization={grant.organization_id}/>)}</>;
}

function Shop({organization}:{organization:string}){
  const locale=useLocale(),t=shopCopy[locale],access=useAccessContext();
  const orders=useBusinessRead({
    queryKey:['business-v2','shop-reservations',access.fingerprint,organization],
    queryFn:()=>authenticatedRequest<Answer>(`/api/web/v1/orders/v1/orders?organization_id=${encodeURIComponent(organization)}`),
  });
  const business=useBusinessRead({
    queryKey:['business-v2','shop-name',organization],
    queryFn:()=>request<{public_name:string}>(`/api/web/v1/identity/v1/businesses/${encodeURIComponent(organization)}`),
  });
  const shop=business.data?businessLabel(business.data.public_name,locale):t.shop;
  // Plain siblings: the page's own content column spaces them.
  return <>
    <h2 className="bt-heading">{t.title}</h2>
    <p className="bt-text">{t.intro.replace('{shop}',()=>shop)}</p>
    {orders.isPending?<BusinessLoading/>
      :orders.isError?<><p className="bt-text" role="alert">{t.unavailable}</p><div><Button raised onClick={()=>void orders.refetch()}>{t.retry}</Button></div></>
      :<>
        {orders.data.items.length===0?<p className="bt-text">{t.empty}</p>
          :<div className="business-grid">{orders.data.items.slice(0,SHOWN).map(order=><Reservation key={order.id} order={order} buyer={orders.data.buyer_names?.[order.buyer_id]}/>)}</div>}
        <div><Button raised variant="outline" disabled={orders.isFetching} onClick={()=>void orders.refetch()}>{t.refresh}</Button></div>
      </>}
  </>;
}

function Reservation({order,buyer}:{order:Order;buyer?:string}){
  const locale=useLocale(),t=shopCopy[locale],states=locale==='ar'?orderAr:orderEn,listing=order.listing_id;
  const watch=useBusinessRead({
    queryKey:['business-v2','shop-watch',listing,locale],
    queryFn:()=>buyNowApi.watch(listing??''),
    enabled:!!listing,
  });
  const name=watch.data?watchSummary(watch.data,locale).name:!listing||watch.isError?t.watchUnavailable:t.watchLoading;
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
