'use client';
import {useId,useRef,useState} from 'react';
import {Badge,Button,ButtonLink,Card,Fold,Input,Radio,RowSkeleton,State,Textarea, Verbatim} from '@beirut-time/ui/foundation';
import type {Order} from '@contracts/contracts-orders/allocation';
import {PageBody,PageFrame,PageHeader} from '@/shell/foundation/page';
import {useLocale} from '@/shell/locale-context';
import {localizePath} from '@/shell/paths';
import {readNonSecretDraft,saveNonSecretDraft} from '@/shell/private-state';
import {usePageRead} from '@/lib/page-speed/read';
import {ApiError} from '@/lib/api/client';
import {authenticatedRequest,signInHref,useSession,useSessionState} from '@/features/identity/session';
import {watchSummary} from '@/features/buy-now/api';
import {canonicalReference,copy as orderCopy,supportHref} from '@/features/buy-now/copy';
import {fill} from '@/features/buy-now/connected-copy';
import {formatMinor} from '@/features/buy-now/money';
import {formatBeirutDateTime} from '../../../packages/ui/src/foundation/numbers';
import {cancellationRead,cancellationWatchRead,operationLookup} from './composition';
import {failureRecovery} from './recovery';
import en from './en.json';
import ar from './ar.json';

type Copy=typeof en;
type Locale='en'|'ar';
type Command={schema_version:1;operation_id:string;subject_id:string;watch_id:string;organization_id:string|null;expected_revision:number;action:'request';reason:string};
type Outcome={operation_id:string;subject_id:string;watch_id:string;state:'accepted'|'declined'|'pending'|'denied';pending_reason:string|null;refundable_minor:number;completed:boolean;next_review_at:string|null};
type Problem='invalid'|'pick'|'reference'|'long'|'denied'|'unavailable';
const endpoint='/api/web/v1/orders/v1/cancellations';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REASON_LIMIT=500;
/** Each order remembers its last request reference, so a later visit checks the answer instead of asking twice. */
const rememberedKey=(orderId:string)=>`cancellation:${orderId}`;
const tone=(state:Outcome['state'])=>state==='accepted'?'success':state==='pending'?'warning':'error';
const reasonText=(reason:string,t:Copy)=>(t as Record<string,string>)[reason]??t.unknown;

export default function Cancellations(){
 const locale=useLocale(),t:Copy=locale==='ar'?ar:en,session=useSession(),state=useSessionState();
 return <PageFrame>
  <PageHeader title={t.title} lead={t.intro}/>
  <PageBody>
   {session?<Workspace key={session.access_fingerprint} owner={session.access_fingerprint} buyer={session.principal.actor.subject_id} locale={locale} t={t}/>
    :<Card>{state==='restoring'?<State kind="loading" title={t.loading} body={t.signInBody}/>
     :<State title={state==='unavailable'?t.sessionUnavailable:t.signIn} body={state==='unavailable'?t.sessionUnavailableBody:t.signInBody}>
      <ButtonLink raised href={signInHref('/cancellations',locale)}>{t.signIn}</ButtonLink>
     </State>}</Card>}
  </PageBody>
 </PageFrame>;
}

