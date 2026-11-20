'use client';
import { useEffect, useState } from 'react';
import { Button, ButtonLink, Card, Checkbox, Input, Select, State, Textarea, formatNumber } from '@beirut-time/ui/foundation';
import { PageFrame, PageHeader, PageBody, PageLoading } from '@/shell/foundation/page';
import { refreshSession, signInHref, useSession } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import { dollars } from '../dollars';
import type { IntakeCommandV1 } from '@contracts/contracts-service/intake/v1';
import { Recovery, useCopy, useWrite } from '../common';
import EvidencePanel from './evidence';
import { detailRead, intakeRead, type Detail } from './reads';

export default function IntakeBoundary() {
  const session=useSession();const {t,locale}=useCopy();
  const [error,setError]=useState<unknown>();const [ready,setReady]=useState(false);
  const restore=()=>{setReady(false);setError(undefined);refreshSession().then(()=>setReady(true),e=>{setReady(true);setError(e);});};
  useEffect(()=>{refreshSession().then(()=>setReady(true),e=>{setReady(true);setError(e);});},[]);
  if(session)return <Intake key={session.access_fingerprint} scope={session.access_fingerprint} organizations={session.principal.organizations}/>;
  return <PageFrame><PageHeader title={t('intake')}/><PageBody>{!ready?<PageLoading label={t('loading')}/>:error?<Recovery error={error} retry={restore}/>:<State title={t('signIn')} body={t('signInBody')}><ButtonLink href={signInHref('/business-intake',locale)}>{t('account')}</ButtonLink></State>}</PageBody></PageFrame>;
}
function Intake({scope,organizations}:{scope:string;organizations:string[]}) {
  const {t}=useCopy();const [organization,setOrganization]=useState('');const [accessError,setAccessError]=useState<unknown>();
  const messages={placeholder:t('chooseOrganization'),filter:t('organization'),emptyTitle:t('empty'),emptyBody:t('emptyBody'),close:t('close'),loading:t('loading'),errorTitle:t('unavailable'),errorBody:t('unavailableBody'),retry:t('retry')};
  return <PageFrame><PageHeader title={t('intake')} lead={t('scopePolicy')}/><PageBody><Select label={t('organization')} value={organization} onValueChange={setOrganization} options={organizations.map(id=>({value:id,label:id}))} messages={messages}/>{accessError?<Recovery error={accessError} retry={()=>{setOrganization('');setAccessError(undefined);}}/>:organization?<Records key={organization} scope={scope} organization={organization} onDenied={setAccessError}/>:<State title={t('chooseOrganization')} body={t('readFirst')}/>}</PageBody></PageFrame>;
}
function Records({scope,organization,onDenied}:{scope:string;organization:string;onDenied:(error:unknown)=>void}) {
  const {t,locale}=useCopy();const [offset,setOffset]=useState(0);const [id,setId]=useState('');
  const rows=usePageRead(intakeRead(scope,organization,offset));
  useEffect(()=>{if(rows.error instanceof ApiError&&[401,403].includes(rows.error.status))onDenied(rows.error);},[rows.error,onDenied]);
  const denied=rows.error instanceof ApiError&&[401,403].includes(rows.error.status);
  return <><Card><h2>{t('queue')}</h2><Button onClick={()=>setId('')}>{t('newRecord')}</Button><Button onClick={()=>void rows.refetch()}>{t('refresh')}</Button>
    {rows.isPending&&(rows.data?<p role="status">{t('loading')}</p>:<PageLoading label={t('loading')}/>)}{!!rows.error&&<Recovery error={rows.error} retry={()=>void rows.refetch()}/>} {rows.data&&!denied&&<><p>{t('total')}: {formatNumber(rows.data!.total,locale)}</p>{rows.data!.items.length===0&&<State title={t('empty')} body={t('emptyBody')}/>}<ul>{rows.data!.items.map(row=><li key={row.id}><p><bdi>{row.order_id}</bdi> · {t(row.state)}</p><Button onClick={()=>setId(row.id)}>{t('open')}</Button></li>)}</ul><Button disabled={offset===0} onClick={()=>setOffset(n=>Math.max(0,n-50))}>{t('previousPage')}</Button><Button disabled={rows.data!.next_offset===null} onClick={()=>setOffset(rows.data!.next_offset!)}>{t('nextPage')}</Button></>}
    </Card><Editor onDenied={onDenied} key={id||'new'} scope={scope} organization={organization} id={id} saved={value=>{setId(value);void rows.refetch();}}/></>;
}
function Editor({scope,organization,id,saved,onDenied}:{scope:string;organization:string;id:string;onDenied:(error:unknown)=>void;saved:(id:string)=>void}) {
  const {t}=useCopy();const read=usePageRead(id?detailRead(scope,organization,id):null);
  useEffect(()=>{if(read.error instanceof ApiError&&[401,403].includes(read.error.status))onDenied(read.error);},[read.error,onDenied]);
  if(read.error instanceof ApiError&&[401,403].includes(read.error.status))return <Recovery error={read.error} retry={()=>void read.refetch()}/>;
  if(id&&!read.data&&read.isPending)return <PageLoading label={t('loading')}/>;
  if(id&&!read.data&&read.error)return <Recovery error={read.error} retry={()=>void read.refetch()}/>;
  return <>{id&&<Button onClick={()=>void read.refetch()}>{t('refresh')}</Button>}{id&&read.error&&<Recovery error={read.error} retry={()=>void read.refetch()}/>}<IntakeForm onDenied={onDenied} scope={scope} organization={organization} data={id?read.data:undefined} saved={value=>{if(id)read.refetch();saved(value);}}/>{id&&read.data&&<EvidencePanel onDenied={onDenied} scope={scope} organization={organization} id={id} revision={read.data.revision} readOnly={read.data.private_record.currency!=='USD'} changed={()=>void read.refetch()}/>}</>;
}
const fields=['serial','reference','movement','received_condition','accessories','reported_issue','assessed_issue'] as const;
const checks=['diagnostic_opening_permission','no_polish_acknowledged','fee_acknowledged'] as const;

