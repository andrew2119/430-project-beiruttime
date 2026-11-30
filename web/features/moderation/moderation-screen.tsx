'use client';
import { labSignal } from '@/features/lab/signal';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Card, Input, State, StatusBadge, Textarea, formatDateTime } from '@beirut-time/ui/foundation';
import { operationsRequest, mutation, type CaseDetail, type CaseSummary } from './api';
import { Choice, CommandState, FeatureFrame, LoadState, Reload, useCommand, useCopy, useResource, useStaff } from './common';
import { reportChoices, saveReportChoices } from './drafts';

const REASONS=['counterfeit','misleading','harassment','payment_abuse','other'];
export type ReportTarget={kind:'listing'|'user'|'message';id:string};
const TONE={open:'warning',assigned:'neutral',decided:'success',appealed:'warning'} as const;
/** History entries that are steps of the case; a decision's entry is named by its action. */
const STEPS=['report','claim','release','appeal'];
const UUID=/^[0-9a-fA-F-]{36}$/;
/** The service's limits on free text: evidence up to 4,000 characters, a reason 3 to 4,000. */
function lengthError(t:(key:string)=>string,value:string,min:number) {
  return value.trim().length<min||value.length>4000?t(min>1?'reasonLength':'evidenceLength'):undefined;
}

function useBeirutTime() {
  const {locale}=useCopy();
  return (value:string)=>formatDateTime(value,locale,value);
}
/** Where the reported content opens. Only listings have a page a reviewer can open today. */
function targetHref(locale:string,kind:string,id:string) { return kind==='listing'?`/${locale}/watches/${id}`:null; }

