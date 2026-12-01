'use client';
import {useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import Link from 'next/link';
import {useInfiniteQuery,useQuery} from '@tanstack/react-query';
import {AnimatedList,Badge,Button,ButtonLink,Card,Checkbox,ImageFrame,RowSkeleton,Skeleton,State,WatchImage} from '@beirut-time/ui/foundation';
import {Watch} from 'lucide-react';
import {PageBody,PageFrame,PageHeader} from '@/shell/foundation/page';
import {useLocale} from '@/shell/locale-context';
import {authenticatedRequest,useSession,signInHref} from '@/features/identity/session';
import {ApiError} from '@/lib/api/client';
import {readNonSecretDraft,saveNonSecretDraft} from '@/shell/private-state';
import type {AllocationOperation,BuyerReservation,Order} from '@contracts/contracts-orders/allocation';
import type {ExactQuote} from '@contracts/contracts-orders/payments';
import {formatBeirutDateTime} from '../../../packages/ui/src/foundation/numbers';
import {buyNowApi,watchSummary,type ReservationPage,type WatchSummary} from './api';
import {copy,errorText,feesHref,ownReservation,useNow} from './copy';
import {formatDollarText,formatMinor} from './money';
import {connectedCopy,fill} from './connected-copy';
import {readQuoteSelection,rememberQuoteSelection,clearQuoteSelection} from './quote-memory';
import {CareDiagnosis,careJobName,isCareJob,useCareJob,type CareKind} from '@/features/orders/care-job';

type Copy=typeof connectedCopy.en;
type Locale='en'|'ar';
type Context={listing:{id:string;revision:number;physical_watch_id:string;is_demo:boolean;facts:{brand:string;model:string;currency:'USD'|'LBP';price_minor:number}};watch:{watch_id:string;listing_id:string;revision:number;status:string;sale_mode:string}};
type Intent={owner:string;listingId:string;watch:string;quote:string;body:{watch_id:string;quote_id:string;expected_revision:number};key:string};
function stored(owner:string):Intent|null{try{const v=JSON.parse(readNonSecretDraft(owner,'checkout-operation')??'null');return v?.owner===owner?v:null;}catch{return null;}}
function persistIntent(owner:string,intent:Intent|null){try{saveNonSecretDraft(owner,'checkout-operation',JSON.stringify(intent));}catch{/* Storage is optional; never change an acknowledgement. */}}
const pricing='/api/web/v1/pricing/v1/quotes';
function post(body:unknown,key:string):RequestInit{return {method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)};}
const quoteLines=[['price','price_minor'],['fee','buyer_fee_minor'],['shipping','shipping_minor'],['tax','tax_minor'],['total','payable_minor']] as const;
const orderHref=(locale:Locale,id:string)=>`/${locale}/checkout/${encodeURIComponent(id)}`;

export default function Checkout({listingId='',watchId=''}:{listingId?:string;watchId?:string}){
  const locale=useLocale(),t=connectedCopy[locale],session=useSession();
  const boundary=useQuery({queryKey:['l08-orders',session?.access_fingerprint??'restore'],queryFn:({signal})=>buyNowApi.orders(signal),retry:false});
  const outage=boundary.error instanceof ApiError&&boundary.error.status>=500,waiting=!boundary.data&&!boundary.error;
  return <PageFrame><PageHeader title={t.title} lead={t.intro}/><PageBody>
    {session?<Body key={session.access_fingerprint} owner={session.access_fingerprint} buyer={session.principal.actor.subject_id} listingId={listingId} watchId={watchId}/>
      :<Card>{waiting?<State kind="loading" title={t.loading} body={t.signInBody}/>
        :outage?<State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>void boundary.refetch()}>{t.retry}</Button></State>
        :<State title={t.signIn} body={t.signInBody}><ButtonLink raised href={signInHref('/checkout'+(listingId?'?listing_id='+encodeURIComponent(listingId):''),locale)}>{t.signIn}</ButtonLink></State>}</Card>}
  </PageBody></PageFrame>;
}

