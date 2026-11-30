'use client';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, ButtonLink, Card, State, Textarea, formatDateTime, formatNumber } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { usePageRead } from '@/lib/page-speed/read';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { authenticatedRequest, signInHref, useSessionState } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { shortReference } from '@/lib/short-reference';
import type { ChangeReview, ChangeOperation, ChangeCommand } from '@contracts/contracts-catalog/job-changes/v1';
import en from './en.json';
import ar from './ar.json';
import { formatUsdMinor } from './money';
import { changeOperationRead, changeReviewRead, jobChangeRoot } from './read';
import './styles.css';

function validOperation(value: unknown): value is ChangeOperation {
 if (!value || typeof value !== 'object') return false;
 const row = value as Record<string, unknown>;
 const reference = (item: unknown) => typeof item === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(item);
 const revision = (item: unknown) => typeof item === 'number' && Number.isInteger(item) && item > 0 && item <= 2147483647;
 const utc = (item: unknown) => typeof item === 'string' && /(?:Z|\+00:00)$/.test(item) && Number.isFinite(Date.parse(item));
 return row.schema_version === 'job-changes.v1'
  && ['operation_id', 'subject_id', 'watch_id', 'actor_id', 'organization_id', 'next_actor', 'active_scope_id'].every(key => reference(row[key]))
  && revision(row.expected_revision) && revision(row.revision)
  && ['pending_hold', 'awaiting_reapproval', 'pending_resume', 'reapproved'].includes(row.state as string)
  && (row.pending_reason === null || reference(row.pending_reason))
  && utc(row.next_review_at) && row.execution_authority === false
  && Array.isArray(row.invalidated) && row.invalidated.length === 4
  && ['quote', 'eligibility', 'brand_decision', 'buyer_acceptance'].every(item => (row.invalidated as unknown[]).includes(item));
}

function validReview(value: ChangeReview): boolean {
 const change=value.change,approval=value.approval;
 const reference=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,100}$/.test(v);
 const revision=(v:unknown)=>typeof v==='number'&&Number.isInteger(v)&&v>0&&v<=2147483647;
 if(!change||change.schema_version!=='job-changes.v1'
  ||!['operation_id','subject_id','watch_id','actor_id','organization_id','responsible_operator_id','order_id','source_scope_id','proposed_scope_id','retained_quote_id'].every(key=>reference((change as unknown as Record<string,unknown>)[key]))
  ||!revision(change.expected_revision)||!revision(change.retained_quote_revision)
  ||!value.scope||!value.terms||![value.scope.en,value.scope.ar,value.terms.en,value.terms.ar].every(text=>typeof text==='string'&&text.trim().length>0))return false;
 if(approval===null)return true;
 return !!approval&&approval.operation_id===change.operation_id&&approval.scope_id===change.proposed_scope_id
  &&['operation_id','scope_id','assessment_id','quote_id','assessor_id','approver_id','quality_reviewer_id','eligibility_reviewer_id'].every(key=>reference((approval as unknown as Record<string,unknown>)[key]))
  &&['scope_revision','assessment_revision','quote_revision','consent_revision','eligibility_revision','policy_revision','approval_revision','acceptance_revision','payment_revision'].every(key=>revision((approval as unknown as Record<string,unknown>)[key]))
  &&approval.currency==='USD'&&Number.isSafeInteger(approval.total_minor)&&approval.total_minor>0
  &&Number.isSafeInteger(approval.business_fee_minor)&&approval.business_fee_minor===Number((BigInt(approval.total_minor)*5n+50n)/100n)
  &&Number.isFinite(Date.parse(approval.accepted_at));
}

