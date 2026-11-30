'use client';
import { useState, type ReactNode } from 'react';
import { ButtonLink, Card, RowSkeleton, Select, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { usePageRead } from '@/lib/page-speed/read';
import { businessesRead } from '@/features/audit-references/read';
import { watchSummary } from '@/features/buy-now/api';
import { formatNumber } from '../../../packages/ui/src/foundation/numbers';
import { afterCopy } from './after-copy';
import { copy } from './copy';
import { SignedIn, type Session } from './gate';
import { orderTitle } from './order-title';
import { orderRead, orderWatchRead } from './read';
import './styles.css';

export const RECORDS=['orders.read','business.records.read'];
/** The list reads return the newest records only. */
const LISTED=100;

export function AfterPage({title,lead,next,children}:{title:string;lead:string;next:string;children:(session:Session)=>ReactNode}) {
  const locale=useLocale(),t=copy[locale];
  return <PageFrame><PageHeader title={title} lead={lead} actions={<ButtonLink raised variant="outline" href={`/${locale}/orders`}>{t.all}</ButtonLink>}/>
    <PageBody><SignedIn next={next}>{session=><div key={session.access_fingerprint} className="orders-stack">{children(session)}</div>}</SignedIn></PageBody></PageFrame>;
}
/** Personal records, or one business this person may see with any of these permissions. */
export function useBusinessView(session:Session,permissions:string[]) {
  const locale=useLocale(),t=copy[locale];
  const businesses=[...new Set(session.principal.organization_grants.filter(grant=>grant.permissions.some(value=>permissions.includes(value))).map(grant=>grant.organization_id))];
  const [organization,setOrganization]=useState('');
  const names=usePageRead(businesses.length?businessesRead(session.access_fingerprint):null);
  const messages={placeholder:t.select,filter:t.filter,emptyTitle:t.noOptions,emptyBody:t.noOptionsBody,close:t.close,loading:t.loading,errorTitle:t.unavailable,errorBody:t.unavailableBody,retry:t.retry};
  const options=[{value:'',label:t.personal},...businesses.map((id,index)=>({value:id,label:names.data?.find(item=>item.id===id)?.public_name
    // Without names, the choices still have to be told apart.
    ??(businesses.length>1?`${t.business} ${formatNumber(index+1,locale)}`:t.business)}))];
  const picker=businesses.length>0?<Select label={t.view} value={organization} onValueChange={setOrganization} options={options} messages={messages}/>:null;
  return {organization,picker};
}
export function AfterRows({count,empty,emptyBody,children}:{count:number;empty:string;emptyBody:string;children:ReactNode}) {
  const locale=useLocale(),t=copy[locale];
  if(!count)return <State title={empty} body={emptyBody}><ButtonLink raised variant="outline" href={`/${locale}/orders`}>{t.all}</ButtonLink></State>;
  return <div className="orders-stack">{children}{count>=LISTED&&<p className="bt-caption">{afterCopy[locale].newest}</p>}</div>;
}
export function AfterLoading() {
  const locale=useLocale();
  return <div role="status" aria-label={copy[locale].loading}><RowSkeleton/><RowSkeleton/></div>;
}
export type OrderRef={scope:string;organization:string;id:string};
/** Pass the order where it can be a care job; returns and payouts are sales only. */
export function useWatchName(listing:string|null|undefined,order?:OrderRef) {
  const locale=useLocale(),watch=usePageRead(listing?orderWatchRead(listing):null);
  // Only a watch with no public page needs the order's kind to be told apart.
  const one=usePageRead(order&&(listing===null||watch.error)?orderRead(order.scope,order.id,order.organization):null);
  return orderTitle(watch.data?watchSummary(watch.data,locale).name:undefined,one.data?.order.order_kind,copy[locale]);
}
export function WatchRow({listing,order,href,action,children}:{listing:string|null;order?:OrderRef;href:string;action:string;children:ReactNode}) {
  const name=useWatchName(listing,order);
  return <Card className="orders-row">
    <div className="orders-copy"><h2 className="bt-heading">{name}</h2>{children}</div>
    <ButtonLink raised variant="outline" href={href} aria-label={`${action}: ${name}`}>{action}</ButtonLink>
  </Card>;
}
export const selectedQuery=(organization:string)=>organization?`?organization_id=${encodeURIComponent(organization)}`:'';