function Body({owner,buyer,listingId,watchId}:{owner:string;buyer:string;listingId:string;watchId:string}){
  const locale=useLocale(),t=connectedCopy[locale];
  const[initial]=useState(()=>stored(owner));
  const[selection]=useState(()=>readQuoteSelection(owner));
  const[ignoreSelection,setIgnoreSelection]=useState(false);
  const selected=listingId||initial?.listingId||(!watchId?selection?.listingId:undefined);
  const watch=useQuery({queryKey:['l13-checkout-watch',owner,watchId],queryFn:({signal})=>buyNowApi.availability(watchId,signal),enabled:!!watchId&&!selected,retry:false});
  const id=selected||watch.data?.listing_id;
  const context=useQuery({queryKey:['l13-context',owner,id],queryFn:({signal})=>authenticatedRequest<Context>('/api/web/v1/orders/v1/checkout-context?listing_id='+encodeURIComponent(id!),{signal,accessFingerprint:owner}),enabled:!!id,retry:false});
  const summaryRead=useQuery({queryKey:['l08-watch',id],queryFn:({signal})=>buyNowApi.watch(id!,signal),enabled:!!id,retry:false,staleTime:60_000});
  const orders=useQuery({queryKey:['l08-orders',owner],queryFn:({signal})=>buyNowApi.orders(signal),retry:false});
  const retained=useQuery({queryKey:['l13-selected-quote',owner,selection?.quoteId],queryFn:({signal})=>authenticatedRequest<ExactQuote>(`${pricing}/${selection!.quoteId}`,{signal,accessFingerprint:owner}),enabled:!!context.data&&!context.isFetching&&!!selection&&!ignoreSelection&&selection.listingId===id,retry:false});
  const[createdQuote,setQuote]=useState<ExactQuote|null>(null),[accepted,setAccepted]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>(null),[pending,setPending]=useState<Intent|null>(initial),[result,setResult]=useState<Order|null>(null);
  const candidate=createdQuote??(!ignoreSelection&&selection?.listingId===id?retained.data:null);
  const quote=candidate?.currency==='USD'?candidate:null;
  const createKey=useRef(crypto.randomUUID()),reviewKey=useRef(crypto.randomUUID()),alive=useRef(true),inflight=useRef(false);
  const now=useNow(!!quote?.expires_at);
  useEffect(()=>{alive.current=true;const purge=()=>{alive.current=false;persistIntent(owner,null);clearQuoteSelection(owner);};window.addEventListener('bt:access-change',purge);return()=>{alive.current=false;window.removeEventListener('bt:access-change',purge);};},[owner]);
  async function getQuote(){
    if(!context.data||inflight.current)return;
    inflight.current=true;setBusy(true);setError(null);
    const listing=context.data.listing;
    try{
      const value=await authenticatedRequest<ExactQuote>(pricing,post({subject_id:listing.id,subject_revision:listing.revision,purpose:'purchase',source:'listing',currency:listing.facts.currency,price_minor:listing.facts.price_minor,schedule_id:'usd-v2'},createKey.current));
      if(value.currency!=='USD'||value.subject_id!==listing.id||value.subject_revision!==listing.revision||value.source_verified!==true||!Number.isSafeInteger(value.payable_minor))throw new ApiError(503,'quote_binding_mismatch','');
      if(alive.current){setQuote(value);setAccepted(false);rememberQuoteSelection({owner,listingId:listing.id,quoteId:value.id});}
    }catch(reason){if(alive.current)setError(reason);}finally{inflight.current=false;if(alive.current)setBusy(false);}
  }
  async function reserve(){
    if(inflight.current||!alive.current||(!pending&&(!quote||!context.data||!accepted)))return;
    inflight.current=true;setBusy(true);setError(null);
    try{
      let intent=pending;
      if(!intent){
        const q=quote!,c=context.data!;
        if(!q.reviewed_at)await authenticatedRequest<ExactQuote>(`${pricing}/${q.id}/review`,post({subject_id:q.subject_id,subject_revision:q.subject_revision,purpose:q.purpose,source:q.source,currency:q.currency,price_minor:q.price_minor,schedule_id:q.schedule_id,quote_revision:q.revision,payable_minor:q.payable_minor},reviewKey.current));
        intent={owner,listingId:c.listing.id,watch:c.watch.watch_id,quote:q.id,body:{watch_id:c.watch.watch_id,quote_id:q.id,expected_revision:c.watch.revision},key:crypto.randomUUID()};
        if(!alive.current)return;
        setPending(intent);persistIntent(owner,intent);
      }
      const value=await authenticatedRequest<AllocationOperation>('/api/web/v1/orders/v1/exact-reservations',post(intent.body,intent.key));
      if(value.status==='denied')throw new ApiError(409,value.code??'denied',value.request_id);
      if(value.status!=='succeeded'||!value.order||value.order.watch_id!==intent.watch||value.order.quote_id!==intent.quote)throw new ApiError(503,'allocation_pending','');
      if(!alive.current)return;
      setResult(value.order);setPending(null);persistIntent(owner,null);clearQuoteSelection(owner);void orders.refetch();
    }catch(reason){if(alive.current){setError(reason);if(reason instanceof ApiError&&reason.status<500){setPending(null);persistIntent(owner,null);void context.refetch();}}}finally{inflight.current=false;if(alive.current)setBusy(false);}
  }
  function submit(event:FormEvent){event.preventDefault();void reserve();}
  const c=context.data,allowed=c?.watch.status==='available'&&c.watch.sale_mode==='fixed';
  const summary=summaryRead.data?watchSummary(summaryRead.data,locale):null;
  const name=summary?.name||(c?`${c.listing.facts.brand} ${c.listing.facts.model}`.trim():'')||t.watchFallback;
  const named=!!summary||!!c||!!summaryRead.error;
  const listPrice=c?formatMinor(c.listing.facts.price_minor,c.listing.facts.currency,locale):summary?.price?formatDollarText(summary.price.amount,locale):null;
  const own=result?null:ownReservation(orders.data?.items,buyer,id,c?.watch.watch_id??(watchId||undefined));
  const quoteMatches=!!quote&&!!c&&quote.subject_id===c.listing.id&&quote.subject_revision===c.listing.revision&&quote.source==='listing'&&quote.source_verified===true&&quote.purpose==='purchase';
  const expired=!!quote?.expires_at&&Date.parse(quote.expires_at)<=now;
  const failure=error??(candidate&&candidate.currency!=='USD'?new ApiError(409,'legacy_currency_reconciliation_required',''):!createdQuote?retained.error:null);
  const loading=(!!watchId&&!selected&&!watch.data&&!watch.error)||(!!id&&!c&&!context.error)||(!!selection&&!ignoreSelection&&selection.listingId===id&&!!c&&!retained.data&&!retained.error&&!createdQuote);
  const readFailure=watch.error??context.error;
  function resetQuote(){if(busy||pending)return;clearQuoteSelection(owner);setIgnoreSelection(true);setQuote(null);setAccepted(false);setError(null);createKey.current=crypto.randomUUID();reviewKey.current=crypto.randomUUID();}
  const amount=quote?formatMinor(quote.payable_minor,quote.currency,locale):'';
  return <div className="checkout-grid">
    <Card className="checkout-panel">
      <h2 className="bt-heading">{t.selected}</h2>
      {!id&&!watchId&&!pending&&!result&&<State headingLevel={3} title={t.empty} body={t.emptyBody}><ButtonLink raised href={`/${locale}/watches`}>{t.browse}</ButtonLink></State>}
      {(id||watchId)&&<div className="checkout-watch">
        <WatchImage src={summary?.photo?.url} alt={summary?.photo?.alt??name} priority/>
        <div className="checkout-watch-copy">
          {named?<h3 className="bt-heading">{name}</h3>:<Skeleton size="title"/>}
        </div>
        <div className="checkout-watch-terms">
          {listPrice?<p className="checkout-line"><span className="bt-text">{t.listPrice}</span><span className="bt-number">{listPrice}</span></p>:!named&&<Skeleton/>}
          {c?.listing.is_demo&&<p className="bt-caption">{t.sample}</p>}
        </div>
      </div>}
      {loading&&!pending&&!readFailure&&<div className="checkout-wait" role="status" aria-label={t.loading}><RowSkeleton/></div>}
      {readFailure&&!pending&&<State kind="error" headingLevel={3} title={readFailure instanceof ApiError&&readFailure.status<500?t.denied:t.unavailable} body={readFailure instanceof ApiError&&readFailure.status<500?t.deniedBody:t.unavailableBody}><Button raised onClick={()=>void (id?context.refetch():watch.refetch())}>{t.retry}</Button></State>}
      {own&&!pending&&<div className="checkout-outcome" role="status"><p className="bt-text">{t.yours}</p><ButtonLink raised href={orderHref(locale,own.id)}>{t.openOrder}</ButtonLink></div>}
      {c&&!own&&!result&&!pending&&!allowed&&<State headingLevel={3} title={t.missing} body={t.missingBody}><ButtonLink raised variant="outline" href={`/${locale}/watches`}>{t.browse}</ButtonLink></State>}
      {c&&!own&&allowed&&!quote&&!result&&!pending&&!loading&&<Button raised busy={busy} onClick={()=>void getQuote()}>{t.review}</Button>}
      {quote&&!own&&!result&&!pending&&<form className="checkout-quote" aria-labelledby="checkout-total" onSubmit={submit}>
        <h3 id="checkout-total" className="bt-heading">{t.ready}</h3>
        {quote.expires_at&&<p className="bt-caption">{expired?t.expired:fill(t.validUntil,{time:formatBeirutDateTime(quote.expires_at,locale,t.zone)})}</p>}
        <dl className="checkout-lines">{quoteLines.map(([label,field])=><div key={field} className="checkout-line" data-total={field==='payable_minor'?'':undefined}><dt className="bt-text">{t[label]}</dt><dd className="bt-number">{formatMinor(quote[field],quote.currency,locale)}</dd></div>)}</dl>
        <p className="bt-caption">{t.fees} <Link className="checkout-link" href={feesHref(locale)}>{t.feesLink}</Link></p>
        {!expired&&<Checkbox id="checkout-accept" label={fill(t.terms,{amount})} checked={accepted} onCheckedChange={setAccepted} disabled={busy||!quoteMatches||!allowed}/>}
        <div className="checkout-actions">
          {!expired&&<Button raised type="submit" busy={busy} disabled={!accepted||!quoteMatches||!allowed}>{t.accept}</Button>}
          <Button raised variant={expired?'default':'outline'} disabled={busy} onClick={resetQuote}>{t.newQuote}</Button>
        </div>
        {!expired&&!accepted&&<p className="bt-caption checkout-reason">{t.acceptFirst}</p>}
      </form>}
      {pending&&<div className="checkout-outcome"><p className="bt-text" role="status">{t.pending}</p><Button raised busy={busy} onClick={()=>void reserve()}>{t.retry}</Button></div>}
      {result&&<div className="checkout-outcome" role="status">
        <p className="bt-text">{result.deadline?fill(t.reserved,{watch:name,time:formatBeirutDateTime(result.deadline,locale,t.zone)}):fill(t.reservedOpen,{watch:name})}</p>
        <ButtonLink raised href={orderHref(locale,result.id)}>{t.open}</ButtonLink>
      </div>}
      {!!failure&&!pending&&<div className="checkout-outcome"><p className="bt-text" role="alert">{errorText(failure,copy(locale))}</p><Button raised variant="outline" disabled={busy} onClick={()=>{setError(null);void context.refetch();if(selection&&!ignoreSelection)void retained.refetch();}}>{t.reload}</Button></div>}
    </Card>
    <Reservations owner={owner} t={t} locale={locale} reserved={result?.id}/>
  </div>;
}

