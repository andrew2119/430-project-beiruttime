'use client';
import { labSignal } from '@/features/lab/signal';
import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {useQuery} from '@tanstack/react-query';
import {Badge,Button,ButtonLink,Card,Checkbox,RowSkeleton,Segmented,State} from '@beirut-time/ui/foundation';
import { Banknote, CreditCard, Smartphone } from 'lucide-react';

const ROUTE_ICONS={card:<CreditCard/>,whish:<Smartphone/>,omt:<Banknote/>};
import {useLocale} from '@/shell/locale-context';
import {authenticatedRequest,useSession} from '@/features/identity/session';
import {ApiError} from '@/lib/api/client';
import {readNonSecretDraft,saveNonSecretDraft} from '@/shell/private-state';
import type {CheckoutContext,PaymentOperation,PaymentRoute} from '@contracts/contracts-orders/payments';
import {formatMinor} from '@/features/buy-now/money';
import {feesHref,supportHref,useNow} from '@/features/buy-now/copy';
import {fill} from '@/features/buy-now/connected-copy';
import {formatTimeLeft} from '../../../packages/ui/src/foundation/numbers';
import en from './en.json';
import ar from './ar.json';

type Pending={owner:string;path:string;body:string;key:string};
const root='/api/web/v1/orders/v1';
const routes=['card','whish','omt'] as const;
function restore(owner:string,id:string):Pending|null{
  try{const v=JSON.parse(readNonSecretDraft(owner,'payment:'+id)??'null');return v&&v.owner===owner&&typeof v.key==='string'&&typeof v.body==='string'&&typeof v.path==='string'&&v.path.startsWith(root+'/')?v:null;}catch{return null;}
}
function pendingRoute(value:Pending|null):PaymentRoute|null{
  try{const route=JSON.parse(value?.body??'{}').route;return route==='card'||route==='whish'||route==='omt'?route:null;}catch{return null;}
}
function persist(owner:string,id:string,value:Pending|null){
  try{
    if(!value){saveNonSecretDraft(owner,'payment:'+id,'null');return;}
    const body=JSON.parse(value.body);
    // Keep only operation intent/opaque references. Financial bytes are re-read
    // from the immutable owned checkout before an uncertain start is resumed.
    delete body.quote_revision;delete body.total_minor;delete body.currency;
    saveNonSecretDraft(owner,'payment:'+id,JSON.stringify({...value,body:JSON.stringify(body)}));
  }catch{/* Storage must never change an acknowledged outcome. */}
}

// A start refused for a missing payments operator happens before any attempt, so nothing was charged.
export function paymentErrorText(error:unknown,t:typeof en){
  if(!(error instanceof ApiError))return t.unavailable;
  return error.code==='recovery_assignment_missing'?t.notStarted:error.status<500?t.denied:t.unavailable;
}

