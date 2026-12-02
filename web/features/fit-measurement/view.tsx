'use client';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, ButtonLink, Card, Input, Select, State, formatNumber, Figure, Verbatim } from '@beirut-time/ui/foundation';
import { PageFrame, PageHeader, PageBody, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { useSession, useSessionState } from '@/features/identity/session';
import { CareLinks, CareNotOffered, CareStart } from '@/features/care-start/start';
import { careCaseRead } from '@/features/care-start/case';
import { businessLabel } from '@/shell/business-name';
import { ApiError } from '@/lib/api/client';
import type { FitCommand, FitContext } from '@contracts/contracts-service/fit-measurement/v1';
import { contextRead, saveMeasurement, type Scope } from './api';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { notes, pageCopy } from './copy';
import { createReadFence, millimeters, refreshedStatus, type MeasurementStatus } from './model';

/** `addLinks` is the extra-links page: the same record, saved with a request for more links. */
export default function FitMeasurement({addLinks=false}:{addLinks?:boolean}) {
  useSession();
  const access=useAccessContext();
  const sessionState=useSessionState();
  const params=useSearchParams();
  const scope={subject_id:params.get('subject_id')??'',watch_id:params.get('watch_id')??'',organization_id:params.get('organization_id')??''};
  const query=params.toString();
  // An address that names no watch uses the business the customer saved.
  if(access.fingerprint&&!Object.values(scope).some(Boolean)) return <OwnMeasurement key={access.fingerprint} access={access.fingerprint} sessionState={sessionState} addLinks={addLinks}/>;
  return <MeasurementForm key={`${access.fingerprint}:${scope.subject_id}:${scope.watch_id}:${scope.organization_id}`} scope={scope} access={access.fingerprint} sessionState={sessionState} addLinks={addLinks} returnTo={query?`${address(addLinks)}?${query}`:address(addLinks)}/>;
}
type FormProps={scope:Scope;access:string|null;sessionState:ReturnType<typeof useSessionState>;returnTo?:string;business?:string|null;addLinks?:boolean};
const address=(addLinks?:boolean)=>addLinks?'/care/enlargement':'/care/fit';
const startPage=(addLinks?:boolean)=>addLinks?'enlargement':'fit';
const hasScope=(scope:Scope)=>Object.values(scope).every(value=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value));

function OwnMeasurement({access,sessionState,addLinks}:{access:string;sessionState:ReturnType<typeof useSessionState>;addLinks:boolean}) {
  const t=pageCopy(useLocale(),addLinks);
  const own=usePageRead(careCaseRead(access));
  const mine=own.data?.case;
  if(mine?.capabilities.includes('bracelet_fit')) return <MeasurementForm key={mine.watch_id} scope={{subject_id:mine.customer_id,watch_id:mine.watch_id,organization_id:mine.organization_id}} access={access} sessionState={sessionState} business={mine.business_name} addLinks={addLinks}/>;
  return <PageFrame><PageHeader title={t.title} lead={t.intro}/><PageBody>
    {own.data?<AnswerArrival view="fit-measurement">{mine?<CareNotOffered page={startPage(addLinks)}/>:<CareStart page={startPage(addLinks)} signedIn sessionState={sessionState} returnTo={address(addLinks)}/>}</AnswerArrival>
      :own.isError?<State kind="error" title={t.unavailableTitle} body={t.unavailable}><Button raised onClick={()=>void own.refetch()}>{t.reload}</Button></State>
      :<PageLoading label={t.loading}/>}
  </PageBody></PageFrame>;
}

export function MeasurementForm(props:FormProps) {
  const t=pageCopy(useLocale(),props.addLinks);
  if(!props.access||!hasScope(props.scope)) {
    return <PageFrame><PageHeader title={t.title} lead={t.intro}/><PageBody>
      <CareStart page={startPage(props.addLinks)} signedIn={Boolean(props.access)} sessionState={props.sessionState} returnTo={props.returnTo??address(props.addLinks)}/>
    </PageBody></PageFrame>;
  }
  return <ScopedMeasurementForm scope={props.scope} access={props.access} business={props.business} addLinks={props.addLinks}/>;
}