/** The buyer's own reservations, one window at a time, each named by its watch. */
function Reservations({owner,t,locale,reserved}:{owner:string;t:Copy;locale:Locale;reserved?:string}){
  // Read again on every visit and right after a reservation, so the list never lags behind what just happened.
  const list=useInfiniteQuery({queryKey:['l08-reservations',owner],queryFn:({pageParam,signal})=>buyNowApi.reservations(pageParam,signal),initialPageParam:null as string|null,getNextPageParam:(page:ReservationPage)=>page.next_cursor??undefined,retry:false,refetchOnMount:'always'});
  const{refetch}=list;
  useEffect(()=>{if(reserved)void refetch();},[reserved,refetch]);
  const items=list.data?.pages.flatMap(page=>page.items)??[];
  const waiting=!list.data&&!list.error;
  return <Card className="checkout-reservations">
    <h2 className="bt-heading">{t.orders}</h2>
    {waiting?<div className="checkout-wait" role="status" aria-label={t.loading}><RowSkeleton/><RowSkeleton/></div>
      :list.error&&!items.length?<State kind="error" headingLevel={3} title={t.listUnavailable} body={t.listUnavailableBody}><Button raised onClick={()=>void list.refetch()}>{t.retry}</Button></State>
      :items.length?<>
        <AnimatedList scopeKey={owner} className="checkout-reservation-list" items={items} getKey={item=>item.reservation_id}>{item=><ReservationRow reservation={item} t={t} locale={locale}/>}</AnimatedList>
        {list.isFetchNextPageError&&<p className="bt-caption" role="alert">{t.listUnavailable}</p>}
        {list.hasNextPage&&<Button raised variant="outline" busy={list.isFetchingNextPage} onClick={()=>void list.fetchNextPage()}>{t.more}</Button>}
      </>
      :<State headingLevel={3} title={t.noOrders} body={t.noOrdersBody}><ButtonLink raised variant="outline" href={`/${locale}/watches`}>{t.browse}</ButtonLink></State>}
  </Card>;
}

