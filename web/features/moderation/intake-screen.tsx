'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { FormSelect } from '../business/form-select';
import businessEn from '../business/en.json';
import businessAr from '../business/ar.json';
import { normalizeDigits } from '@beirut-time/i18n';
import { formatDateTime, formatNumber } from '@beirut-time/ui/foundation';
import { businessNamesRead } from '../authorized-work/read';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import { jobLabel, useIntakeJobs } from './intake-jobs';
import { businessLabel } from '@/shell/business-name';
import { Button, Card, Checkbox, Input, State, StatusBadge, Textarea } from '@beirut-time/ui';
import { operationsRequest, mutation, type IntakeBody, type IntakeDetail, type IntakeSummary } from './api';
import { CommandState, FeatureFrame, LoadState, useCommand, useCopy, useResource } from './common';
import EvidencePanel from './evidence-panel';
import { currencyChoice, intakeSelection, organizationChoice, saveCurrencyChoice, saveIntakeSelection, saveOrganizationChoice } from './drafts';

const initial:IntakeBody={order_id:'',custody_receipt_id:null,serial:'',reference:'',movement:'',received_condition:'',accessories:'',reported_issue:'',assessed_issue:'',diagnostic_opening_permission:false,no_polish_acknowledged:false,fee_acknowledged:false,fee_minor:0,currency:'USD'};
const textFields=['serial','reference','movement','received_condition','accessories','reported_issue','assessed_issue'] as const;
const checkFields=['diagnostic_opening_permission','no_polish_acknowledged','fee_acknowledged'] as const;
const businessCopy=(locale:string)=>locale==='ar'?businessAr:businessEn;

export default function IntakeScreen({token,organizations,writers=[]}:{token:string;organizations:string[];writers?:string[]}) {
  const {t,locale}=useCopy();
  const [organizationId,setOrganizationId]=useState(()=>organizationChoice(token,organizations));
  useEffect(()=>saveOrganizationChoice(token,organizationId),[token,organizationId]);
  const names=usePageRead(organizations.length?businessNamesRead(organizations.join(',')):null).data;
  // Workshop intake belongs to the teams of onboarded brands and dealers; anyone else is told the site has no business sign-up.
  if(!organizations.length){const copy=businessCopy(locale);return <FeatureFrame title="intake" intro="intakeIntro"><State title={copy.intakeMembersOnly} body={copy.intakeMembersOnlyBody}><p>{copy.joinAsk}</p></State></FeatureFrame>;}
  return <FeatureFrame title="intake" intro="intakeIntro"><Card><label className="ops-form">{t('organization')}<FormSelect value={organizationId} onChange={event=>setOrganizationId(event.target.value)}><option value="">{t('chooseOrganization')}</option>{organizations.map((id,index)=><option key={id} value={id}>{names?.[id]?businessLabel(names[id],locale):`${t('organization')} ${formatNumber(index+1,locale)}`}</option>)}</FormSelect></label></Card>{organizationId?<OrganizationIntake key={organizationId} token={token} organizationId={organizationId} writes={writers.includes(organizationId)}/>:<Card><p>{t('chooseOrganization')}</p></Card>}</FeatureFrame>;
}

