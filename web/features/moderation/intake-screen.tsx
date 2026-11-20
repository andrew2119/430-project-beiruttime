'use client';
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '@/lib/api/client';
import { OperationSelect } from './select';
import { parseDollars, showDollars } from './money';
import { BidiReference } from '@beirut-time/ui';
import { Button, Card, Checkbox, Input, StatusBadge, State, Textarea } from '@beirut-time/ui/foundation';
import { type IntakeBody, type IntakeDetail, type IntakeSummary } from './api';
import { CommandState, FeatureFrame, LoadState, useCommand, useCopy, useResource } from './common';
import { Submissions, intakeRevisionChanged } from './submissions';
import EvidencePanel, { EvidenceRecovery } from './evidence-panel';
import { intakeSelection, organizationChoice, saveIntakeSelection, saveOrganizationChoice } from './drafts';

const initial:IntakeBody={order_id:'',custody_receipt_id:null,serial:'',reference:'',movement:'',received_condition:'',accessories:'',reported_issue:'',assessed_issue:'',diagnostic_opening_permission:false,no_polish_acknowledged:false,fee_acknowledged:false,fee_minor:0,currency:'USD'};
const textFields=['serial','reference','movement','received_condition','accessories','reported_issue','assessed_issue'] as const;
const checkFields=['diagnostic_opening_permission','no_polish_acknowledged','fee_acknowledged'] as const;

export default function IntakeScreen(props:{token:string;organizations:string[]}) {
  return <ScopedIntakeScreen key={props.token} token={props.token} organizations={props.organizations}/>;
}

function ScopedIntakeScreen({token,organizations}:{token:string;organizations:string[]}) {
  const {t}=useCopy();
  const [submissions]=useState(()=>new Submissions());
  const [,refreshRecovery]=useState(0);
  const [recoveryDenial,setRecoveryDenial]=useState<unknown>();
  const recoveryDenied=useCallback((error:unknown)=>setRecoveryDenial(error),[]);
  const uploadChanged=useCallback(()=>refreshRecovery(value=>value+1),[]);
  const [organizationId,setOrganizationId]=useState(()=>organizationChoice(token,organizations));
  useEffect(()=>saveOrganizationChoice(token,organizationId),[token,organizationId]);
  if(recoveryDenial)return <FeatureFrame title="intake" intro="intakeIntro"><LoadState loading={false} error={recoveryDenial} refresh={()=>setRecoveryDenial(undefined)}/></FeatureFrame>;
  return <FeatureFrame title="intake" intro="intakeIntro"><EvidenceRecovery token={token} submissions={submissions} onChange={uploadChanged} onAccessDenied={recoveryDenied}/><Card><OperationSelect label={t('organization')} value={organizationId} onValueChange={setOrganizationId} options={[{value:'',label:t('chooseOrganization')},...organizations.map(id=>({value:id,label:id}))]}/></Card>{organizationId?<OrganizationIntake key={organizationId} token={token} organizationId={organizationId} submissions={submissions} onUploadChange={uploadChanged}/>:<Card><p>{t('chooseOrganization')}</p></Card>}</FeatureFrame>;
}