function ReservationRow({reservation,t,locale}:{reservation:BuyerReservation;t:Copy;locale:Locale}){
  // A care job's listing id stands in for the customer's own watch and is never in the catalog, so it is named by its kind and shop instead.
  const kind=reservation.order_kind;
  return isCareJob(kind)?<CareReservationRow reservation={reservation} kind={kind} t={t} locale={locale}/>:<WatchReservationRow reservation={reservation} t={t} locale={locale}/>;
}

function WatchReservationRow({reservation,t,locale}:{reservation:BuyerReservation;t:Copy;locale:Locale}){
  const read=useQuery({queryKey:['l08-watch',reservation.listing_id],queryFn:({signal})=>buyNowApi.watch(reservation.listing_id,signal),retry:false,staleTime:60_000});
  const summary=read.data?watchSummary(read.data,locale):null;
  // The public watch page answers 404 once a watch leaves the listings; the row says so instead of a bare "Watch".
  const name=summary?.name||(read.error instanceof ApiError&&read.error.status===404?t.unlisted:t.watchFallback);
  return <ReservationCard reservation={reservation} t={t} locale={locale} name={name} photo={summary?.photo}
    heading={read.data||read.error?<h3 className="bt-heading">{name}</h3>:<Skeleton size="title"/>}/>;
}

