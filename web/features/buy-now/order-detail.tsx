'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge, Button, ButtonLink, Card, Fold, Input, Skeleton, State, Textarea, WatchImage, formatNumber } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { authenticatedRequest, signInHref, useSession } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import type { AllocationOperation, Order } from '@contracts/contracts-orders/allocation';
import type { CheckoutContext, PaymentRoute } from '@contracts/contracts-orders/payments';
import CheckoutPayment from '@/features/payments/checkout-payment';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { buyNowApi, watchSummary } from './api';
import { arrivalTime, copy, deadlineText, errorText, requireAcknowledgedOperation, useNow, uuid } from './copy';
import HoldControl from './hold-control';
import { formatMinor } from './money';
import { copy as orderWords } from '@/features/orders/copy';
import { orderTitle } from '@/features/orders/order-title';
import { fill } from './connected-copy';

type Locale='en'|'ar';
type Entry={action:string;reason?:string|null;revision:number;occurred_at:string};
const entryLabel:Record<string,string>={reserve:'saved','expiry-fence':'fenceEntry','expiry-release':'releaseEntry','payment-notified':'noticeSent','payment-hold':'holdEntry',allocate:'allocated','payment-attempt':'attemptCreated','payment-confirmed':'confirmedPayment','pre-release-intake':'intakeEntry'};
const stateTone=(state:Order['state'])=>state==='paid_held'?'success':state==='awaiting_payment'||state==='payment_unknown'?'warning':state==='expired_fenced'||state==='expired_released'?'error':'neutral';
const reservationsHref=(locale:Locale)=>`/${locale}/checkout`;

export default function OrderDetail({id}:{id:string}) {
  const locale=useLocale(), t=copy(locale), session=useSession();
  const boundary=useQuery({queryKey:['l08-orders',session?.access_fingerprint??'restore'],queryFn:({signal})=>buyNowApi.orders(signal),retry:false});
  if(session)return <Detail key={session.access_fingerprint} id={id} fingerprint={session.access_fingerprint}/>;
  const outage=boundary.error instanceof ApiError&&boundary.error.status>=500, waiting=!boundary.data&&!boundary.error;
  return <PageFrame><PageHeader title={t.pageTitlePlain}/><PageBody><Card className="checkout-read">
    {waiting?<State kind="loading" title={t.loading} body={t.signInBody}/>
      :outage?<State kind="error" title={t.loadFailed} body={t.tryLater}><Button raised onClick={()=>void boundary.refetch()}>{t.retry}</Button></State>
      :<State title={t.signIn} body={t.signInBody}><ButtonLink raised href={signInHref('/checkout/'+id,locale)}>{t.signIn}</ButtonLink></State>}
  </Card></PageBody></PageFrame>;
}