export default function ModerationScreen({token:access,initialCase='',target,pending}:{token:string|null;initialCase?:string;target?:ReportTarget;pending?:ReactNode}) {
  const {t,locale}=useCopy();
  const token=access??'';
  const staff=useStaff();
  const router=useRouter();
  const [offset,setOffset]=useState(0);
  const queue=useResource<{items:CaseSummary[];next_offset:number|null}>(token,'trust',`moderation/cases?offset=${offset}`,staff);
  const [selected,setSelected]=useState(initialCase);
  const [sequence,setSequence]=useState(0);
  const [releasing,setReleasing]=useState<CaseSummary|null>(null);
  const [releaseReason,setReleaseReason]=useState('');
  const [releaseError,setReleaseError]=useState<string>();
  const [reload,setReload]=useState(0);
  const command=useCommand();
  const when=useBeirutTime();
  const reloadAll=()=>{queue.refresh();setReload(value=>value+1);};
  function chooseCase(id:string) {
    setSelected(id);setSequence(value=>value+1);
    router.replace(`/${locale}/operations/moderation?case=${encodeURIComponent(id)}`,{scroll:false});
  }
  const openCase=(id:string)=>(event:MouseEvent)=>{event.preventDefault();chooseCase(id);};
  async function claim(row:CaseSummary) {
    const result=await command.invoke('claim:'+row.id+':'+row.revision,(key,signal)=>operationsRequest(token,'trust',`moderation/cases/${row.id}/claim`,mutation('POST',key,undefined,row.revision,signal)));
    if(result) {chooseCase(row.id);queue.refresh();}
  }
  async function release(event:React.FormEvent) {
    event.preventDefault();if(!releasing)return;
    const invalid=lengthError(t,releaseReason,3);setReleaseError(invalid);if(invalid)return;
    const body={reason:releaseReason};
    const result=await command.invoke('release:'+releasing.id+':'+releasing.revision+JSON.stringify(body),(key,signal)=>operationsRequest(token,'trust',`moderation/cases/${releasing.id}/release`,mutation('POST',key,body,releasing.revision,signal)));
    if(result) {
      if(selected===releasing.id){setSelected('');router.replace(`/${locale}/operations/moderation`,{scroll:false});}
      setReleasing(null);setReleaseReason('');queue.refresh();
    }
  }
  const report=<ReportCard token={token} target={target} onSent={()=>{if(staff){setOffset(0);queue.refresh();}}} onOpen={chooseCase}/>;
  // Until the session is read the same frame stands, so the header arrives once.
  if(access===null)return <FeatureFrame title="moderation" intro="reportIntro">{pending}</FeatureFrame>;
  // A reporter or a reported member opens their own case from its link; only the queue is staff work.
  if(!staff)return <FeatureFrame title="moderation" intro="reportIntro" actions={selected?<Reload busy={false} onSelect={()=>setReload(value=>value+1)}/>:undefined}><div className="ops-stack">{selected&&<CasePanel token={token} id={selected} reload={reload} onChange={()=>{}}/>}{(!selected||target)&&report}</div></FeatureFrame>;
  return <FeatureFrame title="moderation" intro="moderationIntro" actions={<Reload busy={queue.loading} onSelect={reloadAll}/>}><div className="ops-columns"><div className="ops-stack">
    <Card><h2>{t('queue')}</h2><p className="ops-muted">{t('claimHint')}</p><LoadState loading={queue.loading} error={queue.error} empty={queue.data?.items.length===0} refresh={queue.refresh}/>
    <ul className="ops-records">{queue.data?.items.map(row=>{
      const name=`${t('case_'+row.target_kind)} · ${t(row.category)}`;
      return <li key={row.id}><div><p>{row.assigned_to&&row.can_claim!==false?<Link href={`/${locale}/operations/moderation?case=${encodeURIComponent(row.id)}`} aria-current={selected===row.id?'true':undefined} onClick={openCase(row.id)}>{name}</Link>:name}</p>
        <p className="ops-muted"><StatusBadge tone={TONE[row.status]}>{t(row.status)}</StatusBadge> {t('reportedOn')} <time dateTime={row.created_at}>{when(row.created_at)}</time></p></div>
        <div className="ops-actions">{row.can_claim!==false&&!row.assigned_to&&<Button raised type="button" disabled={command.pending} onClick={()=>void claim(row)}>{t('claim')}</Button>}{row.can_release&&<Button raised type="button" variant="outline" disabled={command.pending} onClick={()=>{setReleasing(row);setReleaseError(undefined);}}>{t('release')}</Button>}</div></li>;
    })}</ul>
    {(offset>0||queue.data?.next_offset!=null)&&<div className="ops-actions">{offset>0&&<Button raised type="button" variant="outline" onClick={()=>setOffset(value=>Math.max(0,value-50))}>{t('previousPage')}</Button>}{queue.data?.next_offset!=null&&queue.data.next_offset<=10000&&<Button raised type="button" variant="outline" onClick={()=>setOffset(queue.data!.next_offset!)}>{t('nextPage')}</Button>}</div>}
    {releasing&&<form className="ops-form" onSubmit={release}><fieldset className="ops-form-fields" disabled={command.pending}><h3>{t('release')}</h3><p>{t('case_'+releasing.target_kind)} · {t(releasing.category)}</p><Textarea label={t('releaseReason')} required rows={3} value={releaseReason} error={releaseError} onValueChange={value=>{setReleaseReason(value);setReleaseError(undefined);}}/><Button raised type="submit">{t('confirmRelease')}</Button></fieldset></form>}</Card>
    <CommandState pending={command.pending} error={command.error} saved={command.saved}/>{target&&report}</div>
    <div className="ops-stack">{selected?<CasePanel key={`${selected}:${sequence}`} token={token} id={selected} reload={reload} onChange={queue.refresh}/>:<Card><h2>{t('decision')}</h2><p>{t('claimHint')}</p><p className="ops-policy">{t('duties')}</p></Card>}</div></div></FeatureFrame>;
}

type ReportErrors=Partial<Record<'kind'|'reference'|'category'|'evidence',string>>;
/** A report starts from the content it concerns: a listing's own Report link fills it in;
 * otherwise the reporter names the content type and its reference. */