function OrganizationIntake({token,organizationId,writes}:{token:string;organizationId:string;writes:boolean}) {
  const {t,locale}=useCopy(),copy=businessCopy(locale);
  const query='?organization_id='+encodeURIComponent(organizationId);
  const [offset,setOffset]=useState(0);
  const records=useResource<{items:IntakeSummary[];next_offset:number|null}>(token,'service-operations','intake/records'+query+'&offset='+offset);
  const [selected,setSelected]=useState<string|null>(()=>intakeSelection(token,organizationId));
  useEffect(()=>saveIntakeSelection(token,organizationId,selected),[token,organizationId,selected]);
  const [sequence,setSequence]=useState(0);
  const [recorded,setRecorded]=useState(false);
  const jobs=useIntakeJobs(token,query);
  const unread=records.error instanceof ApiError&&records.error.status===403;
  // A business without a published service profile, or a member without the permission, gets one answer and no form.
  if(unread&&!writes)return <Card><State title={t('intakeNotSetUp')} body={t('intakeNotSetUpBody')}/></Card>;
  // Working jobs allows recording an intake; reading the saved ones is a separate permission, so none is opened.
  if(unread)return <><p className="ops-policy">{t('noPass')}</p><div className="ops-stack"><p className="ops-muted">{t('intakeRecordsHidden')}</p>
    <p className="ops-status" role="status">{recorded?t('saved'):''}</p>
    <IntakeEditor key={`new:${sequence}`} token={token} query={query} id={null} jobs={jobs} onSave={()=>{setRecorded(true);setSequence(value=>value+1);}}/></div></>;
  const named=(record:IntakeSummary)=>{const job=jobs.items.find(row=>row.id===record.order_id);
    return job?jobLabel(job,locale,t):record.created_at?`${t('intakeFrom')} ${formatDateTime(record.created_at,locale)}`:t('intake');};
  return <><p className="ops-policy">{t('noPass')}</p><div className="ops-columns"><div className="ops-stack"><Card><div className="ops-card-heading"><h2>{copy.intakeList}</h2><Button type="button" variant="outline" onClick={records.refresh}>{t('refresh')}</Button></div><Button type="button" onClick={()=>{setSelected(null);setSequence(v=>v+1);}}>{t('newIntake')}</Button><LoadState loading={records.loading} error={records.error} refresh={records.refresh}/>{offset===0&&!records.loading&&!records.error&&records.data?.items.length===0&&<State title={copy.intakeEmpty} body={copy.intakeEmptyBody}/>}<ul className="ops-records">{records.data?.items.map(record=><li key={record.id}><div><p><strong><bdi>{named(record)}</bdi></strong></p><p><StatusBadge>{t(record.state)}</StatusBadge> · {t('revision')} {record.revision}</p></div><Button type="button" variant="outline" aria-pressed={selected===record.id} onClick={()=>{setSelected(record.id);setSequence(value=>value+1);records.refresh();}}>{t('open')}</Button></li>)}</ul><div className="ops-actions">{offset>0&&<Button type="button" variant="outline" onClick={()=>setOffset(value=>Math.max(0,value-50))}>{t('previousPage')}</Button>}{records.data?.next_offset!=null&&records.data.next_offset<=10000&&<Button type="button" variant="outline" onClick={()=>setOffset(records.data!.next_offset!)}>{t('nextPage')}</Button>}</div></Card></div>
  <IntakeEditor key={`${selected??'new'}:${sequence}`} token={token} query={query} id={selected} jobs={jobs} onSave={id=>{setSelected(id);setOffset(0);records.refresh();}}/></div></>;
}

type Jobs=ReturnType<typeof useIntakeJobs>;

function IntakeEditor({token,id,query,jobs,onSave}:{token:string;id:string|null;query:string;jobs:Jobs;onSave:(id:string)=>void}) {
  const {t}=useCopy();
  const resource=useResource<IntakeDetail>(token,'service-operations',(id?`intake/records/${id}`:'intake/records')+query,id!==null);
  const data=id?resource.data:undefined;
  const refresh=()=>{resource.refresh();if(id)onSave(id);};
  return <div className="ops-stack">{id&&<div className="ops-toolbar"><Button type="button" variant="outline" disabled={resource.loading} onClick={refresh}>{t('refresh')}</Button></div>}
    {id&&(resource.loading||resource.error)?<LoadState loading={resource.loading} error={resource.error} refresh={refresh}/>:<IntakeForm key={`${id??'new'}:${data?.revision??0}`} token={token} query={query} id={id} data={data} jobs={jobs} onSave={savedId=>{if(id)resource.refresh();onSave(savedId);}}/>}
    {id&&data&&<EvidencePanel token={token} id={id} revision={data.revision} query={query} onChange={refresh}/>}</div>;
}