export default function JobChanges(){
 const locale=useLocale(),t=locale==='ar'?ar:en,params=useSearchParams(),access=useAccessContext(),session=useSessionState();
 const subject=params.get('subject_id')??'';
 const operation=params.get('operation_id')??'',organization=params.get('organization_id')??'';
 const current=!!(operation&&organization&&access.fingerprint),review=!current&&!!(subject&&organization&&access.fingerprint);
 // A visitor with no sign-in gets one sentence and a way back to the same address.
 if(!access.fingerprint&&(session==='signed-out'||session==='restoring')){
  const here='/business/job-changes'+(params.toString()?`?${params.toString()}`:'');
  return <PageFrame><PageHeader title={t.title}/><PageBody>{session==='restoring'?<State kind="loading" title={t.restoring} body=""/>:<State title={t.guest} body=""><ButtonLink raised href={signInHref(here,locale)}>{t.signIn}</ButtonLink></State>}</PageBody></PageFrame>;
 }
 // With no change named, the page is the business's job list, which is not served yet: say so and point to the reference lookup.
 return <PageFrame><PageHeader title={t.title} count={current||review?t.intro:t.jobsIntro}/><PageBody>
 {current?<Current key={`${access.fingerprint}:${organization}:${operation}`} operation={operation} organization={organization}/>:review?<Review key={`${access.fingerprint}:${organization}:${subject}`} subject={subject} organization={organization}/>:<State title={t.listUnavailable} body={t.empty}><ButtonLink raised href={`/${locale}/business/work`}>{t.find}</ButtonLink></State>}
 </PageBody></PageFrame>;
}
function Current({operation,organization}:{operation:string;organization:string}){
 const locale=useLocale(),t=locale==='ar'?ar:en,access=useAccessContext();
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[accessDenied,setAccessDenied]=useState(false);
 const query=usePageRead(access.fingerprint?changeOperationRead(access.fingerprint,organization,operation):null);
 const denied=query.error instanceof ApiError&&[401,403,404].includes(query.error.status);
 const value=!query.error?query.data:undefined;
 const valid=validOperation(value)&&value.operation_id===operation&&value.organization_id===organization;
 async function reconcile(){
  setBusy(true);setFailed(false);
  try{await authenticatedRequest(`${jobChangeRoot}/job-change-operations/${encodeURIComponent(operation)}/resume?organization_id=${encodeURIComponent(organization)}`,{method:'POST',accessFingerprint:access.fingerprint??undefined});void query.refetch();}
  catch(error){setFailed(true);if(error instanceof ApiError&&[401,403,404].includes(error.status))setAccessDenied(true);}finally{setBusy(false);}
 }
 if(accessDenied)return <State kind="error" title={t.title} body={t.denied}/>;
 return <Card className="jc-card">
 {query.isPending?<State kind="loading" title={t.title} body={t.loading}/>:!valid?<State kind="error" title={t.title} body={denied?t.denied:t.unavailable}/>:<>
 <p role="status">{t[value.state]}</p>{(value.state==='pending_hold'||value.state==='pending_resume')&&<div className="jc-actions"><Button raised disabled={busy} onClick={()=>void reconcile()}>{t.retry}</Button></div>}<dl className="jc-facts"><dt>{t.reference}</dt><dd><bdi dir="ltr">{shortReference(operation)}</bdi></dd>
 <dt>{t.revision}</dt><dd>{formatNumber(value.revision,locale)}</dd>
 <dt>{t.next}</dt><dd>{formatDateTime(value.next_review_at,locale,'-')}</dd></dl><p>{t.private}</p>{value.state==='awaiting_reapproval'&&<Review subject={value.subject_id} organization={organization} operation={operation} onDone={()=>void query.refetch()}/>}
 </>}
 {failed&&<p role="alert">{t.unavailable}</p>}
 <div className="jc-actions"><Button raised variant="outline" disabled={query.isFetching} onClick={()=>void query.refetch()}>{t.retry}</Button>
 <ButtonLink raised variant="outline" href={`/${locale}/business/work`}>{t.open}</ButtonLink></div>
 </Card>;
}