function ReportCard({token,target:linked,onSent,onOpen}:{token:string;target?:ReportTarget;onSent:()=>void;onOpen:(id:string)=>void}) {
  const {t,locale}=useCopy();
  const [choices]=useState(()=>reportChoices(token));
  const [kind,setKind]=useState<string|null>(null);
  const [reference,setReference]=useState('');
  const [category,setCategory]=useState<string|null>(linked&&choices.target_id===linked.id?choices.category:null);
  const [evidence,setEvidence]=useState('');
  const [errors,setErrors]=useState<ReportErrors>({});
  const [sent,setSent]=useState<string|null>(null);
  const command=useCommand();
  useEffect(()=>{if(linked&&category)saveReportChoices(token,{target_kind:linked.kind,target_id:linked.id,category});},[token,linked,category]);
  // The new case is the reporter's own record and their route to an appeal; its link is named, not numbered.
  if(sent)return <Card><State title={t('reportSent')} body={t('reportSentBody')}/><p><Link href={`/${locale}/operations/moderation?case=${encodeURIComponent(sent)}`} onClick={event=>{event.preventDefault();onOpen(sent);}}>{t('openYourReport')}</Link></p></Card>;
  const clear=(field:keyof ReportErrors)=>setErrors(value=>({...value,[field]:undefined}));
  const href=linked?targetHref(locale,linked.kind,linked.id):null;
  async function submit(event:React.FormEvent) {
    event.preventDefault();
    const found:ReportErrors={category:category?undefined:t('categoryRequired'),evidence:lengthError(t,evidence,1)};
    if(!linked){found.kind=kind?undefined:t('targetKindRequired');found.reference=UUID.test(reference.trim())?undefined:t('targetIdInvalid');}
    setErrors(found);
    const target=linked??(kind?{kind:kind as ReportTarget['kind'],id:reference.trim()}:undefined);
    if(Object.values(found).some(Boolean)||!target||!category)return;
    const body={target_kind:target.kind,target_id:target.id,category,evidence};
    const result=await command.invoke(JSON.stringify(body),(key,signal)=>operationsRequest<{id:string}>(token,'trust','moderation/reports',mutation('POST',key,body,undefined,signal)));
    if(result){labSignal('report-sent');setEvidence('');setSent(result.id);onSent();}
  }
  return <Card><h2>{t('report')}</h2><form className="ops-form" onSubmit={submit} aria-busy={command.pending} noValidate><fieldset className="ops-form-fields" disabled={command.pending}>
    {linked?<p><span className="ops-muted">{t('reported_'+linked.kind)}</span> {href?<Link href={href} target="_blank" rel="noopener">{t('openReported_'+linked.kind)}</Link>:null}</p>:<>
      <p className="ops-muted">{t('reportStart')}</p>
      <Choice label={t('targetKind')} required value={kind} onChange={value=>{setKind(value);clear('kind');}} error={errors.kind} options={['listing','user','message'].map(value=>({value,label:t(value)}))}/>
      <Input identifier label={t('targetId')} required value={reference} error={errors.reference} onValueChange={value=>{setReference(value);clear('reference');}}/>
    </>}
    <Choice label={t('category')} required value={category} onChange={value=>{setCategory(value);clear('category');}} error={errors.category} options={REASONS.map(reason=>({value:reason,label:t(reason)}))}/>
    <Textarea label={t('evidence')} hint={t('evidenceHint')} required rows={5} value={evidence} error={errors.evidence} onValueChange={value=>{setEvidence(value);clear('evidence');}}/>
    <Button raised disabled={command.pending} type="submit">{t('submitReport')}</Button></fieldset></form><CommandState pending={command.pending} error={command.error} saved={command.saved}/></Card>;
}