export function OrganizationIntake({token,organizationId,submissions,onUploadChange}:{token:string;organizationId:string;submissions:Submissions;onUploadChange:()=>void}) {
  const {t}=useCopy();
  const query='?organization_id='+encodeURIComponent(organizationId);
  const [offset,setOffset]=useState(0);
  const records=useResource<{items:IntakeSummary[];next_offset:number|null}>(token,'service-operations','intake/records'+query+'&offset='+offset);
  useEffect(()=>{
    if(records.error instanceof ApiError && [401,403].includes(records.error.status)) {
      if(submissions.clearPrivateIntake())onUploadChange();
    }
  },[records.error,submissions,onUploadChange]);
  const [selected,setSelected]=useState<string|null>(()=>intakeSelection(token,organizationId));
  useEffect(()=>saveIntakeSelection(token,organizationId,selected),[token,organizationId,selected]);
  if(records.error instanceof ApiError && [401,403].includes(records.error.status))return <LoadState loading={false} error={records.error} refresh={records.refresh}/>;
  return <><p className="ops-policy">{t('noPass')}</p><div className="ops-columns"><div className="ops-stack"><Card><div className="ops-card-heading"><h2>{t('queue')}</h2><Button type="button" variant="outline" onClick={records.refresh}>{t('refresh')}</Button></div><Button type="button" onClick={()=>{setSelected(null);}}>{t('newIntake')}</Button><LoadState loading={records.loading} error={records.error} empty={records.data?.items.length===0} refresh={records.refresh}/><ul className="ops-records">{records.data?.items.map(record=><li key={record.id}><div><BidiReference>{record.order_id}</BidiReference><p><StatusBadge>{t(record.state)}</StatusBadge> · {t('revision')} {record.revision}</p></div><Button type="button" variant="outline" onClick={()=>{setSelected(record.id);records.refresh();}}>{t('open')}</Button></li>)}</ul><div className="ops-actions">{offset>0&&<Button type="button" variant="outline" onClick={()=>setOffset(value=>Math.max(0,value-50))}>{t('previousPage')}</Button>}{records.data?.next_offset!=null&&records.data.next_offset<=10000&&<Button type="button" variant="outline" onClick={()=>setOffset(records.data!.next_offset!)}>{t('nextPage')}</Button>}</div></Card></div>
  <IntakeEditor key={selected??'new'} token={token} query={query} submissions={submissions} onUploadChange={onUploadChange} id={selected} onSave={id=>{setSelected(id);setOffset(0);records.refresh();}}/></div></>;
}

export function IntakeEditor({token,id,query,onSave,submissions,onUploadChange}:{onUploadChange?:()=>void;submissions:Submissions;token:string;id:string|null;query:string;onSave:(id:string)=>void}) {
  return <ScopedIntakeEditor key={`${token}:${query}:${id??'new'}`} token={token} id={id} query={query} onSave={onSave} submissions={submissions} onUploadChange={onUploadChange}/>;
}

function ScopedIntakeEditor({token,id,query,onSave,submissions,onUploadChange}:{onUploadChange?:()=>void;submissions:Submissions;token:string;id:string|null;query:string;onSave:(id:string)=>void}) {
  const {t}=useCopy();
  const resource=useResource<IntakeDetail>(token,'service-operations',(id?`intake/records/${id}`:'intake/records')+query,id!==null);
  const command=useCommand();
  const [retained,setRetained]=useState(resource.data);
  const [evidenceDenial,setEvidenceDenial]=useState<unknown>();
  const evidenceDenied=useCallback((error:unknown)=>setEvidenceDenial(error),[]);
  const accessError=[resource.error,command.error,evidenceDenial].find(error=>error instanceof ApiError && [401,403].includes(error.status));
  const denied=!!accessError;
  useEffect(()=>{
    if(denied) {
      if(submissions.clearPrivateIntake())onUploadChange?.();
    }
  },[denied,submissions,onUploadChange]);
  const current=denied?undefined:resource.data??retained;
  if(current!==retained)setRetained(current);
  const data=id?current:undefined;
  const blocked=!!id&&(resource.loading||!!resource.error||!resource.data);
  const refresh=()=>{resource.refresh();if(id)onSave(id);};
  if(denied)return <LoadState loading={false} error={accessError} refresh={resource.refresh}/>;
  return <div className="ops-stack">{id&&<div className="ops-toolbar"><Button type="button" variant="outline" disabled={resource.loading} onClick={refresh}>{t('refresh')}</Button></div>}
    {id&&<LoadState loading={resource.loading} error={resource.error} refresh={refresh}/>}
    <fieldset className="ops-form-fields" disabled={blocked} hidden={!!resource.error}>{(!id||data)&&<IntakeForm command={command} token={token} query={query} submissions={submissions} id={id} data={data} onSave={savedId=>{if(id)resource.refresh();onSave(savedId);}}/>}
    {id&&data&&data.private_record.currency==='USD'&&<EvidencePanel onAccessDenied={evidenceDenied} token={token} id={id} revision={data.revision} query={query} submissions={submissions} onChange={()=>{onUploadChange?.();refresh();}}/>}</fieldset></div>;
}