function IntakeForm({token,id,data,query,jobs,onSave}:{token:string;id:string|null;data?:IntakeDetail;query:string;jobs:Jobs;onSave:(id:string)=>void}) {
  const {t,locale}=useCopy();
  const [form,setForm]=useState<IntakeBody>(data?{...data.private_record,order_id:data.order_id,custody_receipt_id:data.custody_receipt_id}:{...initial,currency:currencyChoice(token)});
  const [fee,setFee]=useState(String(data?.private_record.fee_minor??0));
  const currency=form.currency;
  useEffect(()=>saveCurrencyChoice(token,currency),[token,currency]);
  const command=useCommand();
  async function save(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!form.order_id)return;
    const normalized=normalizeDigits(fee);
    if(!/^\d{1,12}$/.test(normalized))return;
    const body={...form,fee_minor:Number(normalized)};
    const result=await command.invoke((id??'new')+':'+(data?.revision??0)+JSON.stringify(body),(key,signal)=>operationsRequest<{id:string}>(token,'service-operations',(id?`intake/records/${id}`:'intake/records')+query,mutation(id?'PUT':'POST',key,body,data?.revision,signal)));
    if(result) onSave(result.id);
  }
  const job=jobs.items.find(row=>row.id===form.order_id);
  // Another page of jobs does not carry a new record's choice with it.
  const turn=(go:()=>void)=>()=>{if(!id)setForm({...form,order_id:'',custody_receipt_id:null});go();};
  // The arrival is the one Orders recorded for this job; nobody types its reference.
  const arrival=data?.custody_receipt_id??job?.custody_receipt_id??null;
  // A lapsed job takes no new intake.
  const open=jobs.items.filter(row=>row.payment_state!=='expired'&&row.payment_state!=='expired_review');
  return <Card className="pg-detail-arrive"><h2>{t(id?'intake':'newIntake')}</h2>{data&&<><p className="ops-muted">{t('revision')} {formatNumber(data.revision,locale)}</p><StatusBadge>{t(data.state)}</StatusBadge><p>{t(data.diagnosis_allowed?'diagnosisAllowed':'diagnosisNotAllowed')}</p>{data.state==='received'&&data.custody_verification!=='current'&&<p className="ops-policy">{t('custodyNotCurrent')}</p>}</>}
    <form className="ops-form" onSubmit={save} autoComplete="off" aria-busy={command.pending}><fieldset className="ops-form-fields" disabled={command.pending}>{id?<p>{t('order_id')}: <bdi>{job?jobLabel(job,locale,t):jobs.loading?'…':t('intakeJobOlder')}</bdi></p>
    :<><label>{t('order_id')}<FormSelect value={form.order_id} onChange={e=>setForm({...form,order_id:e.target.value,custody_receipt_id:jobs.items.find(row=>row.id===e.target.value)?.custody_receipt_id??null})}><option value="">{t('intakeChooseJob')}</option>{open.map(row=><option key={row.id} value={row.id}>{jobLabel(row,locale,t)}</option>)}</FormSelect></label>
      <LoadState loading={jobs.loading} error={jobs.error} refresh={jobs.refresh}/>{!jobs.loading&&!jobs.error&&!open.length&&<p className="ops-muted">{t('intakeNoJobs')}</p>}</>}
    {(jobs.older||jobs.newer)&&<div className="ops-actions">{jobs.newer&&<Button chonk type="button" variant="outline" onClick={turn(jobs.newer)}>{t('intakeNewerJobs')}</Button>}{jobs.older&&<Button chonk type="button" variant="outline" onClick={turn(jobs.older)}>{t('intakeOlderJobs')}</Button>}</div>}
    {data?.custody_receipt_id?<p>{t('intakeArrivalLinked')}</p>:arrival?<Checkbox checked={form.custody_receipt_id===arrival} onChange={e=>setForm({...form,custody_receipt_id:e.target.checked?arrival:null})}>{t('custody_receipt_id')}</Checkbox>:form.order_id&&<p><Link href={`/${locale}/business/work${query}&job=${encodeURIComponent(form.order_id)}`}>{t('intakeRecordArrival')}</Link></p>}
    <p className="ops-muted">{t('custodyHint')}</p>
    <div className="ops-field-grid">{textFields.map(field=><label key={field}>{t(field)}{['serial','reference','movement'].includes(field)?<Input required dir={field==='movement'?undefined:'ltr'} maxLength={160} value={form[field]} onChange={e=>setForm({...form,[field]:e.target.value})}/>:<Textarea required={['received_condition','reported_issue'].includes(field)} maxLength={2000} rows={3} value={form[field]} onChange={e=>setForm({...form,[field]:e.target.value})}/>}</label>)}</div>
    <fieldset className="ops-checks">{checkFields.map(field=><Checkbox key={field} checked={form[field]} onChange={e=>setForm({...form,[field]:e.target.checked})}>{t(field)}</Checkbox>)}</fieldset>
    <div className="ops-field-grid"><label>{t('fee_minor')}<Input required inputMode="numeric" pattern="[0-9٠-٩۰-۹]{1,12}" value={fee} onChange={e=>setFee(e.target.value)}/></label><label>{t('currency')}<FormSelect dir="ltr" value={form.currency} onChange={e=>setForm({...form,currency:e.target.value as 'USD'|'LBP'})}><option value="USD">USD</option><option value="LBP">LBP</option></FormSelect></label></div><p className="ops-muted">{t('feeHint')}</p><Button chonk type="submit" disabled={command.pending||!form.order_id}>{t('saveIntake')}</Button><CommandState pending={command.pending} error={command.error} saved={command.saved}/></fieldset></form></Card>;
}