function CasePanel({token,id,reload,onChange}:{token:string;id:string;reload:number;onChange:()=>void}) {
  const {t,locale}=useCopy();
  const when=useBeirutTime();
  const [auditBefore,setAuditBefore]=useState<number|null>(null);
  const resource=useResource<CaseDetail>(token,'trust',`moderation/cases/${id}`+(auditBefore?`?before_revision=${auditBefore}`:''));
  const refresh=resource.refresh;
  // The page's Reload reads the open case again too; a newly opened case has just been read.
  const opened=useRef(reload);
  useEffect(()=>{if(reload!==opened.current)refresh();},[reload,refresh]);
  const decision=useCommand();
  const appeal=useCommand();
  const [action,setAction]=useState<string|null>(null);
  const [missing,setMissing]=useState(false);
  const [reason,setReason]=useState('');
  const [appealReason,setAppealReason]=useState('');
  const [reasonError,setReasonError]=useState<string>();
  const [appealError,setAppealError]=useState<string>();
  const data=resource.data;
  async function submit(event:React.FormEvent) {
    event.preventDefault(); if(!data)return;
    const invalid=lengthError(t,reason,3);setReasonError(invalid);
    if(!action){setMissing(true);return;}
    if(invalid)return;
    const body={action,reason};
    const result=await decision.invoke(id+':'+data.revision+JSON.stringify(body),(key,signal)=>operationsRequest(token,'trust',`moderation/cases/${id}/decisions`,mutation('POST',key,body,data.revision,signal)));
    if(result) {labSignal('decision-recorded');setReason('');setAction(null);setAuditBefore(null);resource.refresh();onChange();}
  }
  async function submitAppeal(event:React.FormEvent) {
    event.preventDefault();if(!data)return;
    const invalid=lengthError(t,appealReason,3);setAppealError(invalid);if(invalid)return;
    const body={reason:appealReason};
    const result=await appeal.invoke(id+':'+data.revision+JSON.stringify(body),(key,signal)=>operationsRequest(token,'trust',`moderation/cases/${id}/appeals`,mutation('POST',key,body,data.revision,signal)));
    if(result) {setAppealReason('');setAuditBefore(null);resource.refresh();onChange();}
  }
  if(!data)return <LoadState loading={resource.loading} error={resource.error} refresh={resource.refresh}/>;
  const kind=data.target_kind;
  const href=targetHref(locale,kind,data.target_id);
  const decided=data.status==='decided'&&data.last_action;
  return <Card className="pg-detail-arrive"><h2>{t('case_'+kind)}</h2><p><StatusBadge tone={TONE[data.status]}>{t(data.status)}</StatusBadge></p>
    <p><span className="ops-muted">{t('reported_'+kind)}</span> {href?<Link href={href} target="_blank" rel="noopener">{t('openReported_'+kind)}</Link>:t('targetPageLater')}</p>
    <p><span className="ops-muted">{t('reasonLabel')}</span> {t(data.category)}</p>
    <p><span className="ops-muted">{t('reportedOn')}</span> <time dateTime={data.created_at}>{when(data.created_at)}</time></p>
    {data.evidence&&<section className="ops-private"><h3>{t('reportDetails')}</h3><p>{data.evidence}</p></section>}{data.review_signals.length>0&&<section className="ops-private"><h3>{t('reviewSignals')}</h3><ul>{data.review_signals.map(signal=><li key={signal}>{t(signal)}</li>)}</ul></section>}<p className="ops-policy">{t('duties')}</p><p><Link href={`/${locale}/inbox`}>{t('support')}</Link></p>
    {data.last_action&&<section className="ops-private"><h3>{t('outcome')}</h3><p>{t(data.last_action)}</p>{data.delivery!=='none'&&<p role="status">{t(`${kind}${data.delivery==='acknowledged'?'Updated':'Waiting'}`)}</p>}</section>}
    {data.can_decide&&!decided&&<form className="ops-form" onSubmit={submit} aria-busy={decision.pending}><fieldset className="ops-form-fields" disabled={decision.pending}><h3>{t('decision')}</h3>
      <Choice label={t('action')} required value={action} onChange={value=>{setAction(value);setMissing(false);}} error={missing?t('actionRequired'):undefined} options={['warn',kind==='user'?'suspend':'hide','reinstate','dismiss'].map(value=>({value,label:t(value)}))}/>
      <Textarea label={t('reason')} required rows={4} value={reason} error={reasonError} onValueChange={value=>{setReason(value);setReasonError(undefined);}}/><Button raised type="submit" disabled={decision.pending}>{t('saveDecision')}</Button><CommandState pending={decision.pending} error={decision.error} saved={decision.saved}/></fieldset></form>}
    {data.can_appeal&&<form className="ops-form" onSubmit={submitAppeal} aria-busy={appeal.pending}><fieldset className="ops-form-fields" disabled={appeal.pending}><h3>{t('appeal')}</h3><Textarea label={t('appealReason')} required rows={4} value={appealReason} error={appealError} onValueChange={value=>{setAppealReason(value);setAppealError(undefined);}}/><Button raised type="submit" disabled={appeal.pending}>{t('submitAppeal')}</Button><CommandState pending={appeal.pending} error={appeal.error} saved={appeal.saved}/></fieldset></form>}
    <h3>{t('history')}</h3><ol className="ops-audit">{data.audit.map(item=><li key={item.revision}><strong>{t(STEPS.includes(item.kind)?'kind_'+item.kind:item.kind)}</strong><p>{item.kind==='claim'?t('assignedTo'):item.reason}</p><time dateTime={item.created_at}>{when(item.created_at)}</time></li>)}</ol>
    {(data.audit_older_available||auditBefore)&&<div className="ops-actions">{data.audit_older_available&&data.audit[0]&&<Button raised type="button" variant="outline" onClick={()=>setAuditBefore(data.audit[0].revision)}>{t('olderHistory')}</Button>}{auditBefore&&<Button raised type="button" variant="outline" onClick={()=>setAuditBefore(null)}>{t('latestHistory')}</Button>}</div>}</Card>;
}