function IntakeForm({token,id,data,query,onSave,submissions,command}:{command:ReturnType<typeof useCommand>;submissions:Submissions;token:string;id:string|null;data?:IntakeDetail;query:string;onSave:(id:string)=>void}) {
  const {t,locale}=useCopy();
  const name=`intake:${query}:${id??'new'}`;
  const retained=submissions.get(name);
  const [form,setForm]=useState<IntakeBody>(retained?retained.body as IntakeBody:data?{...data.private_record,order_id:data.order_id,custody_receipt_id:data.custody_receipt_id}:{...initial});
  const [sourceRevision,setSourceRevision]=useState(retained?.revision??data?.revision);
  const revisionChanged=intakeRevisionChanged(sourceRevision,data?.revision);
  const [fee,setFee]=useState(showDollars(form.fee_minor));
  const [invalidAmount,setInvalidAmount]=useState(false);
  async function save(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(revisionChanged&&!submissions.has(name))return;
    const amount=parseDollars(fee);
    if(amount===null){setInvalidAmount(true);return;}
    setInvalidAmount(false);
    const body={...form,currency:'USD',fee_minor:amount};
    const submitted=submissions.prepare(name,(id?`intake/records/${id}`:'intake/records')+query,body,sourceRevision);
    const result=await command.invoke(submitted.operationId,(_key,signal)=>submissions.send<{id:string}>(name,submitted,token,signal,'service-operations',id?'PUT':'POST'));
    if(result) onSave(result.id);
  }
  if(data&&data.private_record.currency!=='USD')return <Card><p>{t('legacyCurrency')}</p><p>{t('noPass')}</p></Card>;
  return <Card><h2>{t(id?'intake':'newIntake')}</h2>{data&&<><BidiReference>{data.id}</BidiReference><p className="ops-muted">{t('revision')} {new Intl.NumberFormat(locale).format(data.revision)}</p><StatusBadge>{t(data.state)}</StatusBadge><p>{t(data.diagnosis_allowed?'diagnosisAllowed':'diagnosisNotAllowed')}</p>{data.state==='received'&&data.custody_verification!=='current'&&<p className="ops-policy">{t('custodyNotCurrent')}</p>}</>}
    {revisionChanged&&!submissions.has(name)&&<State kind="error" title={t('stale')} body={t('intakeReconcile')}><Button type="button" variant="outline" onClick={()=>{if(!data)return;setForm({...data.private_record,order_id:data.order_id,custody_receipt_id:data.custody_receipt_id});setFee(showDollars(data.private_record.fee_minor));setSourceRevision(data.revision);}}>{t('intakeReload')}</Button></State>}
    <form className="ops-form" onSubmit={save} autoComplete="off" aria-busy={command.pending}><fieldset className="ops-form-fields" disabled={command.pending}><fieldset className="ops-form-fields" disabled={submissions.has(name)}><Input label={t('order_id')} required readOnly={!!id} value={form.order_id} onValueChange={value=>setForm({...form,order_id:value})}/><Input label={t('custody_receipt_id')} readOnly={!!data?.custody_receipt_id} value={form.custody_receipt_id??''} onValueChange={value=>setForm({...form,custody_receipt_id:value||null})}/><p className="ops-muted">{t('custodyHint')}</p>
    <div className="ops-field-grid">{textFields.map(field=>['serial','reference','movement'].includes(field)?<Input key={field} label={t(field)} required value={form[field]} onValueChange={value=>setForm({...form,[field]:value})}/>:<Textarea key={field} label={t(field)} required={['received_condition','reported_issue'].includes(field)} rows={3} value={form[field]} onValueChange={value=>setForm({...form,[field]:value})}/>)}</div>
    <fieldset className="ops-checks">{checkFields.map(field=><Checkbox key={field} label={t(field)} checked={form[field]} onCheckedChange={checked=>setForm({...form,[field]:checked})}/>)}</fieldset>
    <div className="ops-field-grid"><Input label={t('fee_minor')} required inputMode="decimal" value={fee} onValueChange={value=>{setFee(value);setInvalidAmount(false);}}/><p>{t('currency')}: USD</p></div><p className="ops-muted">{t('feeHint')}</p>{invalidAmount&&<State kind="error" title={t('correctionNeeded')} body={t('feeHint')}/>}</fieldset><Button type="submit" disabled={command.pending||(revisionChanged&&!submissions.has(name))}>{t(submissions.has(name)?'retry':'saveIntake')}</Button><CommandState pending={command.pending} error={command.error} saved={command.saved}/></fieldset></form></Card>;
}
