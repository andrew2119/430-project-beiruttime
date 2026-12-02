'use client';
import { useState } from 'react';
import { Badge, ButtonLink, Card, RowSkeleton, Select, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { usePageRead } from '@/lib/page-speed/read';
import { businessesRead } from '@/features/audit-references/read';
import { watchSummary } from '@/features/buy-now/api';
import { formatMinor } from '@/features/buy-now/money';
import type { Order } from '@contracts/contracts-orders/allocation';
import { copy } from './copy';
import { ReadFailed, SignedIn, type Session } from './gate';
import { OrderLinks } from './links';
import { orderTitle } from './order-title';
import { CareDiagnosis, careJobName, isCareJob, useCareJob } from './care-job';
import { orderWatchRead, ordersRead, ownedTitlesRead } from './read';
import './styles.css';

const READS=['orders.read','business.records.read'];
export default function OrdersList() {
  const locale=useLocale(),t=copy[locale];
  return <PageFrame><PageHeader title={t.title} lead={t.lead}/><PageBody><SignedIn next="/orders">{session=><Orders key={session.access_fingerprint} session={session}/>}</SignedIn></PageBody></PageFrame>;
}
/** The list read returns the newest orders only. */
const LISTED=100;
/** Catalog names at most this many listings in one read. */
const OWNED_AT_ONCE=50;
function Orders({session}:{session:Session}) {
  const locale=useLocale(),t=copy[locale],scope=session.access_fingerprint;
  const businesses=[...new Set(session.principal.organization_grants.filter(grant=>grant.permissions.some(value=>READS.includes(value))).map(grant=>grant.organization_id))];
  const [organization,setOrganization]=useState('');
  const names=usePageRead(businesses.length?businessesRead(scope):null);
  const read=usePageRead(ordersRead(scope,organization));
  // The buyer's own sold watches are named in one read from Catalog's record of the listing; a sold watch is no longer served publicly.
  const person=session.principal.actor.subject_id;
  const owned=[...new Set((read.data?.items??[]).filter(order=>!organization&&order.buyer_id===person&&!isCareJob(order.order_kind)&&order.listing_id).map(order=>order.listing_id as string))].slice(0,OWNED_AT_ONCE);
  const ownedIds=owned.join(',');
  const titled=usePageRead(owned.length?ownedTitlesRead(scope,ownedIds):null);
  const titles=new Map((titled.data?.items??[]).map(entry=>[entry.id,[entry.brand,entry.model].filter(Boolean).join(' ')]));
  const messages={placeholder:t.select,filter:t.filter,emptyTitle:t.noOptions,emptyBody:t.noOptionsBody,close:t.close,loading:t.loading,errorTitle:t.unavailable,errorBody:t.unavailableBody,retry:t.retry};
  const options=[{value:'',label:t.personal},...businesses.map(id=>({value:id,label:names.data?.find(item=>item.id===id)?.public_name??t.business}))];
  return <div className="orders-stack">
    <OrderLinks session={session}/>
    {businesses.length>0&&<Select label={t.view} value={organization} onValueChange={setOrganization} options={options} messages={messages}/>}
    {read.error?<ReadFailed error={read.error} retry={()=>void read.refetch()}/>
      :!read.data?<div role="status" aria-label={t.loading}><RowSkeleton/><RowSkeleton/></div>
      :<AnswerArrival view="orders">{read.data.items.length
        ?<div className="orders-stack">{read.data.items.map(order=><OrderRow key={order.id} order={order} organization={organization} person={person} scope={scope} batched={owned} titles={titled.isPending&&owned.length>0?undefined:titles}/>)}
          {read.data.items.length>=LISTED&&<p className="bt-caption">{t.recent}</p>}</div>
        :<State title={t.empty} body={t.emptyBody}><ButtonLink raised variant="outline" href={`/${locale}/watches`}>{t.browse}</ButtonLink></State>}</AnswerArrival>}
  </div>;
}
function OrderRow({order,organization,person,scope,batched,titles}:{order:Order;organization:string;person:string;scope:string;batched:string[];titles:Map<string,string>|undefined}) {
  const locale=useLocale(),t=copy[locale];
  // A care job's listing id stands in for the customer's own watch and is never in the catalog.
  const care=isCareJob(order.order_kind)?order.order_kind:null,mine=!organization&&order.buyer_id===person;
  // A listing named in the batch asks the public read only if Catalog did not name it.
  const own=order.listing_id&&batched.includes(order.listing_id)?titles?.get(order.listing_id)||'':'';
  const waiting=!!order.listing_id&&batched.includes(order.listing_id)&&(titles===undefined||!!own);
  const watch=usePageRead(!care&&order.listing_id&&!waiting?orderWatchRead(order.listing_id):null);
  const job=useCareJob(mine?scope:null,order.id,order.order_kind);
  const name=care&&mine?careJobName(care,job.data?.shop,locale):orderTitle(own||(watch.data?watchSummary(watch.data,locale).name:undefined),order.order_kind,t);
  const query=organization?`?organization_id=${encodeURIComponent(organization)}`:'';
  return <Card className="orders-row">
    <div className="orders-copy"><h2 className="bt-heading">{name}</h2>
      {care&&<CareDiagnosis diagnosis={job.data?.diagnosis} locale={locale}/>}
      <p className="orders-meta"><Badge>{t[`state_${order.state}`]}</Badge><span className="bt-caption">{!organization&&order.buyer_id===person?t.buying:t.selling}</span></p>
      {!organization&&order.buyer_id===person&&<p className="bt-number">{formatMinor(order.total_minor,order.currency,locale)}</p>}
    </div>
    <ButtonLink raised variant="outline" href={`/${locale}/orders/${encodeURIComponent(order.id)}${query}`} aria-label={`${t.open}: ${name}`}>{t.open}</ButtonLink>
  </Card>;
}
