'use client';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { Badge, Button, ButtonLink, Card, Fold, Input, Radio, State } from '@beirut-time/ui/foundation';
import type { OfferDraft, QuotePage } from '@contracts/contracts-pricing/quotes';
import type { BuyerReservation } from '@contracts/contracts-orders/allocation';
import type { Readiness } from '@contracts/contracts-comms/inbox';
import { command, Desk, Failure, Loading, PrivateGate, useCopy } from './shared';
import { editableAmount, money, parseMinor, validReference } from './money';
import { QuoteFees } from './quotes';
import { paymentDeadline } from './readiness';
import { stableOperation } from './quote-commands';
const base='/api/web/v1/communications/v1/buying';
const pageSize=20;
const when=(value:string,locale:string)=>new Date(value).toLocaleString(locale==='ar'?'ar-LB':'en-GB',{timeZone:'Asia/Beirut'});
type ReservationPage={items:BuyerReservation[];next_cursor:string|null};

function PaymentClock({value}:{value:unknown}) {
  const {locale,t}=useCopy(),deadline=paymentDeadline(value);
  return <><p className="bt-text">{deadline.state==='known'?<>{t.deadline}: <time dateTime={deadline.value}>{when(deadline.value,locale)}</time></>:deadline.state==='notification_pending'?t.notificationPending:t.deadlineUnavailable}</p><p className="l14-copy">{t.paymentClock}</p></>;
}
/** One of the buyer's own records to pick from; the list is read only while it is open. */
function Pick({label,name,value,none,choices,open,onOpenChange,onChange,state,more}:{label:string;name:string;value:string;none:string;choices:{value:string;label:string}[];open:boolean;onOpenChange:(open:boolean)=>void;onChange:(value:string)=>void;state:ReactNode;more?:ReactNode}) {
  return <Fold label={label} open={open} onOpenChange={onOpenChange}>{state??<fieldset className="l14-scope"><legend className="bt-sr-only">{label}</legend>
    {[{value:'',label:none},...choices].map(choice=><Radio key={choice.value||'none'} name={name} value={choice.value} label={choice.label} checked={value===choice.value} onCheckedChange={checked=>{if(checked)onChange(choice.value);}}/>)}
    {more}
  </fieldset>}</Fold>;
}
function Buying({reservationId,quoteId}:{reservationId?:string;quoteId?:string}) {
  const {locale,t}=useCopy(),session=useSession()!,client=useQueryClient(),scope=session.access_fingerprint;
  // One pick at a time: a reservation brings its own fee preview, so it wins over a preview named beside it.
  const linked=reservationId&&validReference(reservationId)?reservationId:'';
  const [selection,setSelection]=useState({reservation:linked,quote:!linked&&quoteId&&validReference(quoteId)?quoteId:''});
  const [reservationsOpen,setReservationsOpen]=useState(false),[quotesOpen,setQuotesOpen]=useState(false);
  const [chosen,setChosen]=useState<BuyerReservation|null>(null);
  const [amount,setAmount]=useState(''),[editing,setEditing]=useState<OfferDraft|null>(null),[localError,setLocalError]=useState<unknown>(null);
  const operation=useRef(new Map<string,string>()),field=useRef<HTMLInputElement>(null);
  const statusLabel=(status:string)=>({available:t.available,unavailable:t.unavailable,denied:t.denied,not_selected:t.not_selected,binding_unavailable:t.bindingUnavailable,binding_mismatch:t.bindingMismatch} as Record<string,string>)[status]??t.unavailable;
  const stateLabel=(state:string)=>({awaiting_notification:t.awaitingNotification,awaiting_payment:t.awaitingPayment,payment_unknown:t.paymentUnknown,expired_fenced:t.expiredFenced} as Record<string,string>)[state]??t.unavailable;
  const purposeLabel=(purpose:string)=>({purchase:t.purchase,offer:t.offer,bid:t.bid,business_quote:t.business_quote} as Record<string,string>)[purpose]??t.purchase;
  const readiness=useQuery({queryKey:['l07',scope,'readiness',selection],queryFn:({signal})=>{const params=new URLSearchParams();if(selection.reservation) params.set('reservation_id',selection.reservation);if(selection.quote) params.set('quote_id',selection.quote);return authenticatedRequest<Readiness>(`${base}/readiness?${params}`,{signal});}});
  // A list is read once each time it is opened; nothing re-reads it behind the buyer's back.
  const once={staleTime:Infinity,refetchOnReconnect:false,refetchOnWindowFocus:false} as const;
  const openList=(name:string,setOpen:(open:boolean)=>void)=>(open:boolean)=>{if(open)void client.resetQueries({queryKey:['l07',scope,name],exact:true});setOpen(open);};
  const reservations=useInfiniteQuery({queryKey:['l07',scope,'pick-reservations'],enabled:reservationsOpen,...once,initialPageParam:'',
    queryFn:({pageParam,signal})=>authenticatedRequest<ReservationPage>(`/api/web/v1/orders/v1/me/reservations?limit=${pageSize}${pageParam?`&cursor=${encodeURIComponent(pageParam)}`:''}`,{signal}),
    getNextPageParam:last=>last.next_cursor??undefined});
  const quotes=useInfiniteQuery({queryKey:['l07',scope,'pick-quotes'],enabled:quotesOpen,...once,initialPageParam:1,
    queryFn:({pageParam,signal})=>authenticatedRequest<QuotePage>(`/api/web/v1/pricing/v1/quotes?page=${pageParam}&page_size=${pageSize}`,{signal}),
    getNextPageParam:last=>last.page*last.page_size<last.total?last.page+1:undefined});
  const save=useMutation({mutationFn:async(body:{subject_id:string;subject_revision:number;currency:'USD';amount_minor:number;expected_revision?:number})=>{
    const key=stableOperation(operation.current,{body,id:editing?.id});
    return authenticatedRequest<OfferDraft>(base+'/drafts'+(editing?'/'+editing.id:''),command(body,key,editing?'PUT':'POST'));
  },onSuccess:draft=>{setEditing(draft);void client.invalidateQueries({queryKey:['l07',scope,'readiness']});}});
  const data=readiness.data,record=data?.reservation.record,picked=data?.quote.record;
  // The draft is for the watch in the picked fee preview, or the draft being edited; nobody types a reference.
  const target=editing?{subject_id:editing.subject_id,subject_revision:editing.subject_revision}:picked?{subject_id:picked.subject_id,subject_revision:picked.subject_revision}:null;
  // A reservation and a fee preview are picked one at a time: the reservation brings its own preview.
  const select=(next:{reservation:string;quote:string})=>{setSelection(next);setLocalError(null);if(!editing&&!save.isPending){setAmount('');save.reset();}};
  // A reservation still waiting for its payment notice cannot be read back yet, so the picked row says why.
  const waiting=chosen?.reservation_id===selection.reservation&&chosen.state==='awaiting_notification'&&data?.reservation.status==='unavailable';
  const edit=(draft:OfferDraft)=>{setEditing(draft);setAmount(editableAmount(draft.amount_minor,draft.currency));setLocalError(null);save.reset();field.current?.focus();};
  const submit=(event:FormEvent)=>{event.preventDefault();setLocalError(null);if(!target)return;try {save.mutate({...target,amount_minor:parseMinor(amount,'USD'),currency:'USD',...(editing?{expected_revision:editing.revision}:{})});}catch(error){setLocalError(error);field.current?.focus();}};
  const reservationItems=reservations.data?.pages.flatMap(page=>page.items)??[];
  const reservationChoices=reservationItems.filter(item=>item.currency==='USD').map(item=>({value:item.reservation_id,label:[money(item.total_minor,item.currency,locale),stateLabel(item.state),item.expires_at?`${t.deadline}: ${when(item.expires_at,locale)}`:'',item.is_demo?t.sampleWatch:''].filter(Boolean).join(' · ')}));
  const quoteChoices=(quotes.data?.pages.flatMap(page=>page.items)??[]).filter(item=>item.currency==='USD').map(item=>({value:item.id,label:`${money(item.payable_minor,item.currency,locale)} · ${purposeLabel(item.purpose)} · ${when(item.created_at,locale)}`}));
  const listState=(query:{isPending:boolean;error:unknown;refetch:()=>unknown},count:number,empty:ReactNode)=>query.isPending?<Loading/>:query.error?<Failure error={query.error} retry={()=>void query.refetch()} next="/buying"/>:count===0?empty:null;
  const more=(query:{hasNextPage:boolean;isFetchingNextPage:boolean;fetchNextPage:()=>unknown})=>query.hasNextPage?<div className="l14-actions"><Button raised variant="outline" busy={query.isFetchingNextPage} onClick={()=>void query.fetchNextPage()}>{t.showMore}</Button></div>:undefined;
  const drafts=data?.drafts.filter(draft=>draft.currency==='USD')??[];
  return <>
    <p className="bt-text l14-note">{t.noCommitment}</p>
    <div className="l14-grid">
      <Card className="l14-stack"><h2 className="bt-heading">{t.reservation}</h2>
        <Pick label={t.pickReservation} name="readiness-reservation" none={t.noReservation} value={selection.reservation} open={reservationsOpen} onOpenChange={openList('pick-reservations',setReservationsOpen)}
          onChange={value=>{setChosen(reservationItems.find(item=>item.reservation_id===value)??null);select({reservation:value,quote:''});}} choices={reservationChoices} more={more(reservations)}
          state={listState(reservations,reservationChoices.length,<State title={t.noReservations} body={t.noReservationsBody} headingLevel={3}><Link className="l14-help" href={`/${locale}/watches`}>{t.browseWatches}</Link></State>)}/>
        {readiness.isPending?<Loading/>:<Failure error={readiness.error} retry={()=>void readiness.refetch()} next="/buying"/>}
        {data&&<>
          {waiting?<><p className="bt-text">{t.state}: {t.awaitingNotification}</p><p className="bt-text">{t.notificationPending}</p></>:<p className="bt-text">{t.reservation}: {statusLabel(data.reservation.status)}</p>}
          {record?.currency==='USD'&&<div className="l14-stack">
            {record.is_demo&&<div className="l14-row"><Badge>{t.sampleWatch}</Badge></div>}
            <p className="bt-text">{t.state}: {stateLabel(record.state)}</p>
            <p className="bt-text">{t.orderTotal}: <bdi dir="ltr">{money(record.total_minor,record.currency,locale)}</bdi></p>
            <PaymentClock value={record.deadline}/>
            {/* The reservation is an order: its own page is where the person pays and follows it. */}
            <div className="l14-actions">{record.state==='awaiting_payment'&&<ButtonLink raised href={`/${locale}/checkout/${encodeURIComponent(record.id)}`}>{t.payNow}</ButtonLink>}<ButtonLink raised variant="outline" href={`/${locale}/checkout/${encodeURIComponent(record.id)}`}>{t.openReservation}</ButtonLink></div>
          </div>}
          <p className="l14-copy">{t.reservationInfo}</p>
          <p className="l14-copy">{t.routeInfo}</p>
        </>}
      </Card>
      <Card className="l14-stack"><h2 className="bt-heading">{t.allQuotes}</h2>
        <Pick label={t.pickQuote} name="readiness-quote" none={t.noQuote} value={selection.quote||(selection.reservation?picked?.id??'':'')} open={quotesOpen} onOpenChange={openList('pick-quotes',setQuotesOpen)}
          onChange={value=>select({reservation:'',quote:value})} choices={quoteChoices} more={more(quotes)}
          state={listState(quotes,quoteChoices.length,<State title={t.noQuotesYet} body={t.noQuotesBody} headingLevel={3}><Link className="l14-help" href={`/${locale}/prices`}>{t.makePreview}</Link></State>)}/>
        {data&&<>
          <p className="bt-text">{t.allQuotes}: {statusLabel(data.quote.status)}</p>
          {picked?.currency==='USD'?<QuoteFees quote={picked} seller={false}/>:<p className="l14-copy">{data.quote.status==='not_selected'?t.quoteMissing:data.quote.status==='binding_unavailable'?t.bindingUnavailable:data.quote.status==='binding_mismatch'?t.bindingMismatch:t.unavailable}</p>}
        </>}
      </Card>
    </div>
    <Card className="l14-stack"><h2 className="bt-heading">{editing?t.edit:t.saveDraft}</h2>
      {target?<form className="l14-form" noValidate onSubmit={submit}>
        <p className="bt-text">{editing?t.draftEditing:t.draftFor}</p>
        <Input ref={field} name="draft_amount" label={t.amount} required inputMode="decimal" autoComplete="off" readOnly={save.isPending} value={amount} onValueChange={value=>{setAmount(value);setLocalError(null);if(save.isError||save.isSuccess)save.reset();}}/>
        <div className="l14-actions"><Button raised type="submit" busy={save.isPending}>{save.isPending?t.working:t.saveDraft}</Button>{editing&&<Button raised variant="outline" disabled={save.isPending} onClick={()=>{setEditing(null);setAmount('');save.reset();}}>{t.cancelEdit}</Button>}</div>
      </form>:<State title={t.saveDraft} body={t.draftNeedsQuote} headingLevel={3}/>}
      <Failure error={localError||save.error} retry={save.variables&&!(save.error instanceof ApiError&&save.error.status===409)?()=>save.mutate(save.variables!):undefined} next="/buying"/>
      {save.isSuccess&&<p className="bt-text" role="status">{t.saved}</p>}
      <p className="l14-copy">{t.noCommitment}</p>
    </Card>
    <section className="l14-stack" aria-labelledby="buying-drafts"><h2 id="buying-drafts" className="bt-heading">{t.drafts}</h2>
      {readiness.isSuccess&&(drafts.length===0?<State title={t.drafts} body={t.emptyDrafts} headingLevel={3}/>:<ul className="l14-lines">{drafts.map(draft=><li key={draft.id} className="l14-line"><div className="l14-row"><strong><bdi dir="ltr">{money(draft.amount_minor,draft.currency,locale)}</bdi></strong><Badge>{t.draft}</Badge><Button raised variant="ghost" disabled={save.isPending} onClick={()=>edit(draft)}>{t.edit}</Button></div></li>)}</ul>)}
    </section>
  </>;
}
/** The wall's return path keeps whichever reservation and quote the address named. */
function buyingPath({reservationId,quoteId}:{reservationId?:string;quoteId?:string}) {const named=new URLSearchParams();if(reservationId)named.set('reservation_id',reservationId);if(quoteId)named.set('quote_id',quoteId);const query=named.toString();return query?`/buying?${query}`:'/buying';}
export default function BuyingPage(props:{reservationId?:string;quoteId?:string}) {const {t}=useCopy(),session=useSession();return <Desk title={t.buyingTitle} intro={t.buyingIntro} current="buying"><PrivateGate purpose="buying" next={buyingPath(props)}>{session&&<Buying key={session.access_fingerprint} reservationId={props.reservationId} quoteId={props.quoteId}/>}</PrivateGate></Desk>;}
