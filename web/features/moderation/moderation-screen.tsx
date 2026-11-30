'use client';
import { useCallback, useEffect, useState } from 'react';
import { OperationSelect } from './select';
import { ApiError } from '@/lib/api/client';
import { useRouter } from 'next/navigation';
import { BidiReference } from '@beirut-time/ui';
import { Button, ButtonLink, Card, Dialog, DialogContent, Input, StatusBadge, Textarea } from '@beirut-time/ui/foundation';
import { operationsRequest, mutation, type CaseDetail, type CaseSummary } from './api';
import { CommandState, FeatureFrame, LoadState, useCommand, useCopy, useResource } from './common';
import { reportChoices, saveReportChoices } from './drafts';
import { FollowUpDrafts, correctableFollowUp } from './follow-up-drafts';
import { Submissions } from './submissions';

export default function ModerationScreen({token,initialCase=''}:{token:string;initialCase?:string}) {
  return <ScopedModerationScreen key={token} token={token} initialCase={initialCase}/>;
}

function ScopedModerationScreen({token,initialCase}:{token:string;initialCase:string}) {
  const {t,locale}=useCopy();
  const router=useRouter();
  const [offset,setOffset]=useState(0);
  const queue=useResource<{items:CaseSummary[];total:number;next_offset:number|null}>(token,'trust',`moderation/cases?offset=${offset}`);
  const [selected,setSelected]=useState(initialCase);
  const [sequence,setSequence]=useState(0);
  const [reference,setReference]=useState(initialCase);
  const [releasing,setReleasing]=useState<CaseSummary|null>(null);
  const [releaseReason,setReleaseReason]=useState('');
  const [report,setReport]=useState(()=>({...reportChoices(token),evidence:''}));
  const command=useCommand();
  const [submissions]=useState(()=>new Submissions());
  const followUpCommand=useCommand();
  const [followUps]=useState(()=>new FollowUpDrafts());
  const [,renderFollowUps]=useState(0);
  const clearCaseDrafts=useCallback((id:string)=>{
    followUps.complete(id);
    setSelected(current=>current===id?'':current);
    setReference(current=>current===id?'':current);
    renderFollowUps(value=>value+1);
  },[followUps]);
  const followUpAccessError=[queue.error,followUpCommand.error,command.error].find(error=>error instanceof ApiError && [401,403].includes(error.status));
  useEffect(()=>{
    if(followUpAccessError) {
      followUps.clear();
    }
  },[followUpAccessError,followUps]);
  if(followUpAccessError) {
    const caseIds=submissions.clearReviewerSubmissions();
    if(releasing)caseIds.add(releasing.id);
    if(releasing)setReleasing(null);
    if(releaseReason)setReleaseReason('');
    if(caseIds.has(selected))setSelected('');
    if(caseIds.has(reference))setReference('');
  }
  function editFollowUp(id:string,field:'reason'|'next_action',value:string) {
    followUps.edit(id,field,value);
    renderFollowUps(value=>value+1);
  }
  async function submitFollowUp(row:CaseSummary) {
    const submitted=followUps.prepare(row.id,row.revision);
    renderFollowUps(value=>value+1);
    const result=await followUpCommand.invoke(submitted.operationId,async(_key,signal)=>{
      try {return await operationsRequest(token,'trust',`moderation/cases/${row.id}/follow-up`,mutation('POST',submitted.operationId,submitted.body,submitted.revision,signal));}
      catch(error) {
        if(error instanceof ApiError && [401,403].includes(error.status)){followUps.clear();renderFollowUps(value=>value+1);}
        if(correctableFollowUp(error)){followUps.reject(row.id,submitted);renderFollowUps(value=>value+1);}
        throw error;
      }
    });
    if(result){followUps.complete(row.id);renderFollowUps(value=>value+1);queue.refresh();}
  }
  const {target_kind,target_id,category}=report;
  useEffect(()=>saveReportChoices(token,{target_kind,target_id,category}),[token,target_kind,target_id,category]);
  function chooseCase(id:string) {
    setSelected(id);setReference(id);setSequence(value=>value+1);
    router.replace(`/${locale}/operations/moderation?case=${encodeURIComponent(id)}`,{scroll:false});
  }
  async function submit(event:React.FormEvent) {
    event.preventDefault();
    const submitted=submissions.prepare('report','moderation/reports',report);
    const result=await command.invoke(submitted.operationId,(_key,signal)=>submissions.send<{id:string}>('report',submitted,token,signal));
    if(result) { chooseCase(result.id);setReport({...report,evidence:''});setOffset(0);queue.refresh(); }
  }
  async function claim(row:CaseSummary) {
    const result=await command.invoke('claim:'+row.id+':'+row.revision,(key,signal)=>operationsRequest(token,'trust',`moderation/cases/${row.id}/claim`,mutation('POST',key,undefined,row.revision,signal)));
    if(result) {chooseCase(row.id);queue.refresh();}
  }
  async function release(event:React.FormEvent) {
    event.preventDefault();if(!releasing)return;
    const body={reason:releaseReason};
    const name=`release:${releasing.id}`;
    const submitted=submissions.prepare(name,`moderation/cases/${releasing.id}/release`,body,releasing.revision);
    await recoverRelease(releasing.id,submitted);
  }
  async function recoverRelease(id:string,submitted:NonNullable<ReturnType<Submissions['get']>>) {
    const result=await command.invoke(submitted.operationId,(_key,signal)=>submissions.send(`release:${id}`,submitted,token,signal));
    if(result) {
      if(selected===id){setSelected('');setReference('');router.replace(`/${locale}/operations/moderation`,{scroll:false});}
      setReleasing(null);setReleaseReason('');queue.refresh();
    }
  }
  return <FeatureFrame title="moderation" intro="moderationIntro"><div className="ops-columns"><div className="ops-stack"><Card><h2>{t('report')}</h2><form className="ops-form" onSubmit={submit} aria-busy={command.pending}><fieldset className="ops-form-fields" disabled={command.pending}>
    <OperationSelect label={t('targetKind')} value={report.target_kind} onValueChange={value=>!submissions.has('report')&&setReport({...report,target_kind:value})} options={['listing','user','message'].map(value=>({value,label:t(value)}))}/>
    <Input label={t('targetId')} readOnly={submissions.has('report')} required value={report.target_id} onValueChange={value=>!submissions.has('report')&&setReport({...report,target_id:value})}/>
    <OperationSelect label={t('category')} value={report.category} onValueChange={value=>!submissions.has('report')&&setReport({...report,category:value})} options={['counterfeit','misleading','harassment','payment_abuse','other'].map(value=>({value,label:t(value)}))}/>
    <Textarea label={t('evidence')} readOnly={submissions.has('report')} required rows={5} value={report.evidence} onValueChange={value=>!submissions.has('report')&&setReport({...report,evidence:value})}/><p id="evidence-hint" className="ops-muted">{t('evidenceHint')}</p>
    <Button disabled={command.pending} type="submit">{t(submissions.has('report')?'retry':'submitReport')}</Button></fieldset></form></Card>
    {!followUpAccessError&&<ReleaseRecovery submissions={submissions} pending={command.pending} retry={(id,submitted)=>void recoverRelease(id,submitted)}/>}
    <Card><h2>{t('queue')}</h2><p className="ops-muted">{t('claimHint')}</p><Button variant="outline" type="button" onClick={queue.refresh}>{t('refresh')}</Button><LoadState loading={queue.loading} error={queue.error??followUpAccessError} empty={queue.data?.items.length===0} refresh={queue.refresh}/>
    {!followUpAccessError&&<><CommandState pending={followUpCommand.pending} error={followUpCommand.error} saved={followUpCommand.saved}/><p>{t('total')}: {queue.data?.total===undefined?t('unavailable'):new Intl.NumberFormat(locale).format(queue.data.total)}</p><ul className="ops-records">{queue.data?.items.map(row=><li key={row.id}><div><BidiReference>{row.id}</BidiReference><p>{t(row.target_kind)} · {t(row.status)} · {t('revision')} {row.revision}</p><FollowUpSummary row={row}/>{row.can_follow_up&&<FollowUpForm draft={followUps.read(row.id)} pending={followUpCommand.pending} edit={(field,value)=>editFollowUp(row.id,field,value)} submit={()=>void submitFollowUp(row)}/>}</div><div className="ops-actions">{row.can_claim!==false&&<Button type="button" variant={selected===row.id?'outline':'default'} disabled={command.pending} onClick={()=>row.assigned_to?chooseCase(row.id):void claim(row)}>{t(row.assigned_to?'openCase':'claim')}</Button>}{row.can_release&&<Button type="button" variant="outline" disabled={command.pending} onClick={()=>setReleasing(row)}>{t('release')}</Button>}</div></li>)}</ul>
    <div className="ops-actions">{offset>0&&<Button type="button" variant="outline" onClick={()=>setOffset(value=>Math.max(0,value-50))}>{t('previousPage')}</Button>}{queue.data?.next_offset!=null&&queue.data.next_offset<=10000&&<Button type="button" variant="outline" onClick={()=>setOffset(queue.data!.next_offset!)}>{t('nextPage')}</Button>}</div>
    <Dialog open={!!releasing} onOpenChange={open=>{if(!open&&!command.pending)setReleasing(null);}}><DialogContent title={t('release')} closeLabel={t('close')} description={t('claimHint')}>{releasing&&<form className="ops-form" onSubmit={release}><fieldset className="ops-form-fields" disabled={command.pending}><h3>{t('release')}</h3><BidiReference>{releasing.id}</BidiReference><Textarea label={t('releaseReason')} required rows={3} readOnly={submissions.has(`release:${releasing.id}`)} value={String(submissions.body(`release:${releasing.id}`)?.reason??releaseReason)} onValueChange={value=>setReleaseReason(value)}/><Button type="submit">{t(submissions.has(`release:${releasing.id}`)?'retry':'confirmRelease')}</Button></fieldset></form>}</DialogContent></Dialog></>}</Card>
    <Card><form className="ops-form" onSubmit={e=>{e.preventDefault();chooseCase(reference);}}><Input label={t('caseReference')} required value={reference} onValueChange={value=>setReference(value)}/><Button type="submit">{t('openCase')}</Button></form></Card><CommandState pending={command.pending} error={command.error} saved={command.saved}/></div>
    <div className="ops-stack">{selected?<CasePanel key={`${selected}:${sequence}:${!!followUpAccessError}`} token={token} id={selected} submissions={submissions} onAccessDenied={clearCaseDrafts} reviewerAccessDenied={!!followUpAccessError} onChange={queue.refresh}/>:<Card><h2>{t('decision')}</h2><p>{t('claimHint')}</p><p className="ops-policy">{t('duties')}</p></Card>}</div></div></FeatureFrame>;
}