export default function CheckoutPayment({orderId,onRefresh,onRouteChange}:{orderId:string;onRefresh:()=>void;onRouteChange?:(route:PaymentRoute|null)=>void}){
  const session=useSession();
  return session?<Payment key={session.access_fingerprint+orderId} orderId={orderId} owner={session.access_fingerprint} onRefresh={onRefresh} onRouteChange={onRouteChange}/>:null;
}
function Payment({orderId,owner,onRefresh,onRouteChange}:{orderId:string;owner:string;onRefresh:()=>void;onRouteChange?:(route:PaymentRoute|null)=>void}){
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const detail=useQuery({queryKey:['l13-checkout',owner,orderId],queryFn:({signal})=>authenticatedRequest<CheckoutContext>(`${root}/orders/${orderId}/checkout`,{signal,accessFingerprint:owner}),retry:false,refetchInterval:10000});
  const[selectedRoute,setRoute]=useState<PaymentRoute|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<unknown>(null),[failedStart,setFailedStart]=useState(false),[acceptedTotal,setAcceptedTotal]=useState(false);
  const[pending,setPending]=useState<Pending|null>(()=>restore(owner,orderId));
  const alive=useRef(true),inflight=useRef(false),payButton=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{alive.current=true;const purge=()=>{alive.current=false;persist(owner,orderId,null);};window.addEventListener('bt:access-change',purge);return()=>{alive.current=false;window.removeEventListener('bt:access-change',purge);};},[orderId,owner]);
  async function run(path:string,body:unknown){
    if(inflight.current||!alive.current||detail.isError||!detail.data?.financial_readiness)return;
    inflight.current=true;setBusy(true);setError(null);setFailedStart(false);
    const op=pending??{owner,path,body:JSON.stringify(body),key:crypto.randomUUID()};
    setPending(op);persist(owner,orderId,op);
    try{
      const wire=JSON.parse(op.body);
      if(op.path.endsWith('/payment-attempts')){
        const retained=detail.data?.quote;
        if(op.path!==`${root}/orders/${orderId}/payment-attempts`||!retained)throw new ApiError(503,'checkout_context_unavailable','');
        Object.assign(wire,{quote_revision:retained.revision,total_minor:retained.payable_minor,currency:retained.currency});
      }else if(op.path===`${root}/orders/${orderId}/payment-method`){
        if(!pendingRoute(op))throw new ApiError(503,'method_context_unavailable','');
      }else if(!detail.data?.attempts.some(attempt=>attempt.order_id===orderId&&op.path===`${root}/payment-attempts/${attempt.id}/simulate`))throw new ApiError(503,'attempt_context_unavailable','');
      const value=await authenticatedRequest<PaymentOperation>(op.path,{method:'POST',accessFingerprint:owner,headers:{'Content-Type':'application/json','Idempotency-Key':op.key},body:JSON.stringify(wire)});
      if(value.status==='denied')throw new ApiError(409,value.code??'denied',value.request_id);
      if(op.path.endsWith('/payment-method')){
        if(value.status!=='succeeded'||value.order?.id!==orderId||value.order.currency!=='USD'||value.order.total_minor!==detail.data?.order.total_minor)throw new ApiError(503,'binding_invalid','');
      }else if(!value.attempt||value.attempt.order_id!==orderId||value.attempt.simulated!==true)throw new ApiError(503,'binding_invalid','');
      if(op.path.endsWith('/simulate')&&wire.outcome==='confirmed')labSignal('payment-made');
      if(!alive.current)return;
      setPending(null);persist(owner,orderId,null);void detail.refetch();onRefresh();
    }catch(reason){if(alive.current){setError(reason);setFailedStart(op.path.endsWith('/payment-attempts'));if(reason instanceof ApiError&&reason.status<500){setPending(null);persist(owner,orderId,null);void detail.refetch();}}}
    finally{inflight.current=false;if(alive.current)setBusy(false);}
  }
  const data=detail.data,quote=data?.quote,attempt=data?.attempts[0];
  const financial=detail.isError?undefined:data?.financial_readiness;
  const paid=financial?.state==='paid_held';
  const movement=financial?.movement_status;
  const isJob=data?.order.order_kind==='service_job'||data?.order.order_kind==='customization_job';
  // Card is preselected on screen, but only a real choice is reported to the order page.
  const picked=selectedRoute??pendingRoute(pending)??data?.order.payment_method??null;
  const route=picked??'card';
  useEffect(()=>{onRouteChange?.(picked);},[picked,onRouteChange]);
  const offset=data?Date.parse(data.server_time)-detail.dataUpdatedAt:0;
  const now=useNow(!!data&&!paid,Number.isFinite(offset)?offset:0);
  const needsReview=!!quote&&!quote.reviewed_at;
  const routeDeadline=data?.method_deadlines?.[route]??null;
  const routeOpen=!!routeDeadline&&Date.parse(routeDeadline)>now;
  const left=routeDeadline?formatTimeLeft(routeDeadline,now,locale):null;
  const live=!!data&&!paid&&(data.order.state==='awaiting_notification'||data.order.state==='awaiting_payment'||data.order.state==='payment_unknown');
  const canStart=!!quote&&!!data&&!!financial&&movement==='none'&&!paid&&data.payable&&!pending&&(!attempt||attempt.state==='declined');
  // Until the payment notice reaches a verified contact nothing can be paid, whatever else holds the order.
  const awaitingNotice=data?.order.state==='awaiting_notification'&&!data.order.notified_at;
  const startFailed=!!error&&!pending&&failedStart;
  useEffect(()=>{if(startFailed)payButton.current?.focus();},[startFailed]);
  const amount=quote?formatMinor(quote.payable_minor,quote.currency,locale):'';
  const reason=!canStart?null:needsReview&&!acceptedTotal?t.acceptFirst:!routeDeadline?t.notOpen:!routeOpen?t.routeClosed:null;
  const lines=isJob?(['price_minor','payable_minor'] as const):(['price_minor','buyer_fee_minor','shipping_minor','tax_minor','payable_minor'] as const);
  const label={price_minor:isJob?t.jobAmount:t.price,buyer_fee_minor:t.buyerFee,shipping_minor:t.shipping,tax_minor:t.tax,payable_minor:t.total};
  const reference=error instanceof ApiError&&error.requestId?error.requestId:orderId;
  return <Card className="checkout-panel checkout-payment">
    <h2 className="bt-heading">{t.title}</h2>
    <p className="bt-caption">{t.demo}</p>
    {!data&&!detail.error&&<div className="checkout-wait" role="status" aria-label={t.loading}><RowSkeleton/><RowSkeleton/></div>}
    {detail.error&&<State kind="error" headingLevel={3} title={t.loadFailed} body={detail.error instanceof ApiError&&detail.error.status===403?t.deniedRead:t.unavailable}><Button raised onClick={()=>void detail.refetch()}>{t.retry}</Button></State>}
    {data&&!quote&&<div className="checkout-outcome"><p className="bt-text">{t.legacy}</p><div className="checkout-actions"><ButtonLink raised variant="outline" href={supportHref(locale,orderId)}>{t.support}</ButtonLink></div></div>}
    {data?.pricing_commit_state==='reconciliation'&&<p className="bt-text">{t.sourceHold}</p>}
    {quote&&<p className="bt-caption">{isJob?t.jobFeeTerms:t.feeTerms} <Link className="checkout-link" href={feesHref(locale)}>{t.feesLink}</Link></p>}
    {live&&<p className="bt-caption">{t.clockTerms}</p>}
    {data?.order.state==='expired_released'&&<p className="bt-text">{t.unpaidReleased}</p>}
    {data?.order.state==='expired_fenced'&&<p className="bt-text">{t.hold}</p>}
    {data&&!financial&&<div className="checkout-outcome"><p className="bt-text">{t.financialUnavailable}</p><Button raised variant="outline" onClick={()=>void detail.refetch()}>{t.reload}</Button></div>}
    {movement&&movement!=='none'&&<div className="checkout-outcome"><p className="bt-text">{t[movement]}</p><Button raised variant="outline" onClick={()=>void detail.refetch()}>{t.reload}</Button></div>}
    {paid?<p className="bt-text" role="status">{isJob?t.jobHeld:t.paid}</p>:data&&quote&&!attempt&&!data.payable?awaitingNotice?<div className="checkout-outcome"><p className="bt-text">{t.needsContact}</p><div className="checkout-actions"><ButtonLink raised variant="outline" href={`/${locale}/account#contact-details`}>{t.contactDetails}</ButtonLink></div></div>:<p className="bt-text">{t.notPayable}</p>:null}
    {canStart&&<>
      <Segmented label={t.method} locale={locale} value={route} disabled={busy} onValueChange={value=>{if(busy||pending)return;setRoute(value as PaymentRoute);if(data!.order.notified_at)void run(`${root}/orders/${orderId}/payment-method`,{expected_revision:data!.order.revision,route:value});}} options={routes.map(value=>({value,label:t[value],icon:ROUTE_ICONS[value]}))}/>
      {needsReview&&<Checkbox id={`payment-accept-${orderId}`} label={fill(t.acceptQuote,{amount})} checked={acceptedTotal} disabled={busy} onCheckedChange={setAcceptedTotal}/>}
    </>}
    {quote&&<dl className="checkout-lines">
      {lines.map(field=><div key={field} className="checkout-line" data-total={field==='payable_minor'?'':undefined}><dt className="bt-text">{label[field]}</dt><dd className="bt-number">{formatMinor(quote[field],quote.currency,locale)}</dd></div>)}
      {isJob&&quote.return_fee_minor!=null&&<div className="checkout-line"><dt className="bt-caption">{t.conditionalReturn}</dt><dd className="bt-number">{formatMinor(quote.return_fee_minor,quote.currency,locale)}</dd></div>}
    </dl>}
    {canStart&&<div className="checkout-pay">
      <Button raised ref={payButton} busy={busy} disabled={!!reason} onClick={()=>void run(`${root}/orders/${orderId}/payment-attempts`,{expected_revision:data!.order.revision,route,quote_revision:quote!.revision,total_minor:quote!.payable_minor,currency:quote!.currency})}>{startFailed?t.retry:fill(t.start,{amount})}</Button>
      {reason&&<p className="bt-caption checkout-reason">{reason}</p>}
    </div>}
    {attempt&&<div className="checkout-outcome">
      <p><Badge tone={attempt.state==='confirmed'?'success':attempt.state==='declined'?'error':'warning'}>{t[attempt.state]}</Badge></p>
      {financial&&movement==='none'&&!paid&&!pending&&attempt.state==='pending'&&<div className="checkout-actions">{(['confirmed','declined','pending'] as const).map(outcome=><Button raised key={outcome} variant={outcome==='confirmed'?'default':'outline'} busy={busy} onClick={()=>void run(`${root}/payment-attempts/${attempt.id}/simulate`,{outcome})}>{outcome==='confirmed'?t.pay:outcome==='declined'?t.decline:t.leavePending}</Button>)}</div>}
    </div>}
    {pending&&<div className="checkout-outcome">
      <p className="bt-text" role="status">{t.uncertain}</p>
      <div className="checkout-actions"><Button raised busy={busy} disabled={!financial} onClick={()=>void run(pending.path,{})}>{t.retry}</Button><ButtonLink raised variant="outline" href={supportHref(locale,orderId)}>{t.support}</ButtonLink></div>
      {!financial&&<p className="bt-caption checkout-reason">{t.financialUnavailable}</p>}
    </div>}
    {!!error&&!pending&&<div className="checkout-outcome">
      <p className="bt-text" role="alert">{paymentErrorText(error,t)}</p>
      {left&&live&&<p className="bt-caption">{fill(t.timeLeft,{left})}</p>}
      <div className="checkout-actions"><ButtonLink raised variant="outline" href={supportHref(locale,reference)}>{t.support}</ButtonLink></div>
    </div>}
  </Card>;
}
