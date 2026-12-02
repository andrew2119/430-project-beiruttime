'use client';
import {useEffect,useRef,useState} from 'react';
import {recipientRead,type Result,type RecipientScope} from './read';
import {changeBody,recordId,sendChange,type Draft,type Operation} from './change';
import {Button,ButtonLink,Card,Input,Radio,State, Verbatim} from '@beirut-time/ui/foundation';
import {PageBody,PageFrame,PageHeader} from '@/shell/foundation/page';
import {usePageRead} from '@/lib/page-speed/read';
import {useLocale} from '@/shell/locale-context';
import {refreshSession,signInHref,useSession,useSessionState} from '@/features/identity/session';
import {SensitiveProofForm} from '@/features/two-factor/step-up';
import {factorStatus} from '@/features/two-factor/transport';
import {ApiError} from '@/lib/api/client';

const copy={en:{title:'Payout recipient',description:'Each change needs your password and a fresh code from your authenticator app or an unused recovery code.',reference:'Test recipient reference',referenceHint:'Only test references starting with synthetic_ are accepted for now.',save:'Continue to verification',retry:'Check this change again',unavailable:'Your payout recipient could not be loaded',next:'Try again. No change is confirmed.',pending:'Change not confirmed yet',pendingNext:'Check this change again before starting another.',saved:'Recipient saved',denied:'Only a private seller can manage their own payout recipient',invalid:'Check the method and reference, then try again',empty:'No recipient saved',loading:'Loading',method:'Recipient method',bank:'Bank',whish:'Whish Money',omt:'OMT Pay',signIn:'Sign in to manage your recipient',restore:'Session unavailable',restoreNext:'Retry restoring your session.',restoreRetry:'Retry session',load:'Reload current recipient',current:'Current recipient',verify:'Verify this change',verifyLead:'Enter your current password and a fresh code to save this recipient.',back:'Change details',verifyAgain:'The code was not accepted for this change. Continue to verification again with a fresh code.',stale:'Your recipient changed since this page loaded. Reload it, then try again.',limited:'Too many attempts. Wait five minutes, then try again.',factorNeeded:'Set up a second factor before changing your payout recipient.',factorLink:'Open account security',verifyUnavailable:'Verification is unavailable right now. No change was made.'},ar:{title:'مستلم العائدات',description:'يتطلب كل تغيير كلمة مرورك ورمزاً جديداً من تطبيق التحقق أو رمز استرداد غير مستخدم.',reference:'مرجع المستلم التجريبي',referenceHint:'لا تُقبل حالياً إلا المراجع التجريبية التي تبدأ بـ synthetic_.',save:'متابعة إلى التحقق',retry:'تحقّق من هذا التغيير مجدداً',unavailable:'تعذّر تحميل مستلم العائدات',next:'حاول مجدداً. لم يتم تأكيد أي تغيير.',pending:'لم يتم تأكيد التغيير بعد',pendingNext:'تحقّق من هذا التغيير مجدداً قبل بدء تغيير آخر.',saved:'تم حفظ المستلم',denied:'يمكن للبائع الفردي فقط إدارة مستلم عائداته',invalid:'تحقّق من الطريقة والمرجع، ثم حاول مجدداً',empty:'لا يوجد مستلم محفوظ',loading:'جار التحميل',method:'طريقة الاستلام',bank:'بنك',whish:'ويش موني',omt:'أو إم تي باي',signIn:'سجّل الدخول لإدارة مستلم العائدات',restore:'الجلسة غير متاحة',restoreNext:'أعد محاولة استعادة جلستك.',restoreRetry:'أعد محاولة الجلسة',load:'أعد تحميل المستلم الحالي',current:'المستلم الحالي',verify:'تحقّق من هذا التغيير',verifyLead:'أدخل كلمة مرورك الحالية ورمزاً جديداً لحفظ هذا المستلم.',back:'تعديل التفاصيل',verifyAgain:'لم يُقبل الرمز لهذا التغيير. تابع إلى التحقق مجدداً برمز جديد.',stale:'تغيّر مستلمك منذ تحميل هذه الصفحة. أعد تحميله ثم حاول مجدداً.',limited:'محاولات كثيرة. انتظر خمس دقائق ثم حاول مجدداً.',factorNeeded:'أعدّ عامل تحقق ثانياً قبل تغيير مستلم العائدات.',factorLink:'افتح أمان الحساب',verifyUnavailable:'التحقق غير متاح الآن. لم يتم إجراء أي تغيير.'}};
// A business's payout account: the words that differ from a private seller's recipient.
const business={en:{title:'Payout account',description:'Where this business is paid. Each change needs your password and a fresh code from your authenticator app or an unused recovery code.',reference:'Test account reference',unavailable:'The payout account could not be loaded',saved:'Payout account saved',denied:'Only the shop owner can manage the payout account',empty:'No payout account saved',signIn:'Sign in to manage the payout account',current:'Current account',verifyLead:'Enter your current password and a fresh code to save this account.',stale:'The payout account changed since this page loaded. Reload it, then try again.',factorNeeded:'Set up a second factor before changing the payout account.',load:'Reload current account'},ar:{title:'حساب الدفعات',description:'الحساب الذي تُدفع إليه مستحقات هذا المتجر. يتطلب كل تغيير كلمة مرورك ورمزاً جديداً من تطبيق التحقق أو رمز استرداد غير مستخدم.',reference:'مرجع الحساب التجريبي',unavailable:'تعذّر تحميل حساب الدفعات',saved:'تم حفظ حساب الدفعات',denied:'يمكن لمالك المتجر فقط إدارة حساب الدفعات',empty:'لا يوجد حساب دفعات محفوظ',signIn:'سجّل الدخول لإدارة حساب الدفعات',current:'الحساب الحالي',verifyLead:'أدخل كلمة مرورك الحالية ورمزاً جديداً لحفظ هذا الحساب.',stale:'تغيّر حساب الدفعات منذ تحميل هذه الصفحة. أعد تحميله ثم حاول مجدداً.',factorNeeded:'أعدّ عامل تحقق ثانياً قبل تغيير حساب الدفعات.',load:'أعد تحميل الحساب الحالي'}} satisfies Record<'en'|'ar',Partial<typeof copy.en>>;
/** The page's words: a business's payout account, or a private seller's own recipient. */
export const recipientCopy=(locale:'en'|'ar',forBusiness:boolean)=>({...copy[locale],...(forBusiness?business[locale]:{})});
/** The permission that makes someone an owner of a business, the only people who manage its payout account. */
export const OWNER_PERMISSION='business.staff.manage';
type Message='invalid'|'verifyAgain'|'stale'|'limited'|'factorNeeded'|'verifyUnavailable';
// A business is paid by Whish Money or OMT Pay; only a private seller may name a bank.
const sellerMethods=['bank','whish','omt'] as const,businessMethods=['whish','omt'] as const;
export default function RecipientPage(){
 const t=copy[useLocale()];
 return <PageFrame><PageHeader title={t.title} lead={t.description}/><PageBody><RecipientAccount business={false} organization={null} signInPath="/seller/payout-recipient"/></PageBody></PageFrame>;
}
/** The recipient form for a private seller, or for the selected business, whose owners alone may read or change it.
 * A business page with no business selected refuses; it never falls back to a personal recipient. */