function ScopedMeasurementForm({scope,access,business,addLinks}:{scope:Scope;access:string;business?:string|null;addLinks?:boolean}) {
  const locale=useLocale(), t=pageCopy(locale,addLinks), n=notes[locale];
  // The saved business is found again without an address; any other scope travels with the link.
  const sameScope=business===undefined?`?${new URLSearchParams(scope)}`:'';
  const [readFence]=useState(createReadFence);
  const query=usePageRead(contextRead(scope,access));
  const [context,setContext]=useState<FitContext|null>(()=>query.data??null);
  const [size,setSize]=useState('');
  const [unit,setUnit]=useState<'cm'|'mm'>('cm');
  const [method,setMethod]=useState<FitCommand['method']>('tape');
  const [target,setTarget]=useState<FitCommand['target']>('comfortable');
  const [status,setStatus]=useState<MeasurementStatus>(()=>query.data?'ready':'loading');
  const attempt=useRef<FitCommand|null>(null);
  const [reference,setReference]=useState<string|null>(null);
  const inFlight=useRef(false);
  const active=useRef<AbortController|null>(null);
  const subject=scope.subject_id, watch=scope.watch_id, organization=scope.organization_id;
  const [observed,setObserved]=useState<{data:FitContext|undefined;error:unknown}>({data:undefined,error:null});
  if(readFence.accepts()&&status!=='denied'&&!query.isFetching&&(observed.data!==query.data||observed.error!==query.error)) {
    setObserved({data:query.data,error:query.error});
    if(query.isError) {
      const error=query.error;
      const denied=error instanceof ApiError&&(error.status===401||error.status===403);
      if(denied) {readFence.revoke();setContext(null);setSize('');setReference(null);}
      setStatus(current=>refreshedStatus(current,denied?'denied':'unavailable'));
    } else if(query.data && !query.isFetching) {
      setContext(query.data);
      setStatus(current=>refreshedStatus(current,'verified'));
    }
  }
  useEffect(()=>{
    const clear=()=>{readFence.revoke();active.current?.abort();attempt.current=null;setReference(null);setContext(null);setSize('');setStatus('denied');};
    window.addEventListener('bt:access-change',clear);
    return ()=>{active.current?.abort();window.removeEventListener('bt:access-change',clear);};
  },[access,subject,watch,organization,readFence]);
  useEffect(()=>{if(status==='denied') {active.current?.abort();attempt.current=null;}},[status]);
  const submit=async()=>{
    if(!readFence.accepts()||!access||!context||inFlight.current||(!attempt.current&&(query.isFetching||query.isError))) return;
    if(!attempt.current) {
      if(millimeters(size,unit)===null) {setStatus('invalid');return;}
      attempt.current={schema_version:'fit-measurement.v1',operation_id:crypto.randomUUID(),...scope,source_revision:context.source_revision,expected_revision:context.record?.revision??0,circumference:size,unit,method,source:'buyer_measured',target,final_fit_pass:false,...(addLinks?{direction:'add_links' as const}:{})};
    }
    setReference(attempt.current.operation_id);
    const controller=new AbortController();active.current=controller;inFlight.current=true;setStatus('saving');
    try {
      const record=await saveMeasurement(attempt.current,access,controller.signal);
      if(controller.signal.aborted||!readFence.accepts()) return;
      setContext({...context,record});attempt.current=null;setStatus('saved');
      // The fit and extra-links pages share this answer, so read it again instead of keeping the one from before the save.
      void query.refetch();
    } catch(error) {
      if(controller.signal.aborted||!readFence.accepts()) return;
      if(error instanceof ApiError&&error.status<500) {
        if(error.status===401||error.status===403) {readFence.revoke();setContext(null);setSize('');setReference(null);}
        attempt.current=null;
        setStatus(error.status===401||error.status===403?'denied':error.status===409?'stale':error.status===422?'invalid':'error');
      } else setStatus('pending');
    } finally {inFlight.current=false;}
  };
  const locked=query.isFetching||query.isError||status==='saving'||status==='pending'||status==='denied'||status==='stale'||status==='unavailable'||status==='loading';
  return <PageFrame><PageHeader title={t.title} lead={t.intro}/><PageBody>
    {status==='loading'?<PageLoading label={t.loading}/>:<AnswerArrival view="fit-measurement"><Card>
      {status!=='denied'&&readFence.accepts()&&context&&<>
        {business&&<p>{t.with} <bdi>{businessLabel(business,locale)}</bdi></p>}
        <p>{t.source}</p>
        <p>{context.record?<>{t.recorded}: <Figure>{formatNumber(context.record.circumference_mm,locale)} {t.mm}</Figure></>:t.empty}</p>
        {context.record&&<dl className="fit-measurement-record"><dt>{t.method}</dt><dd>{context.record.method==='tape'?t.tape:t.string}</dd><dt>{t.target}</dt><dd>{context.record.target==='close'?t.close:context.record.target==='loose'?t.loose:t.comfortable}</dd></dl>}
        {context.record&&(addLinks?<p>{context.record.direction?n.linksAsked:n.linksNotAsked}</p>:context.record.direction?<p>{n.linksReplaced}</p>:null)}
        <form className="fit-measurement-form" onSubmit={event=>{event.preventDefault();void submit();}}>
          <Input className="fit-measurement-size" label={t.size} hint={t.hint} value={size} onValueChange={setSize} disabled={locked} inputMode="decimal" required error={status==='invalid'?t.invalid:undefined}/>
          <Select label={t.unit} value={unit} onValueChange={value=>setUnit(value as typeof unit)} disabled={locked} messages={t.select} options={[{value:'cm',label:t.cm},{value:'mm',label:t.mm}]}/>
          <Select label={t.method} value={method} onValueChange={value=>setMethod(value as typeof method)} disabled={locked} messages={t.select} options={[{value:'tape',label:t.tape},{value:'string_and_ruler',label:t.string}]}/>
          <Select label={t.target} value={target} onValueChange={value=>setTarget(value as typeof target)} disabled={locked} messages={t.select} options={[{value:'close',label:t.close},{value:'comfortable',label:t.comfortable},{value:'loose',label:t.loose}]}/>
          <Button raised type="submit" disabled={locked} aria-busy={status==='saving'}>{t.save}</Button>
        </form>
      </>}
      {status!=='ready'&&status!=='invalid'&&<State body={status==='denied'?t.denied:status==='unavailable'?t.unavailable:t.intro} kind={status==='saved'?'empty':status==='saving'||status==='pending'?'loading':'error'} title={status==='saved'?t.saved:status==='saving'?t.saving:status==='pending'?t.pending:status==='denied'?t.deniedTitle:status==='stale'?t.stale:status==='unavailable'?t.unavailableTitle:t.error}>{status==='denied'?<CareLinks/>:null}</State>}
      {reference&&<p>{t.reference}: <Verbatim>{reference}</Verbatim></p>}
      {status==='pending'&&<Button raised onClick={()=>void submit()}>{t.retry}</Button>}
      {status!=='denied'&&context&&<div className="fit-measurement-next"><ButtonLink raised variant="outline" href={`/${locale}/appointments`}>{n.visit}</ButtonLink>{!addLinks&&<ButtonLink raised variant="outline" href={`/${locale}/care/enlargement${sameScope}`}>{n.askLinks}</ButtonLink>}</div>}
      {['unavailable','stale','error'].includes(status)&&<Button raised onClick={()=>{if(!context) setStatus('loading');void query.refetch();}}>{t.reload}</Button>}
    </Card></AnswerArrival>}
  </PageBody></PageFrame>;
}