export function Review({subject,organization,operation,onDone}:{subject:string;organization:string;operation?:string;onDone?:()=>void}){
 const locale=useLocale(),t=locale==='ar'?ar:en,access=useAccessContext();
 const [reason,setReason]=useState(''),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[result,setResult]=useState<ChangeOperation|null>(null),[uncertain,setUncertain]=useState(false),[accessDenied,setAccessDenied]=useState(false);
 const pending=useRef<{url:string;body:string;change:ChangeCommand}|null>(null);
 const query=usePageRead(access.fingerprint?changeReviewRead(access.fingerprint,organization,subject,operation??''):null);
 const review=!query.error?query.data:undefined;
 const valid=review&&validReview(review)&&review.change.subject_id===subject&&review.change.organization_id===organization&&(!operation||review.change.operation_id===operation);
 const readDenied=query.error instanceof ApiError&&[401,403,404].includes(query.error.status);
 useEffect(()=>{if(readDenied)pending.current=null;},[readDenied]);
 async function submit(){
  if(!pending.current){
   if(!valid||!review||operation&&!review.approval)return;
   pending.current={url:operation?`job-change-operations/${encodeURIComponent(operation)}/accept`:`jobs/${encodeURIComponent(subject)}/changes`,body:JSON.stringify(operation?review.approval:{...review.change,reason}),change:{...review.change}};
  }
  setBusy(true);setFailed(false);setUncertain(true);
  try{
   const command=pending.current;
   const response=await authenticatedRequest<ChangeOperation>(`${jobChangeRoot}/${command.url}?organization_id=${encodeURIComponent(organization)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:command.body,accessFingerprint:access.fingerprint??undefined});
   const change=command.change;
   if(!validOperation(response)
    || !(['operation_id','subject_id','watch_id','actor_id','organization_id','expected_revision'] as const).every(key=>response[key]===change[key])
    || response.active_scope_id!==(response.state==='pending_hold'?change.source_scope_id:change.proposed_scope_id)){
    setFailed(true);return;
   }
   setResult(response);pending.current=null;setUncertain(false);onDone?.();
  }catch(error){setFailed(true);if(error instanceof ApiError&&error.status<500){pending.current=null;setUncertain(false);if([401,403,404].includes(error.status)){setAccessDenied(true);setReason('');setResult(null);}}}
  finally{setBusy(false);}
 }
 if(readDenied&&!accessDenied){
  setAccessDenied(true);setReason('');setResult(null);setUncertain(false);
 }
 if(accessDenied||readDenied)return <State kind="error" title={t.title} body={t.denied}/>;
 if(result)return <State title={t.title} body={t[result.state]}><bdi dir="ltr">{shortReference(result.operation_id)}</bdi><ButtonLink raised href={`/${locale}/business/job-changes?organization_id=${encodeURIComponent(organization)}&operation_id=${encodeURIComponent(result.operation_id)}`}>{t.retry}</ButtonLink></State>;
 return <section className="jc-review">
 {query.isPending?<State kind="loading" title={t.title} body={t.loading}/>:!valid?<State kind="error" title={t.title} body={query.error instanceof ApiError&&[401,403,404].includes(query.error.status)?t.denied:t.unavailable}/>:<>
 <p>{review.scope[locale]}</p><p>{review.terms[locale]}</p>
 {review.approval&&<p><bdi dir="ltr">{formatUsdMinor(review.approval.total_minor,locale)}</bdi></p>}
 {!operation&&<Textarea id="job-change-reason" label={t.reason} value={reason} disabled={busy||uncertain} onValueChange={value=>setReason(value.slice(0,1000))}/>}
 </>}
 {failed&&<p role="alert">{t.unavailable}</p>}
 <div className="jc-actions">
 {!query.isPending&&valid&&<Button raised disabled={busy||(!uncertain&&(!operation&&reason.trim().length<3||!!operation&&!review.approval))} onClick={()=>void submit()}>{uncertain?t.retry:operation?t.accept:t.start}</Button>}
 {uncertain&&!valid&&<Button raised disabled={busy} onClick={()=>void submit()}>{t.retry}</Button>}
 <Button raised variant="outline" disabled={busy||query.isFetching} onClick={()=>void query.refetch()}>{t.retry}</Button>
 </div>
 </section>;
}