export function CasePanel({token,id,submissions,onChange,onAccessDenied,reviewerAccessDenied=false}:{token:string;id:string;submissions:Submissions;onChange:()=>void;onAccessDenied?:(id:string)=>void;reviewerAccessDenied?:boolean}) {
  const {t,locale}=useCopy();
  const [auditBefore,setAuditBefore]=useState<number|null>(null);
  const resource=useResource<CaseDetail>(token,'trust',`moderation/cases/${id}`+(auditBefore?`?before_revision=${auditBefore}`:''));
  const decision=useCommand();
  const appeal=useCommand();
  const [action,setAction]=useState('warn');
  const [reason,setReason]=useState('');
  const [appealReason,setAppealReason]=useState('');
  const accessError=[resource.error,decision.error,appeal.error].find(error=>error instanceof ApiError && [401,403].includes(error.status));
  const reviewerDenied=reviewerAccessDenied&&!!resource.data&&(resource.data.can_decide||!resource.data.can_appeal);
  useEffect(()=>{
    if(accessError||reviewerDenied) {
      submissions.clearCase(id);
      onAccessDenied?.(id);
    }
  },[accessError,reviewerDenied,id,submissions,onAccessDenied]);
  if((accessError||reviewerDenied)&&(reason!==''||appealReason!==''||action!=='warn')) {
    setReason('');setAppealReason('');setAction('warn');
  }
  const data=accessError||reviewerDenied?undefined:resource.data;
  async function submit(event:React.FormEvent) {
    event.preventDefault(); if(!data)return;
    const body={action,reason};
    const name=`decision:${id}`;
    const submitted=submissions.prepare(name,`moderation/cases/${id}/decisions`,body,data.revision);
    const result=await decision.invoke(submitted.operationId,(_key,signal)=>submissions.send(name,submitted,token,signal));
    if(result) {setReason('');setAuditBefore(null);resource.refresh();onChange();}
  }
  async function submitAppeal(event:React.FormEvent) {
    event.preventDefault();if(!data)return;
    const body={reason:appealReason};
    const name=`appeal:${id}`;
    const submitted=submissions.prepare(name,`moderation/cases/${id}/appeals`,body,data.revision);
    const result=await appeal.invoke(submitted.operationId,(_key,signal)=>submissions.send(name,submitted,token,signal));
    if(result) {setAppealReason('');setAuditBefore(null);resource.refresh();onChange();}
  }
  if(accessError)return <LoadState loading={false} error={accessError} refresh={resource.refresh}/>;
  return <><LoadState loading={resource.loading} error={resource.error} refresh={resource.refresh}/>{data&&<Card><div className="ops-card-heading"><h2>{t('caseReference')}</h2><Button variant="outline" type="button" onClick={resource.refresh}>{t('refresh')}</Button></div><BidiReference>{data.id}</BidiReference><p><StatusBadge>{t(data.status)}</StatusBadge> · {t('revision')} {new Intl.NumberFormat(locale).format(data.revision)}</p>
    {data.evidence&&<section className="ops-private"><h3>{t('evidence')}</h3><p>{data.evidence}</p></section>}{data.review_signals.length>0&&<section className="ops-private"><h3>{t('reviewSignals')}</h3><ul>{data.review_signals.map(signal=><li key={signal}>{t(signal)}</li>)}</ul></section>}<p className="ops-policy">{t('duties')}</p><ButtonLink variant="outline" href={`/${locale}/inbox`}>{t('support')}</ButtonLink>
    {data.delivery!=='none'&&<p role="status">{t(data.delivery==='acknowledged'?'deliveryAcknowledged':'deliveryPending')}</p>}
    {(data.can_decide||submissions.has(`decision:${id}`))&&<form className="ops-form" onSubmit={submit} aria-busy={decision.pending}><fieldset className="ops-form-fields" disabled={decision.pending}><h3>{t('decision')}</h3><OperationSelect label={t('action')} value={String(submissions.body(`decision:${id}`)?.action??action)} onValueChange={value=>!submissions.has(`decision:${id}`)&&setAction(value)} options={['warn',...(data.target_kind==='user'?['suspend']:['hide']),'reinstate','dismiss'].map(value=>({value,label:t(value)}))}/><Textarea label={t('reason')} required rows={4} readOnly={submissions.has(`decision:${id}`)} value={String(submissions.body(`decision:${id}`)?.reason??reason)} onValueChange={value=>setReason(value)}/><Button type="submit" disabled={decision.pending}>{t(submissions.has(`decision:${id}`)?'retry':'saveDecision')}</Button><CommandState pending={decision.pending} error={decision.error} saved={decision.saved}/></fieldset></form>}
    {(data.can_appeal||submissions.has(`appeal:${id}`))&&<form className="ops-form" onSubmit={submitAppeal} aria-busy={appeal.pending}><fieldset className="ops-form-fields" disabled={appeal.pending}><h3>{t('appeal')}</h3><Textarea label={t('appealReason')} required rows={4} readOnly={submissions.has(`appeal:${id}`)} value={String(submissions.body(`appeal:${id}`)?.reason??appealReason)} onValueChange={value=>setAppealReason(value)}/><Button type="submit" disabled={appeal.pending}>{t(submissions.has(`appeal:${id}`)?'retry':'submitAppeal')}</Button><CommandState pending={appeal.pending} error={appeal.error} saved={appeal.saved}/></fieldset></form>}
    <h3>{t('history')}</h3><ol className="ops-audit">{data.audit.map(item=><li key={item.revision}><strong>{t(item.kind)}</strong><p>{item.kind==='claim'?t('independentAssigned'):item.reason}</p><time dateTime={item.created_at}>{new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Beirut'}).format(new Date(item.created_at))}</time></li>)}</ol><div className="ops-actions">{data.audit_older_available&&data.audit[0]&&<Button type="button" variant="outline" onClick={()=>setAuditBefore(data.audit[0].revision)}>{t('olderHistory')}</Button>}{auditBefore&&<Button type="button" variant="outline" onClick={()=>setAuditBefore(null)}>{t('latestHistory')}</Button>}</div></Card>}</>;
}


export function FollowUpSummary({row}:{row:Pick<CaseSummary,'responsible_operator'|'next_action'|'first_response_due_at'|'escalation_at'>}) {
  const {t,locale}=useCopy();
  const date=(value:string)=>new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Beirut'}).format(new Date(value));
  return <><p>{t('responsible')}: {row.responsible_operator?<BidiReference>{row.responsible_operator}</BidiReference>:t('unavailable')}</p><p>{t('nextAction')}: {row.next_action??t('unavailable')}</p>{row.first_response_due_at&&<p>{t('firstResponse')}: <time dateTime={row.first_response_due_at}>{date(row.first_response_due_at)}</time></p>}{row.escalation_at&&<p>{t('escalation')}: <time dateTime={row.escalation_at}>{date(row.escalation_at)}</time></p>}</>;
}

function FollowUpForm({draft,pending,edit,submit}:{draft:ReturnType<FollowUpDrafts['read']>;pending:boolean;edit:(field:'reason'|'next_action',value:string)=>void;submit:()=>void}) {
  const {t}=useCopy();
  return <form className="ops-form" onSubmit={event=>{event.preventDefault();submit();}}><fieldset className="ops-form-fields" disabled={pending}><Textarea label={t('nextAction')} required readOnly={!!draft.submitted} value={draft.next_action} onValueChange={value=>edit('next_action',value)}/><Textarea label={t('followUpReason')} required readOnly={!!draft.submitted} value={draft.reason} onValueChange={value=>edit('reason',value)}/><Button type="submit" variant="outline">{t(draft.submitted?'retry':'followUp')}</Button></fieldset></form>;
}

export function ReleaseRecovery({submissions,pending,retry}:{submissions:Submissions;pending:boolean;retry:(id:string,submission:NonNullable<ReturnType<Submissions['get']>>)=>void}) {
  const {t}=useCopy();
  const releases=submissions.releases();
  if(!releases.length)return null;
  return <Card><h2>{t('pendingReleases')}</h2><p>{t('pendingReleasesBody')}</p><ul className="ops-records">{releases.map(({id,submission})=><li key={submission.operationId}><BidiReference>{id}</BidiReference><BidiReference>{submission.operationId}</BidiReference><Button type="button" variant="outline" disabled={pending} onClick={()=>retry(id,submission)}>{t('retryRelease')}</Button></li>)}</ul></Card>;
}
