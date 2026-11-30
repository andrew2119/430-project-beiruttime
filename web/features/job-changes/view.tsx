'use client';
import { useState } from 'react';
import { Button, ButtonLink, Card, RowSkeleton, Select, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import { refreshSession, signInHref, useSession, useSessionState } from '@/features/identity/session';
import { businessesRead } from '@/features/audit-references/read';
import { watchSummary } from '@/features/buy-now/api';
import { orderWatchRead } from '@/features/orders/read';
import { AnswerForm, ChangeFacts, LISTED, Stale, words } from './changes';
import { changeListRead, selected, type ListedChange } from './read';
import './styles.css';

type Session=NonNullable<ReturnType<typeof useSession>>;
const READS=['orders.read','business.records.read'],ANSWERS=['business.jobs.write','orders.manage'];

export default function JobChanges(){
 const locale=useLocale(),t=words[locale],session=useSession(),state=useSessionState();
 return <PageFrame><PageHeader title={t.title} lead={t.lead}/><PageBody>
  {session?<Changes key={session.access_fingerprint} session={session}/>
   :state==='restoring'?<State kind="loading" title={t.loading}><RowSkeleton/></State>
   :state==='unavailable'?<State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>{void refreshSession().catch(()=>{});}}>{t.retry}</Button></State>
   :<State title={t.signIn} body={t.signInBody}><ButtonLink raised href={signInHref('/business/job-changes',locale)}>{t.signInAction}</ButtonLink></State>}
 </PageBody></PageFrame>;
}
function Changes({session}:{session:Session}){
 const locale=useLocale(),t=words[locale],scope=session.access_fingerprint,grants=session.principal.organization_grants;
 const holds=(organization:string,wanted:string[])=>grants.some(grant=>grant.organization_id===organization&&grant.permissions.some(value=>wanted.includes(value)));
 const businesses=[...new Set(grants.map(grant=>grant.organization_id))].filter(id=>holds(id,[...READS,...ANSWERS]));
 // Staff come here for their business's queue, so it is shown first.
 const [chosen,setChosen]=useState<string|null>(null),organization=chosen??businesses[0]??'';
 const names=usePageRead(businesses.length?businessesRead(scope):null);
 const read=usePageRead(changeListRead(scope,organization));
 const messages={placeholder:t.select,filter:t.filter,emptyTitle:t.noOptions,emptyBody:t.noOptionsBody,close:t.close,loading:t.loading,errorTitle:t.unavailable,errorBody:t.unavailableBody,retry:t.retry};
 const options=[...businesses.map(id=>({value:id,label:names.data?.find(item=>item.id===id)?.public_name??t.business})),{value:'',label:t.personal}];
 // The order page needs the right to read the business's orders, which answering alone does not give.
 const openable=!organization||holds(organization,READS);
 const refused=read.error instanceof ApiError&&[401,403,404].includes(read.error.status);
 return <div className="jc-stack">
  <p className="bt-caption">{t.terms}</p>
  {businesses.length>0&&<Select label={t.view} value={organization} onValueChange={setChosen} options={options} messages={messages}/>}
  {read.error&&read.data&&!refused&&<Stale retry={()=>void read.refetch()}/>}
  {read.error&&(!read.data||refused)?(refused
     ?<State kind="error" title={t.denied} body={t.deniedBody}/>
     :<State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>void read.refetch()}>{t.retry}</Button></State>)
   :!read.data?<div role="status" aria-label={t.loading}><RowSkeleton/><RowSkeleton/></div>
   :<AnswerArrival view="order-changes">{read.data.items.length
     ?<div className="jc-stack">{read.data.items.map(item=><Row key={item.change_id} item={item} scope={scope} organization={organization} openable={openable} held={Boolean(read.error)||read.isFetching} done={()=>read.refetch()}/>)}
       {read.data.items.length>=LISTED&&<p className="bt-caption">{t.recent}</p>}</div>
     :<State title={t.empty} body={organization?t.emptyBusiness:t.emptyBuyer}><ButtonLink raised variant="outline" href={`/${locale}/orders`}>{t.toOrders}</ButtonLink></State>}</AnswerArrival>}
 </div>;
}
function Row({item,scope,organization,openable,held,done}:{item:ListedChange;scope:string;organization:string;openable:boolean;held:boolean;done:()=>unknown}){
 const locale=useLocale(),t=words[locale],watch=usePageRead(item.listing_id?orderWatchRead(item.listing_id):null);
 const name=watch.data?watchSummary(watch.data,locale).name:t.watch;
 return <Card className="jc-card">
  <h2 className="bt-heading">{name}</h2>
  <div className="jc-item"><ChangeFacts item={item}/></div>
  {item.can_answer&&<AnswerForm scope={scope} organization={organization} change={item.change_id} canAccept={item.can_accept} held={held} done={done}/>}
  {openable&&<div className="jc-actions"><ButtonLink raised variant="outline" href={`/${locale}/orders/${encodeURIComponent(item.order_id)}${selected(organization)}`} aria-label={`${t.open}: ${name}`}>{t.open}</ButtonLink></div>}
 </Card>;
}