function IntakeForm({scope,organization,data,saved,onDenied}:{scope:string;organization:string;data?:Detail;onDenied:(error:unknown)=>void;saved:(id:string)=>void}) {
  const {t}=useCopy();const command=useWrite(scope,onDenied);
  const [draftRevision,setDraftRevision]=useState(data?.revision);
  const legacy=data?.private_record.currency!==undefined&&data.private_record.currency!=='USD';
  const [form,setForm]=useState<IntakeCommandV1>(()=>data?{...data.private_record,order_id:data.order_id,custody_receipt_id:data.custody_receipt_id}:{order_id:'',custody_receipt_id:null,serial:'',reference:'',movement:'',received_condition:'',accessories:'',reported_issue:'',assessed_issue:'',diagnostic_opening_permission:false,no_polish_acknowledged:false,fee_acknowledged:false,fee_minor:0,currency:'USD'});
  const [fee,setFee]=useState(((data?.private_record.fee_minor??0)/100).toFixed(2));const [invalid,setInvalid]=useState(false);
  async function save() {if(legacy)return;const cents=dollars(fee);if(cents===null){setInvalid(true);return;}const result=await command.save<{id:string;revision:number}>((data?`intake/records/${data.id}`:'intake/records')+'?organization_id='+encodeURIComponent(organization),{...form,fee_minor:cents,currency:'USD'},draftRevision);if(result){setDraftRevision(result.revision);saved(result.id);}}
  if(legacy)return <Card><State title={t('unavailable')} body={t('legacyCurrency')}/><dl>{fields.map(field=><div key={field}><dt>{t(field)}</dt><dd>{form[field]}</dd></div>)}</dl><p><bdi>{form.currency}</bdi></p></Card>;
  return <Card><h2>{t(data?'intake':'newRecord')}</h2>{legacy&&<State title={t('unavailable')} body={t('legacyCurrency')}/>}{data&&<p>{t(data.state)} · {t(data.diagnosis_allowed?'diagnosisAllowed':'diagnosisNotAllowed')}</p>}{data&&data.revision!==draftRevision&&<section><p>{t('reviewRevision')}</p><dl>{fields.map(field=><div key={field}><dt>{t(field)}</dt><dd>{data.private_record[field]}</dd></div>)}</dl><p>{t('feeDollars')}: {data.private_record.fee_minor/100}</p><Button disabled={command.locked} onClick={()=>setDraftRevision(data.revision)}>{t('keepDraft')}</Button></section>}<form autoComplete="off" onSubmit={e=>{e.preventDefault();void save();}}><fieldset disabled={command.locked||legacy}>
    <Input label={t('order_id')} required readOnly={!!data} value={form.order_id} onValueChange={order_id=>setForm({...form,order_id})}/>
    <Input label={t('custody_receipt_id')} readOnly={!!data?.custody_receipt_id} value={form.custody_receipt_id??''} onValueChange={value=>setForm({...form,custody_receipt_id:value||null})}/><p>{t('custodyHint')}</p>
    {fields.map(field=><Textarea key={field} label={t(field)} required={['serial','reference','movement','received_condition','reported_issue'].includes(field)} value={form[field]} onValueChange={value=>setForm({...form,[field]:value})}/>)}
    {checks.map(field=><Checkbox key={field} label={t(field)} checked={form[field]} onCheckedChange={value=>setForm({...form,[field]:value})}/>)}
    <Input label={t('feeDollars')} inputMode="decimal" value={fee} onValueChange={setFee} error={invalid?t('feeError'):undefined}/>
    <Button type="submit">{t('saveIntake')}</Button></fieldset></form>{!!command.error&&<Recovery error={command.error} retry={()=>void save()}/>}<p role="status">{command.pending?t('pending'):command.saved?t('saved'):command.reference?t('retrySame'):''}</p>{command.reference&&<bdi>{command.reference}</bdi>}</Card>;
}