function Workspace({owner,buyer,locale,t}:{owner:string;buyer:string;locale:Locale;t:Copy}){
 const orders=usePageRead(cancellationRead());
 // An ended reservation stays listed while this browser remembers a request for it, so the answer can be checked.
 const mine=(orders.data?.items??[]).filter(item=>item.buyer_id===buyer&&(item.state!=='expired_released'||!!readNonSecretDraft(owner,rememberedKey(item.id))));
 const[selected,setSelected]=useState(''),[reason,setReason]=useState(''),[lookupOpen,setLookupOpen]=useState(false),[saved,setSaved]=useState('');
 const[operation,setOperation]=useState<Command|null>(null),[outcome,setOutcome]=useState<Outcome|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<Problem|null>(null);
 const[previous,setPrevious]=useState(''),[lookupOnly,setLookupOnly]=useState(false),[rejected,setRejected]=useState(false);
 const active=useRef(false),unresolved=useRef(false),heading=useId();
 const order=mine.find(item=>item.id===selected)??null;
 const currency=order?.currency??'USD';
 const ended=order?.state==='expired_released';
 const earlier=order&&!operation?readNonSecretDraft(owner,rememberedKey(order.id)):null;

 function remember(command:Command){
  try{saveNonSecretDraft(owner,rememberedKey(command.subject_id),command.operation_id);}catch{/* Storage is a convenience; the reference stays on screen. */}
 }
 /** A sent request never changes: a retry repeats the same bytes and a check reads the same reference. */
 async function send(resolve=false,restore:string|null=null){
  if(active.current)return;
  if(!operation&&!order){setError(restore===null?'invalid':'pick');return;}
  const reference=restore===null?null:canonicalReference(restore);
  if(reference!==null&&!uuid.test(reference)){setError('reference');return;}
  if(!operation&&reference===null&&!reason.trim()){setError('invalid');return;}
  if(!operation&&reference===null&&reason.trim().length>REASON_LIMIT){setError('long');return;}
  const command:Command=operation??{schema_version:1,operation_id:reference??crypto.randomUUID(),subject_id:order!.id,watch_id:order!.watch_id,organization_id:null,expected_revision:order!.revision,action:'request',reason:reason.trim()};
  if(reference!==null)setLookupOnly(true);
  else if(!operation)remember(command);
  setOperation(command);setBusy(true);setError(null);active.current=true;
  const scope=command.organization_id?'organization_id='+encodeURIComponent(command.organization_id):'';
  try{
   const result=resolve
    ?await operationLookup(owner)<Outcome>(`${endpoint}/operations/${command.operation_id}?subject_id=${command.subject_id}${scope?'&'+scope:''}`)
    :await authenticatedRequest<Outcome>(`${endpoint}${scope?'?'+scope:''}`,{method:'POST',cache:'no-store',accessFingerprint:owner,headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
   if(result.operation_id!==command.operation_id||result.subject_id!==command.subject_id||result.watch_id!==command.watch_id||!['accepted','declined','pending','denied'].includes(result.state)||!Number.isSafeInteger(result.refundable_minor)||result.refundable_minor<0)throw new Error('invalid_result');
   unresolved.current=false;
   setOutcome(result);
  }catch(failure){
   const recovery=failureRecovery(failure instanceof ApiError?failure.status:null,resolve,outcome,unresolved.current);
   if(recovery.error==='unavailable')unresolved.current=true;
   setOutcome(recovery.outcome);setError(recovery.error);
   if(recovery.rejected)setRejected(true);
  }finally{setBusy(false);active.current=false;}
 }
 function edit(){
  if(operation)setPrevious(operation.operation_id);
  setOperation(null);setOutcome(null);setLookupOnly(false);setRejected(false);setError(null);
 }
 const canSend=!outcome&&!lookupOnly&&!rejected;
 const formProblem=error==='invalid'?t.chooseFirst:error==='long'?t.tooLong:null;

 return <div className="checkout-order">
  <Card className="checkout-panel">
   <h2 className="bt-heading" id={heading}>{t.choose}</h2>
   {orders.isPending?<div className="checkout-wait" role="status" aria-label={t.loading}><RowSkeleton/><RowSkeleton/></div>
    :!orders.data?<State kind="error" title={t.ordersFailed} body={t.ordersFailedBody} headingLevel={3}><Button raised variant="outline" onClick={()=>void orders.refetch()}>{t.retry}</Button></State>
    :mine.length?<div className="checkout-choices" role="radiogroup" aria-labelledby={heading}>
     {mine.map(item=><Choice key={item.id} order={item} locale={locale} t={t} checked={item.id===selected} disabled={!!operation||busy} onPick={()=>{setSelected(item.id);setError(null);setPrevious('');}}/>)}
    </div>
    :<State title={t.none} body={t.noneBody} headingLevel={3}><ButtonLink raised variant="outline" href={localizePath('/watches',locale)}>{t.browse}</ButtonLink></State>}
  </Card>
  {!!mine.length&&<Card className="checkout-panel">
   <h2 className="bt-heading">{t.request}</h2>
   <p className="bt-text">{ended?t.ended:t.consequences}</p>
   {!ended&&<form className="checkout-form" method="post" autoComplete="off" onSubmit={event=>{event.preventDefault();void send();}}>
    <Textarea name="reason" label={t.reason} value={reason} required disabled={!!operation} onValueChange={value=>{setReason(value);setError(null);}}/>
    {(canSend||outcome?.state==='denied'||rejected)&&<div className="checkout-actions">
     {canSend&&<Button raised type="submit" busy={busy}>{operation?t.retry:t.submit}</Button>}
     {(outcome?.state==='denied'||rejected)&&<Button raised variant="outline" disabled={busy} onClick={edit}>{t.edit}</Button>}
    </div>}
    {formProblem&&<p className="bt-text checkout-reason" role="alert">{formProblem}</p>}
   </form>}
   {earlier&&<div className="checkout-outcome">
    <p className="bt-text">{t.asked}</p>
    <Button raised variant="outline" busy={busy} onClick={()=>void send(true,earlier)}>{t.check}</Button>
   </div>}
   {!operation&&<Fold label={t.lookup} open={lookupOpen} onOpenChange={setLookupOpen}>
    <div className="checkout-form">
     <Input identifier name="reference" label={t.reference} hint={t.lookupHint} value={saved} autoComplete="off" error={error==='reference'?t.badReference:error==='pick'?t.pickFirst:undefined} onValueChange={value=>{setSaved(value);setError(null);}}/>
     <div className="checkout-actions"><Button raised variant="outline" busy={busy} onClick={()=>void send(true,saved)}>{t.lookupButton}</Button></div>
    </div>
   </Fold>}
   {previous&&<p className="bt-caption">{t.previous} <Verbatim>{previous}</Verbatim></p>}
  </Card>}
  {operation&&<Card className="checkout-panel">
   <h2 className="bt-heading">{t.answer}</h2>
   {outcome&&<>
    <p><Badge tone={tone(outcome.state)}>{t[`state_${outcome.state}`]}</Badge></p>
    {outcome.pending_reason&&<p className="bt-text">{reasonText(outcome.pending_reason,t)}</p>}
    {outcome.completed?<p className="bt-text">{t.completed}</p>:(outcome.state==='accepted'||outcome.state==='pending')&&outcome.pending_reason!=='refund_recorded'&&<p className="bt-text">{t.held}</p>}
   </>}
   {(error==='denied'||error==='unavailable')&&<p className="bt-text" role="alert">{t[error]}</p>}
   <dl className="checkout-lines">
    {!!outcome&&outcome.refundable_minor>0&&<div className="checkout-line"><dt className="bt-text">{t.amount}</dt><dd className="bt-number">{formatMinor(outcome.refundable_minor,currency,locale)}</dd></div>}
    {outcome?.next_review_at&&<div className="checkout-line"><dt className="bt-text">{t.next}</dt><dd className="bt-text"><time dateTime={outcome.next_review_at}>{formatBeirutDateTime(outcome.next_review_at,locale,t.zone)}</time></dd></div>}
    <div className="checkout-line"><dt className="bt-caption">{t.reference}</dt><dd className="bt-caption"><Verbatim>{operation.operation_id}</Verbatim></dd></div>
   </dl>
   <div className="checkout-actions">
    <Button raised variant="outline" busy={busy} onClick={()=>void send(true)}>{t.check}</Button>
    <ButtonLink raised variant="outline" href={supportHref(locale,operation.operation_id)}>{t.support}</ButtonLink>
   </div>
  </Card>}
 </div>;
}

/** One of the person's orders, named by its watch; the total is never the only label when the name is known. */
function Choice({order,locale,t,checked,disabled,onPick}:{order:Order;locale:Locale;t:Copy;checked:boolean;disabled:boolean;onPick:()=>void}){
 const watch=usePageRead(order.listing_id?cancellationWatchRead(order.listing_id):null);
 const amount=formatMinor(order.total_minor,order.currency,locale),state=orderCopy(locale)[order.state];
 const name=watch.data?watchSummary(watch.data,locale).name:null;
 return <Radio name="cancel-order" value={order.id} label={name??fill(t.reservationOf,{amount})} hint={name?`${state} · ${amount}`:state} checked={checked} disabled={disabled} onCheckedChange={on=>{if(on)onPick();}}/>;
}