export function RecipientAccount({business,organization,signInPath}:{business:boolean;organization:string|null;signInPath:string}){
 const session=useSession();
 const sessionState=useSessionState();
 const grant=business&&organization?session?.principal.organization_grants.find(item=>item.organization_id===organization):undefined;
 const allowed=!business||!!grant?.permissions.includes(OWNER_PERMISSION);
 return <RecipientForm key={`${session?.access_fingerprint??'signed-out'}:${organization??'-'}`} owner={session?.access_fingerprint} subject={session?.principal.actor.subject_id} business={business} organization={business?organization:null} allowed={allowed} signInPath={signInPath} sessionState={sessionState}/>;
}
function RecipientForm({owner,subject,business,organization,allowed,signInPath,sessionState}:{owner?:string;subject?:string;business:boolean;organization:string|null;allowed:boolean;signInPath:string;sessionState:ReturnType<typeof useSessionState>}){
 const locale=useLocale(),t=recipientCopy(locale,business);
 const methods:readonly Draft['method'][]=business?businessMethods:sellerMethods;
 const scope:RecipientScope|null=owner&&subject&&allowed?{owner,subject,organization}:null;
 const read=usePageRead(scope?recipientRead(scope):null);
 // The page's own saved answer, shown until a read catches up with it.
 const [saved,setSaved]=useState<Result|null>(null);
 const [reference,setReference]=useState(''),[method,setMethod]=useState<Draft['method']>(business?'whish':'bank');
 const [change,setChange]=useState<Operation&{factor:number}|null>(null);
 const [sent,setSent]=useState<{id:string;body:string}|null>(null);
 const [message,setMessage]=useState<Message|null>(null);
 const [busy,setBusy]=useState(false),[pending,setPending]=useState(false),[denied,setDenied]=useState(false);
 const active=useRef(true),inflight=useRef(false);
 useEffect(()=>{active.current=true;const clear=()=>{active.current=false;setReference('');setChange(null);setSent(null);setSaved(null);setDenied(true);};window.addEventListener('bt:access-change',clear);return()=>{clear();window.removeEventListener('bt:access-change',clear);};},[]);
 // A denial, or a read at the same or a newer revision, replaces the saved answer.
 const caughtUp=read.data?.state==='denied'||(read.data?.state==='succeeded'&&(!saved||read.data.revision>=saved.revision));
 const answer=saved&&!caughtUp?saved:read.data??saved;
 const readDenied=answer?.state==='denied'||(read.error instanceof ApiError&&[401,403].includes(read.error.status));
 const current=answer?.state==='succeeded'?answer:null;
 function reset(next:Message|null){setChange(null);setSent(null);setPending(false);setMessage(next);}
 async function proceed(){
  if(!owner||!current||inflight.current||!active.current||change)return;
  inflight.current=true;setBusy(true);setMessage(null);
  try{
   const draft:Draft={method,reference};
   const base={id:crypto.randomUUID(),subject:current.subject_id,organization,expected:current.revision,draft};
   const [record,status]=await Promise.all([recordId(base),factorStatus(owner)]);
   if(!active.current)return;
   if(status.state!=='enabled'){setMessage('factorNeeded');return;}
   setChange({...base,record,factor:status.revision});
  }catch{if(active.current)setMessage('verifyUnavailable');}
  finally{inflight.current=false;if(active.current)setBusy(false);}
 }
 async function submit(proof?:string){
  if(!owner||!change||inflight.current||!active.current)return;
  const retry=sent!==null;
  const operation=sent??{id:change.id,body:changeBody(change,proof!)};
  setSent(operation);inflight.current=true;setBusy(true);setPending(false);
  try{const result=await sendChange(operation.id,operation.body,owner,retry,organization);
   if(!active.current)return;
   if(result.schema_version!==1||result.subject_id!==change.subject||result.organization_id!==organization)throw Error();
   if(result.state==='denied'&&result.operation_id===null&&(result.code==='invalid_request'||result.code==='request_too_large')){reset('invalid');return;}
   if(result.operation_id!==operation.id)throw Error();
   if(result.state==='pending'){setPending(true);return;}
   if(result.state==='denied'){
    if(result.code==='verification_required'||result.code==='operation_conflict'){reset('verifyAgain');return;}
    if(result.code==='try_later'){reset('limited');return;}
    if(result.code==='stale_revision'){reset('stale');return;}
    reset(null);setReference('');setSaved(null);setDenied(true);return;
   }
   if(result.revision!==change.expected+1)throw Error();
   reset(null);setReference('');setSaved(result);void read.refetch();
  }catch{if(active.current)setPending(true);}finally{inflight.current=false;if(active.current)setBusy(false);}
 }
 function reload(){setSaved(null);setMessage(null);void read.refetch();}
 if(!owner)return <Card>
 <State kind={sessionState==='restoring'?'loading':sessionState==='unavailable'?'error':'empty'} title={sessionState==='restoring'?t.loading:sessionState==='signed-out'?t.signIn:t.restore} body={sessionState==='unavailable'?t.restoreNext:''}>
 {sessionState==='signed-out'?<ButtonLink raised href={signInHref(signInPath,locale)}>{t.signIn}</ButtonLink>:sessionState==='unavailable'?<Button raised type="button" onClick={()=>void refreshSession().catch(()=>{})}>{t.restoreRetry}</Button>:null}
 </State></Card>;
 if(!allowed||denied||readDenied)return <Card><State kind="error" title={t.denied} body=""/></Card>;
 const title=pending?t.pending:current?(current.revision?t.saved:t.empty):read.isError||answer?.state==='pending'?t.unavailable:t.loading;
 const body=pending?t.pendingNext:current?.revision&&current.method&&current.reference?`${t.current}: ${t[current.method as Draft['method']]??current.method} · ${current.reference}`:title===t.unavailable?t.next:'';
 return <Card>
 <State kind={title===t.unavailable?'error':title===t.loading?'loading':'empty'} title={title} body={body}>
 <Button raised type="button" variant="outline" disabled={busy||!!sent} onClick={reload}>{t.load}</Button>
 </State>
 {message&&<p role="alert">{t[message]}</p>}
 {message==='factorNeeded'&&<ButtonLink raised href={`/${locale}/account/security`}>{t.factorLink}</ButtonLink>}
 {!change?<form onSubmit={event=>{event.preventDefault();void proceed();}}>
 <fieldset disabled={busy||!current}>
 <legend>{t.method}</legend>
 {methods.map(value=><Radio key={value} name="recipient-method" value={value} label={t[value]} checked={method===value} onCheckedChange={checked=>{if(checked)setMethod(value);}}/>)}
 <Input identifier id="recipient-reference" label={t.reference} hint={t.referenceHint} value={reference} required autoComplete="off" onValueChange={setReference}/>
 </fieldset><Button raised type="submit" busy={busy} disabled={!current||!/^synthetic_[a-zA-Z0-9_-]{1,64}$/.test(reference)}>{t.save}</Button>
 </form>:<section aria-label={t.verify}>
 <p>{t.verifyLead} {t[change.draft.method]} · <Verbatim>{change.draft.reference}</Verbatim></p>
 {sent?<Button raised type="button" busy={busy} onClick={()=>void submit()}>{t.retry}</Button>:
  <SensitiveProofForm scope={{action:organization?'business_payout':'seller_payout',record_id:change.record,record_revision:change.expected,organization_id:organization,factor_revision:change.factor}} onProof={proof=>void submit(proof.proof_id)}/>}
 <Button raised type="button" variant="outline" disabled={busy||!!sent} onClick={()=>reset(null)}>{t.back}</Button>
 </section>}
 </Card>;
}
