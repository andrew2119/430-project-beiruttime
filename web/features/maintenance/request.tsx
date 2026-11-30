'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, ButtonLink, Card, Checkbox, Input, Label, Textarea, Select, Segmented, State, formatNumber } from '@beirut-time/ui/foundation';
import { PageFrame, PageHeader, PageBody, PageLoading } from '@/shell/foundation/page';
import { ApiError } from '@/lib/api/client';
import { useSession, useSessionState, refreshSession, signInHref } from '@/features/identity/session';
import { definePageRead } from '@/lib/page-speed/definition';
import type { MaintenanceContextV1, MaintenanceResultV1 } from '@contracts/contracts-service/maintenance/v1';
import { usePageRead } from '@/lib/page-speed/read';
import { call, Recovery, useCopy } from './common';
import { ContextReviewRequired, Submission, validPhotos } from './submission';
const contextRead=definePageRead({key:(scope:string,id:string)=>['maintenance-context',scope,id],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,id:string)=>call<MaintenanceContextV1>(scope,`maintenance/context/${encodeURIComponent(id)}`,{signal})});
function encoded(file:File):Promise<string> {return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>typeof reader.result==='string'?resolve(reader.result.split(',')[1]):reject(new Error('invalid_file'));reader.onerror=()=>reject(new Error('invalid_file'));reader.readAsDataURL(file);});}
export default function MaintenanceRequest() {
  const session=useSession();const status=useSessionState();const {t,locale}=useCopy();
  const [restoreError,setRestoreError]=useState<unknown>();
  const restore=()=>{setRestoreError(undefined);void refreshSession().catch(setRestoreError);};
  return <PageFrame><PageHeader title={t('maintenanceTitle')} lead={t('scopePolicy')}/><PageBody>{session?<WatchRequest key={session.access_fingerprint} scope={session.access_fingerprint}/>:status==='restoring'?<PageLoading label={t('loading')}/>:status==='unavailable'?<Recovery error={restoreError} retry={restore}/>:<State title={t('signIn')} body={t('signInBody')}><ButtonLink href={signInHref('/care/maintenance',locale)}>{t('account')}</ButtonLink></State>}</PageBody></PageFrame>;
}
function WatchRequest({scope}:{scope:string}) {
  const {t}=useCopy();const [watch,setWatch]=useState('');const [opened,setOpened]=useState('');
  const [accessError,setAccessError]=useState<unknown>();
  const read=usePageRead(opened&&!accessError?contextRead(scope,opened):null);
  function denied(error:unknown) {setOpened('');setWatch('');setAccessError(error);}
  return <><Card><form onSubmit={event=>{event.preventDefault();setAccessError(undefined);if(watch===opened)read.refetch();else setOpened(watch);}}><Input label={t('watch')} value={watch} onValueChange={setWatch} required/><Button type="submit">{t('open')}</Button></form></Card>{!!accessError&&<Recovery error={accessError} retry={()=>setAccessError(undefined)}/>} {opened&&(<>{read.isPending&&<p role="status">{t('loading')}</p>}{!!read.error&&<Recovery error={read.error} retry={read.refetch}/>} {read.data&&!(read.error instanceof ApiError&&[401,403].includes(read.error.status))&&<RequestForm key={opened} scope={scope} context={read.data} onDenied={denied} reviewContext={async()=>{const answer=await read.refetch();if(answer.error)throw answer.error;if(!answer.data)throw new Error('unavailable');return answer.data;}}/>}</>)}</>;
}
function RequestForm({scope,context:initialContext,onDenied,reviewContext}:{scope:string;context:MaintenanceContextV1;onDenied:(error:unknown)=>void;reviewContext:()=>Promise<MaintenanceContextV1>}) {
  const {t,locale}=useCopy();const fileId=useId();
  const [adoptedContext,setAdoptedContext]=useState<MaintenanceContextV1>();
  const context=adoptedContext??initialContext;
  const [needsReview,setNeedsReview]=useState(false);
  const [reviewed,setReviewed]=useState<MaintenanceContextV1>();
  const [reviewing,setReviewing]=useState(false);
  const [retainedBusiness,setRetainedBusiness]=useState('');
  async function review() {
    if(reviewing)return;
    setReviewing(true);setError(undefined);setReviewed(undefined);
    try {const value=await reviewContext();if(life.current?.signal.aborted)return;setReviewed(value);}
    catch(failure) {if(life.current?.signal.aborted)return;if(failure instanceof ApiError&&[401,403].includes(failure.status)){onDenied(failure);return;}setError(failure);}
    finally {if(!life.current?.signal.aborted)setReviewing(false);}
  }
  function adopt() {
    if(!reviewed||!reviewed.destinations.some(item=>item.organization_id===business))return;
    setAdoptedContext(reviewed);priorSubmission.current=retained.current;setRetainedBusiness(retained.current?.body.organization_id??'');retained.current=null;setReference('');setResult(undefined);setError(undefined);setNeedsReview(false);setReviewed(undefined);
    if(!reviewed.destinations.some(item=>item.organization_id===business))setBusiness('');
  }
  const [symptoms,setSymptoms]=useState('');const [modifications,setModifications]=useState('');
  const [business,setBusiness]=useState('');const [choice,setChoice]=useState('limited_maintenance');const [permission,setPermission]=useState(false);const [safe,setSafe]=useState(false);
  const [files,setFiles]=useState<File[]>([]);const [invalid,setInvalid]=useState(false);
  const filesValid=validPhotos(files);
  const [pending,setPending]=useState(false);const [reference,setReference]=useState('');const [error,setError]=useState<unknown>();const [result,setResult]=useState<MaintenanceResultV1>();
  const priorSubmission=useRef<Submission|null>(null);
  const retained=useRef<Submission|null>(null);const life=useRef<AbortController|null>(null);const active=useRef(false);
  useEffect(()=>{life.current=new AbortController();return ()=>life.current?.abort();},[]);
  const destinations=context.destinations.filter(item=>!retainedBusiness||item.organization_id===retainedBusiness);
  const destination=destinations.find(item=>item.organization_id===business);
  const locked=needsReview||pending||!!reference||result?.state==='submitted';
  async function submit() {
    const signal=life.current?.signal;if(!signal||signal.aborted||active.current||needsReview||!destination)return;
    if(!filesValid||!symptoms.trim()||symptoms.length>2000||modifications.length>2000||!permission||!safe||!destination.interventions.includes(choice as 'limited_maintenance'|'overhaul_assessment')){setInvalid(true);return;}
    active.current=true;setPending(true);setError(undefined);
    try {
      if(!retained.current) {
        const body:import('@contracts/contracts-service/maintenance/v1').MaintenanceRequestV1={schema_version:'service.maintenance.v1',operation_id:priorSubmission.current?.body.operation_id??crypto.randomUUID(),actor_id:context.actor_id,subject_id:context.subject_id,watch_id:context.watch_id,watch_revision:context.watch_revision,organization_id:business,brand_id:destination.brand_id,capability_revision:destination.capability_revision,policy_revision:destination.policy_revision,expected_revision:0,intervention:choice as 'limited_maintenance'|'overhaul_assessment',reported_symptoms:symptoms,known_modifications:modifications,photo_refs:[],limited_assessment_permission:permission};
        retained.current=priorSubmission.current?priorSubmission.current.revise(body):new Submission(body,await Promise.all(files.map(async file=>({operation_id:crypto.randomUUID(),media_type:file.type,content_base64:await encoded(file)}))));
      }
      setReference(retained.current.body.operation_id);
      const answer=await retained.current.run({upload:async(photo,body,uploadSignal)=>{const reply=await call<{photo_ref:string}>(scope,'maintenance/photos',{method:'POST',signal:uploadSignal,headers:{'Content-Type':'application/json'},body:JSON.stringify({...photo,request_operation_id:body.operation_id,watch_id:body.watch_id,organization_id:body.organization_id,safe_photo_declared:safe})});return reply.photo_ref;},lookup:(body,lookupSignal)=>call(scope,'maintenance/operations/'+encodeURIComponent(body.operation_id)+'?organization_id='+encodeURIComponent(body.organization_id),{signal:lookupSignal}),submit:(body,submitSignal)=>call(scope,'maintenance/requests',{method:'POST',signal:submitSignal,headers:{'Content-Type':'application/json','Idempotency-Key':body.operation_id},body:JSON.stringify(body)})},signal);
      if(!signal.aborted){if(answer.state==='denied'){retained.current=null;life.current?.abort();onDenied(new ApiError(403,'denied',''));return;}setResult(answer);if(answer.state==='submitted')setFiles([]);if(answer.state==='stale')setNeedsReview(true);}
    } catch(failure) {if(!signal.aborted){if(failure instanceof ContextReviewRequired){setNeedsReview(true);return;}if(failure instanceof ApiError&&[401,403].includes(failure.status)){retained.current=null;life.current?.abort();onDenied(failure);return;}if(failure instanceof ApiError&&[400,401,403,422,428].includes(failure.status)){retained.current=null;setReference('');}setError(failure);}} finally {active.current=false;if(!signal.aborted)setPending(false);}
  }
  const messages={placeholder:t('chooseOrganization'),filter:t('organization'),emptyTitle:t('empty'),emptyBody:t('emptyBody'),close:t('close'),loading:t('loading'),errorTitle:t('unavailable'),errorBody:t('unavailableBody'),retry:t('retry')};
  return <Card><form onSubmit={event=>{event.preventDefault();void submit();}}><fieldset disabled={locked}>
    <Select label={t('organization')} value={business} onValueChange={setBusiness} options={destinations.map(item=>({value:item.organization_id,label:item.display_name}))} messages={messages}/>
    <Textarea label={t('symptoms')} required value={symptoms} onValueChange={setSymptoms}/><Textarea label={t('modifications')} value={modifications} onValueChange={setModifications}/>
    <Segmented label={t('scope')} value={choice} onValueChange={setChoice} options={[{value:'limited_maintenance',label:t('limited'),disabled:!destination?.interventions.includes('limited_maintenance')},{value:'overhaul_assessment',label:t('overhaul'),disabled:!destination?.interventions.includes('overhaul_assessment')}]}/>
    <Checkbox label={t('permission')} checked={permission} onCheckedChange={setPermission}/><Checkbox label={t('safePhoto')} checked={safe} onCheckedChange={setSafe}/>
    <Label htmlFor={fileId}>{t('privateFile')}</Label><input className="bt-input" id={fileId} type="file" disabled={!!retainedBusiness} multiple accept="image/jpeg,image/png,image/webp" onChange={event=>{const next=Array.from(event.target.files??[]);setFiles(next);setInvalid(!validPhotos(next));}}/>
    {retainedBusiness&&<p>{t('retainedDestination')}</p>}<p>{t('filesLimit')}</p><p>{t('selectedFiles')}: {formatNumber(files.length,locale)}</p>{invalid&&<p role="alert">{t('invalid')}</p>}
    <Button type="submit" disabled={!destination||!permission||!safe||!filesValid}>{t('submitRequest')}</Button></fieldset></form>
    {destinations.length===0&&<State title={t('unavailable')} body={t('unavailableRequest')}/>}{!!error&&<Recovery error={error} retry={()=>void (needsReview?review():submit())}/>} {needsReview&&<section aria-live="polite"><p>{t('reviewContextBody')}</p><Button disabled={reviewing} onClick={()=>void review()}>{t('reviewContext')}</Button>{reviewing&&<p role="status">{t('loading')}</p>}{reviewed&&<><p>{t('watchRevision')}: {formatNumber(reviewed.watch_revision,locale)}</p><ul>{reviewed.destinations.map(item=><li key={item.organization_id}>{item.display_name} · {t('capabilityRevision')}: {formatNumber(item.capability_revision,locale)} · {t('policyRevision')}: {formatNumber(item.policy_revision,locale)} · {item.interventions.map(value=>t(value==='limited_maintenance'?'limited':'overhaul')).join(' / ')}</li>)}</ul>{!reviewed.destinations.some(item=>item.organization_id===business)&&<State title={t('unavailable')} body={t('destinationUnavailable')}/>}<Button disabled={!reviewed.destinations.some(item=>item.organization_id===business)} onClick={adopt}>{t('adoptContext')}</Button></>}</section>}<p role="status">{pending?t('pending'):result?.state==='submitted'?t('requestSubmitted'):result?.state==='denied'?t('deniedBody'):result?.state==='stale'?t('stale'):reference?t('retrySame'):''}</p>{reference&&<bdi>{reference}</bdi>}{result?.state==='pending'&&reference&&<Button disabled={pending} onClick={()=>void submit()}>{t('retry')}</Button>}</Card>;
}