function Detail({id,fingerprint}:{id:string;fingerprint:string}) {
  const locale=useLocale(), t=copy(locale), session=useSession();
  const[organization]=useState(()=>typeof window==='undefined'?null:new URLSearchParams(window.location.search).get('organization_id'));
  const valid=uuid.test(id);
  const detail=useQuery({queryKey:['l08-order',fingerprint,id,organization],queryFn:({signal})=>buyNowApi.order(id,signal,organization),enabled:valid,retry:false});
  const[intakeError,setIntakeError]=useState<unknown>(null), [saved,setSaved]=useState(false), [busy,setBusy]=useState(false), [uncertain,setUncertain]=useState(false);
  const[receiptId,setReceiptId]=useState<string|null>(null), [route,setRoute]=useState<PaymentRoute|null>(null);
  const[historyOpen,setHistoryOpen]=useState(false), [detailsOpen,setDetailsOpen]=useState(false);
  const[copied,setCopied]=useState<boolean|null>(null);
  const op=useRef<{body:string;key:string}|null>(null), alive=useRef(true);
  useEffect(()=>{alive.current=true;const revoke=()=>{alive.current=false;};window.addEventListener('bt:access-change',revoke);return()=>{alive.current=false;window.removeEventListener('bt:access-change',revoke);};},[]);
  const record=detail.data?.order, principal=session?.principal, buyer=!!record&&principal?.actor.subject_id===record.buyer_id;
  const funds=useQuery({queryKey:['l13-checkout',fingerprint,id],
    queryFn:({signal})=>authenticatedRequest<CheckoutContext>(`/api/web/v1/orders/v1/orders/${encodeURIComponent(id)}/checkout`,{signal,accessFingerprint:fingerprint}),
    enabled:buyer,retry:false});
  const listing=record?.listing_id;
  const watch=useQuery({queryKey:['l08-watch',listing],queryFn:({signal})=>buyNowApi.watch(listing!,signal),enabled:!!listing,retry:false,staleTime:60_000});
  const summary=watch.data?watchSummary(watch.data,locale):null;
  const clockOrder=funds.data?.order??record;
  const offset=funds.data?Date.parse(funds.data.server_time)-funds.dataUpdatedAt:0;
  const now=useNow(!!clockOrder&&clockOrder.state!=='paid_held',Number.isFinite(offset)?offset:0);
  const picked=route??funds.data?.order.payment_method, card=funds.data?.method_deadlines?.card;
  // Until a method is chosen, a passed card window must not read as the end: the others are still open.
  const methodEnd=picked?funds.data?.method_deadlines?.[picked]:card&&Date.parse(card)>now?card:undefined;
  const deadline=clockOrder?deadlineText(clockOrder,methodEnd,now,locale,t):null;
  // A declined attempt leaves the order marked as being checked; while it can be paid again, it is awaiting payment.
  // A cached answer stops counting once its refresh fails or its payment time has passed.
  const extendedEnd=clockOrder?.initiation_extended_until;
  const payEnd=extendedEnd&&Date.parse(extendedEnd)>now?extendedEnd:methodEnd??clockOrder?.deadline;
  const stillPayable=!!funds.data?.payable&&!funds.isError&&(!payEnd||Date.parse(payEnd)>now);
  const shownState=record?.state==='payment_unknown'&&stillPayable?'awaiting_payment':record?.state;

  const canIntake=record?.organization_id
    ?principal?.organization_grants?.some(g=>g.organization_id===record.organization_id&&g.permissions.includes('orders.intake'))
    :principal?.permissions.includes('orders.intake');
  const canManage=record?.organization_id
    ?principal?.organization_grants?.some(g=>g.organization_id===record.organization_id&&g.permissions.includes('orders.manage'))
    :principal?.permissions.includes('orders.manage');

  const staff=!!(canManage||canIntake);

  async function intake(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!record||!alive.current)return;
    const form=event.currentTarget;
    setBusy(true);setIntakeError(null);setSaved(false);
    try {
      if(!op.current) {
        const values=new FormData(form), occurred=arrivalTime(values.get('occurred'));
        if(!occurred)throw new ApiError(422,'invalid','');
        op.current={key:crypto.randomUUID(),body:JSON.stringify({
          expected_revision:record.revision,actual_watch:values.get('actual_watch'),
          accessories:String(values.get('accessories')??'').split('\n').map(s=>s.trim()).filter(Boolean),
          condition:values.get('condition'),location:values.get('location'),reason:values.get('reason'),occurred_at:occurred.toISOString()
        })};
      }
      const selected=record.organization_id?'?organization_id='+encodeURIComponent(record.organization_id):'';
      const value=await authenticatedRequest<AllocationOperation>(`/api/web/v1/orders/v1/orders/${encodeURIComponent(id)}/intake${selected}`,{
        method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':op.current.key},body:op.current.body
      });
      requireAcknowledgedOperation(value);
      if(!alive.current)return;
      op.current=null;setUncertain(false);setSaved(true);setReceiptId(value.resource_id??null);void detail.refetch();
    } catch(error) {
      if(!alive.current)return;
      setIntakeError(error);
      const unknown=!(error instanceof ApiError)||error.status>=500;
      setUncertain(unknown);
      if(!unknown)op.current=null;
      if(error instanceof ApiError&&error.code==='stale_revision')void detail.refetch();
    } finally { if(alive.current)setBusy(false); }
  }

  // Support asks for the reservation reference: the buyer copies it, and it is written out only if the browser refuses.
  async function copyReference(reference:string) {
    try{await navigator.clipboard.writeText(reference);setCopied(true);}catch{setCopied(false);}
  }

  const name=summary?.name;
  const label=orderTitle(name,record?.order_kind,{...orderWords[locale],watch:t.watchFallback});
  const title=record&&name?fill(t.pageTitle,{watch:name}):t.pageTitlePlain;
  const history:Entry[]=detail.data?.history??[];
  const noticeInHistory=history.some(entry=>entry.action==='payment-notified');
  const time=(value:string)=><time dateTime={value}>{formatBeirutDateTime(value,locale,t.zone)}</time>;
  return <PageFrame>
    <PageHeader title={title} actions={<>
      {/* Either side of a private sale can talk about it; business sales have no message inbox yet. */}
      {record&&!record.organization_id&&(buyer||principal?.actor.subject_id===record.seller_id)&&<ButtonLink raised href={`/${locale}/messages?order=${encodeURIComponent(record.id)}`}>{t.messageOrder}</ButtonLink>}
      <ButtonLink raised variant="outline" href={reservationsHref(locale)}>{t.yourOrders}</ButtonLink>
    </>}/>
    <PageBody>
      {!valid&&<Card className="checkout-read"><State kind="error" title={t.badLink} body={t.loadFailed}><ButtonLink raised href={reservationsHref(locale)}>{t.yourOrders}</ButtonLink></State></Card>}
      {valid&&!record&&!detail.error&&<Card className="checkout-summary checkout-read"><div className="checkout-wait" role="status" aria-label={t.loading}><Skeleton size="card"/><Skeleton size="title"/><Skeleton/></div></Card>}
      {detail.error&&<Card className="checkout-read"><State kind="error" title={t.loadFailed} body={errorText(detail.error,t)}><Button raised onClick={()=>void detail.refetch()}>{t.retry}</Button></State></Card>}
      {record&&<div className="checkout-order">
        <Card className="checkout-summary">
          <div className="checkout-watch">
            <WatchImage src={summary?.photo?.url} alt={summary?.photo?.alt??label} priority/>
            <div className="checkout-watch-copy">
              {name||watch.error||!listing?<h2 className="bt-heading">{label}</h2>:<Skeleton size="title"/>}
              <p><Badge tone={stateTone(shownState??record.state)}>{t[shownState??record.state]}</Badge></p>
            </div>
            <div className="checkout-watch-terms">
              <p className="checkout-line"><span className="bt-text">{t.total}</span><span className="bt-number">{formatMinor(record.total_minor,record.currency,locale)}</span></p>
              {buyer&&<ButtonLink raised variant="outline" href={`/${locale}/orders/${encodeURIComponent(record.id)}`}>{t.progressReceipt}</ButtonLink>}
              {deadline&&<p className="bt-text checkout-deadline" data-deadline="">{deadline}</p>}
            </div>
          </div>
        </Card>
        {buyer&&<CheckoutPayment orderId={record.id} onRefresh={()=>void detail.refetch()} onRouteChange={setRoute}/>}
        {canManage&&record.state==='awaiting_payment'&&<HoldControl record={record} onRefresh={()=>void detail.refetch()}/>}
        {canIntake&&<Card className="checkout-panel"><h2 className="bt-heading">{t.intake}</h2><p className="bt-caption">{t.intakeNote}</p>
          <form className="checkout-form" method="post" autoComplete="off" onSubmit={intake}>
            <Input name="actual_watch" label={t.actualWatch} required disabled={busy||uncertain}/>
            <Textarea name="accessories" label={t.accessories} disabled={busy||uncertain}/>
            <Textarea name="condition" label={t.condition} disabled={busy||uncertain}/>
            <Input name="location" label={t.location} required disabled={busy||uncertain}/>
            <Input name="occurred" label={t.occurred} hint={t.occurredHint} required disabled={busy||uncertain}/>
            <Input name="reason" label={t.reason} required disabled={busy||uncertain}/>
            <div className="checkout-actions"><Button raised type="submit" busy={busy}>{uncertain?t.retry:t.recordIntake}</Button></div>
            {!!intakeError&&!uncertain&&<p className="bt-text" role="alert">{errorText(intakeError,t)}</p>}
            {uncertain&&<p className="bt-text" role="status">{t.uncertain}</p>}
            {saved&&<p className="bt-text" role="status">{t.intakeSaved}</p>}
            {receiptId&&<p className="bt-caption">{t.receipt}: <bdi dir="ltr">{receiptId}</bdi></p>}
          </form>
        </Card>}
        <Card className="checkout-more">
          <Fold label={t.history} open={historyOpen} onOpenChange={setHistoryOpen}>
            <ol className="checkout-history">{history.map(entry=><li key={`${entry.action}-${entry.revision}-${entry.occurred_at}`} className="checkout-line">
              <span className="bt-text">{t[entryLabel[entry.action]??'otherEntry']}</span>
              <span className="bt-caption">{time(entry.occurred_at)}</span>
            </li>)}</ol>
          </Fold>
          <Fold label={t.details} open={detailsOpen} onOpenChange={setDetailsOpen}>
            {(staff||(!!record.notified_at&&!noticeInHistory))&&<dl className="checkout-lines">
              {staff&&<div className="checkout-line"><dt className="bt-text">{t.version}</dt><dd className="bt-number">{formatNumber(record.revision,locale)}</dd></div>}
              {record.notified_at&&!noticeInHistory&&<div className="checkout-line"><dt className="bt-text">{t.noticeSent}</dt><dd className="bt-caption">{time(record.notified_at)}</dd></div>}
            </dl>}
            <div className="checkout-actions"><Button raised variant="outline" onClick={()=>void copyReference(record.id)}>{t.copyReference}</Button></div>
            {copied===true&&<p className="bt-caption" role="status">{t.referenceCopied}</p>}
            {copied===false&&<p className="bt-caption" role="alert">{t.copyFailed} <bdi dir="ltr">{record.id}</bdi></p>}
          </Fold>
        </Card>
      </div>}
    </PageBody>
  </PageFrame>;
}
