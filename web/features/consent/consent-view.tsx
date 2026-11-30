'use client';
import { useRef, useState } from 'react';
import { Button, ButtonLink, Card, Input, Label, Radio, RowSkeleton, State, formatNumber } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { usePageTitle } from '@/shell/foundation/page-title';
import { usePageRead } from '@/lib/page-speed/read';
import { normalizeDigits } from '@beirut-time/i18n';
import type { ConsentResult, PrivateConsent } from '@contracts/contracts-eligibility/consent';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { authenticatedRequest, refreshSession, signInHref, useSession, useSessionState } from '../identity/session';
import { consentRead } from './reads';
import { DecisionView } from '../eligibility/decision-view';
import en from './en.json';
import ar from './ar.json';
import './styles.css';
const path='/api/web/v1/eligibility/v1/consents';
const recordsPerPage=25;
type Withdrawal = {reference:string; state:'sending'|'uncertain'|'refused'} | {reference:string;state:'confirmed';status:'withdrawal_pending'|'withdrawn'};
export function consentWithdrawalKey(record: Pick<PrivateConsent,'id'|'revision'>) {return `${record.id}:${record.revision}`;}
export async function sendConsentWithdrawal(record: Pick<PrivateConsent,'id'|'revision'>, fingerprint: string, reference: string) {
  try {
    const {consent}=await authenticatedRequest<ConsentResult>(`${path}/${record.id}/withdraw`,{method:'POST',accessFingerprint:fingerprint,
      headers:{'Content-Type':'application/json','Idempotency-Key':reference},body:JSON.stringify({expected_revision:record.revision})});
    if(consent.id!==record.id||!Number.isSafeInteger(consent.revision)||consent.revision<=record.revision||(consent.status!=='withdrawal_pending'&&consent.status!=='withdrawn')) throw new Error('Withdrawal confirmation unavailable');
    return {state:'confirmed',reference,status:consent.status} as const;
  }catch(error){
    const state=error instanceof ApiError&&[400,401,403,404,409,422].includes(error.status)?'refused':'uncertain';
    return {state,reference,error} as const;
  }
}
type Binding={request?:string;brand?:string;revision?:string};
function useCopy() {const locale=useLocale();return {locale,t:locale==='ar'?ar:en};}
export default function ConsentView({binding={}}:{binding?:Binding}) {
  const session=useSession(), status=useSessionState();const {locale,t}=useCopy();
  usePageTitle(locale==='ar'?'الموافقة الخاصة على التحقق':'Private identity consent',locale);
  return <PageFrame><PageHeader lead={t.eyebrow} title={t.title} count={t.intro}/><PageBody>
    {session ? <ConsentForm key={session.access_fingerprint} fingerprint={session.access_fingerprint} binding={binding}/> :
      status === 'restoring' ? <div data-bt-page-wait="" role="status" aria-label={t.loading} aria-busy="true"><RowSkeleton/></div> :
      status === 'unavailable' ? <State kind="error" title={t.error} body={t.unavailable}><Button onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State> :
      <State title={t.signInRequired} body={t.privacy}><ButtonLink prefetch={false} href={signInHref('/consent',locale)}>{t.signin}</ButtonLink></State>}
    {session?.principal.permissions.includes('eligibility.identity.review')&&<DecisionView key={session.access_fingerprint} fingerprint={session.access_fingerprint}/>}
  </PageBody></PageFrame>;
}
export function ConsentForm({fingerprint,binding}:{fingerprint:string;binding:Binding}) {
  const {locale,t}=useCopy();const [page,setPage]=useState(0);
  const query=usePageRead(consentRead(fingerprint,page));
  const denied=query.error instanceof ApiError && (query.error.status===401||query.error.status===403);
  const [accessProbe,setAccessProbe]=useState<number|null>(null);
  if(denied&&accessProbe!==page)setAccessProbe(page);
  const provedAccess=accessProbe===page&&query.isSuccess&&query.isFetchedAfterMount&&!query.isFetching&&query.data?.page===page;
  if(provedAccess)setAccessProbe(null);
  const deniedRecord=(accessProbe!==null&&!provedAccess)||
    query.error instanceof ApiError && query.error.status<500 && ![408,429].includes(query.error.status);
  const [held,setHeld]=useState<typeof query.data>();
  if(deniedRecord&&held)setHeld(undefined);
  const current=!deniedRecord && query.data?.page===page ? query.data : undefined;
  const answer=deniedRecord?undefined:current??held;
  const reviewing=!!answer&&!current;
  const turnPage=(next:number)=>{
    if(next<0||deniedRecord)return;
    if(current)setHeld(current);
    setPage(next);
  };
  const [decision,setDecision]=useState<'agree'|'refuse'|''>('');
  const [pending,setPending]=useState(false);const [error,setError]=useState<unknown>(null);
  const [uncertain,setUncertain]=useState(false);
  const [acknowledged,setAcknowledged]=useState<{operation:string;consent:string}|null>(null);
  const [reference,setReference]=useState<string|null>(null);
  const operation=useRef<{body:string;key:string}|null>(null);
  const writing=useRef(false);
  const [withdrawals,setWithdrawals]=useState<Record<string,Withdrawal>>({});
  const [withdrawalReceipts,setWithdrawalReceipts]=useState<Record<string,{reference:string;submittedRevision:number}>>({});
  const [withdrawalDenied,setWithdrawalDenied]=useState(false);
  async function submit(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();if(writing.current||!decision)return;const form=event.currentTarget;
    writing.current=true;setPending(true);setError(null);
    try {
      if(!operation.current){
        const data=new FormData(form);let evidence:string|null=null;
        if(decision==='agree'){
          const file=data.get('evidence');
          if(!(file instanceof File)||file.size<5||file.size>65536||!file.name.toLowerCase().endsWith('.txt'))throw new ApiError(422,'evidence_required','');
          evidence=await file.text();if(!evidence.startsWith('DEMO:'))throw new ApiError(422,'evidence_required','');
        }
        operation.current={key:crypto.randomUUID(),body:JSON.stringify({request_id:data.get('request_id'),brand_id:data.get('brand_id'),request_revision:Number(normalizeDigits(String(data.get('request_revision')))),purpose:'brand-request-identity',policy_version:'demo-identity-v1',decision,evidence})};
      }
      setReference(operation.current.key);
      const answer=await authenticatedRequest<ConsentResult>(path,{method:'POST',accessFingerprint:fingerprint,headers:{'Content-Type':'application/json','Idempotency-Key':operation.current.key},body:operation.current.body});
      setAcknowledged({operation:operation.current.key,consent:answer.consent.id});
      operation.current=null;setReference(null);setUncertain(false);form.reset();setDecision('');await query.refetch();
    }catch(failure){
      setError(failure);
      if(failure instanceof ApiError&&[400,404,409,422].includes(failure.status)){operation.current=null;setReference(null);setUncertain(false);}else setUncertain(true);
    }finally{writing.current=false;setPending(false);}
  }
  async function withdraw(record:PrivateConsent) {
    const key=consentWithdrawalKey(record), prior=withdrawals[key];
    if(writing.current||withdrawalDenied||query.isFetching||query.isError||!current||prior?.state==='confirmed'||prior?.state==='refused')return;
    writing.current=true;setPending(true);setError(null);
    const reference=prior?.reference??crypto.randomUUID();
    setWithdrawals(previous=>({...previous,[key]:{reference,state:'sending'}}));
    try{
      const result=await sendConsentWithdrawal(record,fingerprint,reference);
      setWithdrawals(previous=>({...previous,[key]:result}));
      if(result.state==='confirmed')setWithdrawalReceipts(previous=>({...previous,[record.id]:{reference,submittedRevision:record.revision}}));
      if('error' in result){
        setError(result.error);
        if(result.error instanceof ApiError&&[401,403].includes(result.error.status)){
          setHeld(undefined);setWithdrawalDenied(true);
        }
      }
      if(result.state!=='uncertain')await query.refetch();
    }finally{writing.current=false;setPending(false);}
  }
  const canAdvance=!!current&&(page+1)*recordsPerPage<current.total&&!query.isFetching&&!query.isError&&!pending;
  const pageStatus=query.error ? (denied?t.denied:t.unavailable) : reviewing ? t.loading : '';
  const identifier = {identifier: true};
  const code=error instanceof ApiError?error.code:'';
  const message=(t as Record<string,string>)[code]??(error instanceof ApiError&&error.status===403?t.denied:t.pendingRecovery);
  return <div className="consent-stack"><Card><h2 className="bt-heading">{t.record}</h2><form method="post" className="consent-stack" onSubmit={submit} aria-busy={pending}>
    <fieldset disabled={pending||uncertain} className="consent-fields">
      <Input {...identifier} label={t.request} name="request_id" required defaultValue={binding.request}/>
      <Input {...identifier} label={t.brand} name="brand_id" required defaultValue={binding.brand}/>
      <Input {...identifier} label={t.revision} name="request_revision" required inputMode="numeric" defaultValue={binding.revision??'1'}/>
      <p className="bt-text">{t.purpose}</p><p className="bt-caption">{t.policy} <bdi dir="ltr">demo-identity-v1</bdi></p>
      <Radio label={t.agree} name="decision" value="agree" checked={decision==='agree'} onCheckedChange={()=>setDecision('agree')} required/>
      <Radio label={t.refuse} name="decision" value="refuse" checked={decision==='refuse'} onCheckedChange={()=>setDecision('refuse')} required/>
      {decision==='agree'&&<div className="bt-field"><Label htmlFor="consent-evidence">{t.evidence}</Label><input id="consent-evidence" className="bt-input" name="evidence" type="file" accept=".txt,text/plain" required aria-describedby="consent-proof"/><p id="consent-proof" className="bt-field-hint">{t.proofHint}</p></div>}
    </fieldset>
    {reference&&<p className="bt-caption">{t.actionReference}: <bdi dir="ltr">{reference}</bdi></p>}
    {!decision && <p id="consent-decision-reason" className="bt-field-hint">{locale==='ar'?'اختر قرارك للمتابعة.':'Choose a decision to continue.'}</p>}
    <Button type="submit" busy={pending} disabled={pending||!decision} aria-describedby={!decision?'consent-decision-reason':undefined}>{uncertain?t.retry:t.record}</Button>
  </form>{acknowledged&&<p className="bt-caption" role="status">{t.recorded}: <bdi dir="ltr">{acknowledged.consent}</bdi> · {t.actionReference}: <bdi dir="ltr">{acknowledged.operation}</bdi></p>}{Boolean(error)&&<State kind="error" title={t.error} body={message}/>}</Card>
  <Card><h2 className="bt-heading">{t.saved}</h2>
    {query.error ? <State kind="error" title={t.error} body={pageStatus}><Button onClick={()=>void query.refetch()}>{t.retry}</Button></State> :
      reviewing ? <p className="bt-caption" role="status">{locale==='ar'?'جارٍ تحميل الصفحة المطلوبة. السجلات السابقة للعرض فقط.':'Loading the requested page. Previous records are shown for reference only.'}</p> :
      !answer ? <div role="status" aria-label={t.loading} aria-busy="true"><RowSkeleton/></div> : null}
    {answer&&<div data-page-answer="">
      <p className="bt-number">{t.total}: {formatNumber(answer.total,locale)}</p>
      {!answer.consents.length?<State title={t.empty} body={t.scope}/>:<ul className="consent-records">{answer.consents.map(record=>{
        const withdrawal=withdrawals[consentWithdrawalKey(record)], receipt=withdrawalReceipts[record.id];
        const actionReference=withdrawal?.reference??(receipt&&record.revision>receipt.submittedRevision?receipt.reference:undefined);
        const status=withdrawal?.state==='confirmed'?withdrawal.status:record.status;
        return <li key={record.id} className="consent-record">
          <p className="bt-text" role="status">{t[status]}</p>
          {withdrawal?.state==='sending'&&<p className="bt-caption" role="status">{locale==='ar'?'جارٍ التأكد من نتيجة السحب.':'Confirming the withdrawal outcome.'}</p>}
          {withdrawal?.state==='uncertain'&&<p className="bt-caption">{t.pendingRecovery}</p>}
          <p className="bt-caption">{t.reference}: <bdi dir="ltr">{record.id}</bdi></p>
          <p className="bt-caption">{t.request}: <bdi dir="ltr">{record.request_id}</bdi></p>
          <p className="bt-caption">{t.brand}: <bdi dir="ltr">{record.brand_id}</bdi></p>
          <p className="bt-caption">{t.revision}: {formatNumber(record.request_revision,locale)}</p>
          {actionReference&&<p className="bt-caption">{t.actionReference}: <bdi dir="ltr">{actionReference}</bdi></p>}
          {status==='active'&&withdrawal?.state!=='refused'&&<Button variant="outline" disabled={!current||pending||withdrawalDenied||query.isFetching||query.isError}
            onClick={()=>void withdraw(record)}>{withdrawal?.state==='uncertain'?t.retryWithdrawal:t.withdraw}</Button>}
        </li>;
      })}</ul>}
    </div>}
    <nav className="consent-pagination" aria-label={t.saved} aria-busy={query.isFetching||undefined}>
      <Button variant="outline" disabled={page===0||deniedRecord||pending} onClick={()=>turnPage(page-1)}>{t.previous}</Button>
      <Button variant="outline" disabled={!answer||deniedRecord||(!reviewing&&!canAdvance)}
        ref={node=>{if(reviewing)node?.setAttribute('aria-disabled','true');else node?.removeAttribute('aria-disabled');}}
        onClick={()=>{if(canAdvance)turnPage(page+1);}}>{t.next}</Button>
    </nav>
  </Card>
  <Card><p className="bt-text">{t.privacy}</p><p className="bt-text">{t.scope}</p><p className="bt-text">{t.withdrawInfo}</p></Card></div>;
}