function CareReservationRow({reservation,kind,t,locale}:{reservation:BuyerReservation;kind:CareKind;t:Copy;locale:Locale}){
  const job=useCareJob(useSession()?.access_fingerprint,reservation.reservation_id,kind);
  const name=careJobName(kind,job.data?.shop,locale);
  return <ReservationCard reservation={reservation} t={t} locale={locale} name={name}
    heading={<><h3 className="bt-heading">{name}</h3><CareDiagnosis diagnosis={job.data?.diagnosis} locale={locale}/></>}/>;
}

function ReservationCard({reservation,t,locale,name,photo,heading}:{reservation:BuyerReservation;t:Copy;locale:Locale;name:string;photo?:WatchSummary['photo'];heading:ReactNode}){
  const payable=reservation.state==='awaiting_payment',action=payable?t.open:t.view;
  return <article className="checkout-reservation">
    <ImageFrame className="checkout-reservation-photo" src={photo?.url} alt={photo?.alt??''} width={96} height={72} placeholder={<Watch className="bt-media-glyph" aria-hidden="true"/>}/>
    <div className="checkout-reservation-copy">
      {heading}
      <p className="checkout-reservation-state"><Badge tone={payable?'warning':'neutral'}>{t[`state_${reservation.state}`]}</Badge>{reservation.expires_at&&<span className="bt-caption">{fill(t.heldUntil,{time:formatBeirutDateTime(reservation.expires_at,locale,t.zone)})}</span>}</p>
      <p className="bt-number">{formatMinor(reservation.total_minor,reservation.currency,locale)}</p>
      {reservation.is_demo&&<p className="bt-caption">{t.sample}</p>}
    </div>
    <ButtonLink raised variant={payable?'default':'outline'} href={orderHref(locale,reservation.reservation_id)} aria-label={`${action}: ${name}`}>{action}</ButtonLink>
  </article>;
}
