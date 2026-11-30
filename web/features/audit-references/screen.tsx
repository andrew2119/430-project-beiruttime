'use client';

import { Component, useState, type ReactNode } from 'react';
import { Ban, CalendarDays, CalendarRange, CalendarSearch, CircleCheck, CircleSlash, Clock, Hourglass, List } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import { Badge, Button, ButtonLink, Card, Dialog, DialogContent, Facts, Fold, Input, RowSkeleton, Segmented, Select, State, formatNumber, formatDateTime, type BadgeTone, type SegmentedOption } from '@beirut-time/ui/foundation';
import { OperationsTabs } from '@/shell/foundation/operations-tabs';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { refreshSession, useSession, useSessionState } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import type { AuditQuery, AuditReference, Outcome, ResultState, Source } from '@contracts/contracts-comms/audit-references';
import type { CurrentPrincipal } from '@contracts/contracts-identity/accounts';
import { auditRead, businessesRead, operationRead } from './read';
import { copy } from './copy';
import { emptyFilters, periodRange, queryFrom, type Dates, type Period } from './filters';
import './styles.css';

type Copy = typeof copy.en | typeof copy.ar;
type Messages = {placeholder:string;filter:string;emptyTitle:string;emptyBody:string;close:string;loading:string;errorTitle:string;errorBody:string;retry:string};
const sources:Source[] = ['trust','orders','service-operations'];
const PERMISSION = 'audit.references.read';
const outcomes = {
  accepted:{label:'outcomeAccepted',tone:'success',Icon:CircleCheck},
  denied:{label:'outcomeDenied',tone:'error',Icon:Ban},
  pending:{label:'outcomePending',tone:'warning',Icon:Hourglass},
  cancelled:{label:'outcomeCancelled',tone:'neutral',Icon:CircleSlash},
} as const satisfies Record<Outcome,{label:string;tone:BadgeTone;Icon:typeof Ban}>;
const periods = [['day','periodDay',Clock],['week','periodWeek',CalendarDays],['month','periodMonth',CalendarRange],['dates','periodDates',CalendarSearch]] as const;
// The rule every owner applies: an operator reads at platform level, or reads a business it belongs to and holds a grant for.
export function readerAccess(principal:CurrentPrincipal) {
  if (!principal.roles.includes('operator')) return {platform:false,businesses:[] as string[]};
  if (principal.permissions.includes(PERMISSION)) return {platform:true,businesses:[] as string[]};
  const selected = principal.actor.organization_id;
  const businesses = principal.organization_grants.filter(grant=>grant.permissions.includes(PERMISSION)
    && principal.organizations.includes(grant.organization_id) && (selected===null||selected===grant.organization_id)).map(grant=>grant.organization_id);
  return {platform:false,businesses:[...new Set(businesses)]};
}
export default function AuditScreen() {
  const session = useSession(), state = useSessionState(), locale = useLocale(), t = copy[locale];
  const access = session ? readerAccess(session.principal) : null;
  const operator = session?.principal.roles.includes('operator') ?? false;
  return <PageFrame><PageHeader title={t.title} count={<span className="hx-count-prose">{t.intro}</span>} tabs={operator ? <OperationsTabs locale={locale} path="/operations/audit"/> : undefined}/>
    <PageBody>{session&&access ? <AuditForm key={session.access_fingerprint} scope={session.access_fingerprint}
      organization={session.principal.actor.organization_id ?? ''} platform={access.platform} businesses={access.businesses} operator={operator}/>
    : state==='restoring' ? <State kind="loading" title={t.loading}><RowSkeleton/></State>
    : state==='unavailable' ? <State kind="error" title={t.unavailable} body={t.recovery}><Retry label={t.retry} onClick={()=>{void refreshSession().catch(()=>{});}}/></State>
    : <State kind="locked" title={t.signIn} body={t.signInBody}><ButtonLink raised href={`/${locale}/account`}>{t.account}</ButtonLink></State>}
  </PageBody></PageFrame>;
}

function AuditForm({scope,organization,platform,businesses,operator}:{scope:string;organization:string;platform:boolean;businesses:string[];operator:boolean}) {
  const locale=useLocale(), t=copy[locale];
  const choose=platform||businesses.length>1;
  const [filters,setFilters]=useState({...emptyFilters,organization:platform||businesses.includes(organization)?organization:businesses.length===1?businesses[0]:''});
  const [period,setPeriod]=useState<Period>('week');
  const [dates,setDates]=useState<Dates>({from:'',to:''});
  const [narrow,setNarrow]=useState(false);
  const [query,setQuery]=useState<AuditQuery|null>(null);
  const [invalid,setInvalid]=useState<'dates'|'reference'|null>(null);
  const [missing,setMissing]=useState(false);
  const [generation,setGeneration]=useState(0);
  if (!platform&&!businesses.length) return <State kind="locked" title={t.noAccess} body={t.deniedBody}>
    {operator ? <ButtonLink raised href={`/${locale}/operations/dashboard`}>{t.openDesk}</ButtonLink> : null}
  </State>;
  const messages={placeholder:t.select,filter:t.filter,emptyTitle:t.noOptions,emptyBody:t.noOptionsBody,close:t.close,loading:t.loading,errorTitle:t.unavailable,errorBody:t.recovery,retry:t.retry};
  const periodOptions:SegmentedOption[]=periods.map(([value,label,Icon])=>({value,label:t[label],icon:<Icon/>}));
  const outcomeOptions:SegmentedOption[]=[{value:'all',label:t.all,icon:<List/>},
    ...Object.entries(outcomes).map(([value,{label,Icon}])=>({value,label:t[label],icon:<Icon/>}))];
  return <div className="audit-stack" data-page-answer><Card><form className="audit-stack" noValidate onSubmit={event=>{
    event.preventDefault();
    const range=periodRange(period,dates,Date.now());
    const next={...filters,after:range?.after??'',before:range?.before??'',operation:filters.operation||crypto.randomUUID()};
    setFilters(next);
    const value=queryFrom(next);setMissing(!next.organization);
    // A missing business has its own message beside the choice, so the general one is kept for dates and references.
    const problem=value?null:!range?'dates':next.organization?'reference':null;
    setInvalid(problem);
    if(problem==='reference')setNarrow(true);
    if(value){setQuery(value);setGeneration(value=>value+1);}
  }}>
    <AuditReadBoundary t={t}>{choose ? <BusinessChoice scope={scope} platform={platform} businesses={businesses} value={filters.organization} missing={missing} messages={messages}
      onValueChange={organization=>{setFilters({...filters,organization});setMissing(false);}}/>
      : <FixedBusiness scope={scope} id={filters.organization}/>}</AuditReadBoundary>
    <Choice label={t.period} value={period} options={periodOptions} onValueChange={value=>{setPeriod(value as Period);setInvalid(null);}}/>
    {period==='dates'&&<div className="audit-dates">
      <Input type="date" label={t.from} required value={dates.from} onValueChange={from=>setDates({...dates,from})}/>
      <Input type="date" label={t.to} hint={t.datesHint} required value={dates.to} onValueChange={to=>setDates({...dates,to})}/>
    </div>}
    <Choice label={t.outcome} value={filters.outcome||'all'} options={outcomeOptions} onValueChange={outcome=>setFilters({...filters,outcome:outcome==='all'?'':outcome})}/>
    <Fold label={t.narrow} open={narrow} onOpenChange={setNarrow}><div className="audit-stack">
      <Input label={t.actor} dir="ltr" value={filters.actor} onValueChange={actor=>setFilters({...filters,actor})}/>
      <Input label={t.resource} dir="ltr" value={filters.resource} onValueChange={resource=>setFilters({...filters,resource})}/>
      <Input label={t.search} dir="ltr" hint={t.searchHint} value={filters.operation} onValueChange={operation=>setFilters({...filters,operation})}/>
    </div></Fold>
    {invalid&&<State kind="error" title={t.invalid} body={invalid==='dates'?t.datesHint:t.referenceHint}/>}
    <div className="audit-actions"><Button raised type="submit">{t.show}</Button></div>
  </form></Card>
  {query ? <AuditReadBoundary key={generation} t={t}><AnswerArrival view="audit-references"><div className="audit-stack">{sources.map(source=><SourcePanel key={`${source}:${generation}`} source={source} initial={query} scope={scope}/>)}</div></AnswerArrival></AuditReadBoundary>
    : <State title={t.initial} body={t.initialBody}/>}
  </div>;
}

function Choice({label,value,options,onValueChange}:{label:string;value:string;options:SegmentedOption[];onValueChange:(value:string)=>void}) {
  const locale=useLocale();
  return <div className="audit-choice"><span className="audit-choice-label" aria-hidden="true">{label}</span>
    <Segmented label={label} locale={locale} value={value} options={options} onValueChange={onValueChange}/></div>;
}

// A reader of one business sees it fixed, by its public name once the directory answers; a reference never stands in for a name.
function FixedBusiness({scope,id}:{scope:string;id:string}) {
  const t=copy[useLocale()];
  const directory=usePageRead(businessesRead(scope));
  const name=directory.isError?undefined:directory.data?.find(business=>business.id===id)?.public_name;
  return <Input label={t.business} value={name??(directory.isPending?t.businessesLoading:t.unnamed)} readOnly/>;
}

function BusinessChoice({scope,platform,businesses,value,missing,messages,onValueChange}:{scope:string;platform:boolean;businesses:string[];value:string;missing:boolean;messages:Messages;onValueChange:(value:string)=>void}) {
  const locale=useLocale(), t=copy[locale];
  const directory=usePageRead(businessesRead(scope));
  const listed=directory.isError?[]:directory.data??[];
  const names=new Map(listed.map(business=>[business.id,business.public_name]));
  // A business reader still chooses among its own businesses, told apart by number, when the directory cannot be read.
  const ids=platform?listed.map(business=>business.id):businesses;
  const options=[...ids,...(value&&!ids.includes(value)?[value]:[])].map((id,index)=>({value:id,label:names.get(id)??`${t.unnamed} (${formatNumber(index+1,locale)})`}));
  const waiting=platform&&directory.isPending, failed=platform&&directory.isError;
  return <>
    <Select label={t.business} hint={waiting?t.businessesLoading:t.businessHint} required searchable disabled={waiting||failed}
      messages={{...messages,placeholder:t.chooseBusiness}} value={value||null} options={options}
      error={failed?t.businessesUnavailable:missing?t.businessRequired:undefined} onValueChange={onValueChange}/>
    {failed&&<div className="audit-actions"><Retry label={t.retry} variant="outline" busy={directory.isFetching} onClick={()=>{void directory.refetch();}}/></div>}
  </>;
}

// Every retry on the page is drawn by this one Button, so a retry looks and behaves the same wherever it is offered.
function Retry({label,onClick,variant,busy,disabled}:{label:string;onClick:()=>void;variant?:'outline';busy?:boolean;disabled?:boolean}) {
  return <Button raised variant={variant} busy={busy} disabled={disabled} onClick={onClick}>{label}</Button>;
}

export class AuditReadBoundary extends Component<{t:Copy;children:ReactNode},{unavailable:boolean}> {
  state={unavailable:false};
  static getDerivedStateFromError() { return {unavailable:true}; }
  render() {
    return this.state.unavailable ? <State kind="error" title={this.props.t.unavailable} body={this.props.t.readUnavailable}/> : this.props.children;
  }
}

function ReadFailure({error,retry}:{error:unknown;retry:()=>void}) {
  const locale=useLocale(), t=copy[locale];
  if(error instanceof ApiError&&error.status===401)return <State kind="error" title={t.signIn} body={t.signInBody}><ButtonLink raised href={`/${locale}/account`}>{t.account}</ButtonLink></State>;
  return <Recovery state={error instanceof ApiError&&error.status===403?'denied':'unavailable'} t={t} retry={retry}/>;
}

function Recovery({state,t,retry}:{state:ResultState;t:Copy;retry:()=>void}) {
  return <State kind={state==='denied'||state==='stale'||state==='unavailable'?'error':state==='pending'?'loading':'empty'}
    title={t[state==='ready'?'unavailable':state]} body={state==='denied'?t.deniedBody:state==='stale'?t.staleBody:state==='pending'?t.pendingBody:t.recovery}>
    {state!=='stale'&&<Retry label={t.retry} onClick={retry}/>}
  </State>;
}

export function SourcePanel({source,initial,scope}:{source:Source;initial:AuditQuery;scope:string}) {
  const locale=useLocale(), t=copy[locale];
  const [query,setQuery]=useState(initial);
  const [selected,setSelected]=useState<AuditReference|null>(null);
  const result=usePageRead(auditRead(scope,source,query));
  const part=!result.isError?result.data?.results.find(part=>part.source===source):undefined;
  const page=part?.page;
  const retry=()=>{void result.refetch();};
  const move=(offset:number)=>{if(page){setSelected(null);setQuery({...query,offset,expected_revision:page.revision});}};
  return <Card><section className="audit-stack" aria-label={t[source]}><h2>{t[source]}</h2>
    {result.isPending ? <State kind="loading" title={t.loading}><RowSkeleton/></State>
      : result.isError||!part ? <ReadFailure error={result.error} retry={retry}/>
      : part.state==='empty' ? <State title={t.empty} body={t.emptyBody}><Retry label={t.refresh} variant="outline" disabled={result.isFetching} onClick={retry}/></State>
      : part.state!=='ready' ? <Recovery state={part.state} t={t} retry={retry}/>:null}
    {result.isFetching&&!result.isPending&&<p role="status">{t.loading}</p>}
    {page&&part?.state==='ready'&&<><p>{t.changes}: {formatNumber(page.total,locale)}</p>
      <ol className="audit-records">{page.items.map(item=>{
        const when=formatDateTime(item.occurred_at,locale), outcome=outcomes[item.state];
        return <li key={item.operation_id} data-record={item.operation_id}>
          <div className="audit-record"><strong>{t[item.reason_code]}</strong><Badge tone={outcome.tone}>{t[outcome.label]}</Badge><time dateTime={item.occurred_at}>{when}</time></div>
          <Button raised variant="outline" aria-label={`${t.details}: ${t[item.reason_code]}, ${when}`} onClick={()=>setSelected(item)}>{t.details}</Button></li>;
      })}</ol>
      <div className="audit-actions">{(query.offset>0||page.next_offset!==null)&&<>
        <Button raised variant="outline" disabled={query.offset===0||result.isFetching} onClick={()=>move(Math.max(0,query.offset-query.limit))}>{t.previous}</Button>
        <Button raised variant="outline" disabled={page.next_offset===null||result.isFetching} onClick={()=>{if(page.next_offset!==null)move(page.next_offset);}}>{t.next}</Button></>}
        <Retry label={t.refresh} variant="outline" disabled={result.isFetching} onClick={retry}/></div></>}
    <Dialog open={selected!==null&&!result.isError&&part?.state==='ready'} onOpenChange={open=>{if(!open)setSelected(null);}}>
      <DialogContent title={t.detailTitle} description={t.detailLead} closeLabel={t.close}>
        {selected&&!result.isError&&part?.state==='ready'&&<Operation scope={scope} source={source} item={selected}/>}</DialogContent>
    </Dialog>
  </section></Card>;
}

export function ChangeFacts({item}:{item:AuditReference}) {
  const locale=useLocale(), t=copy[locale];
  const time=(value:string)=><time dateTime={value}>{formatDateTime(value,locale)}</time>;
  const reference=(value:string|null)=>value===null?t.missing:<bdi className="audit-id">{value}</bdi>;
  return <Facts aria-label={t.detailTitle} items={[
    {label:t.occurred,value:time(item.occurred_at)},
    {label:t.why,value:t[item.reason_code]},
    {label:t.outcome,value:t[outcomes[item.state].label]},
    ...(item.state==='pending'?[{label:t.nextActor,value:reference(item.next_actor)},{label:t.nextReview,value:item.next_review_at?time(item.next_review_at):t.missing}]:[]),
    {label:t.changedBy,value:reference(item.actor_id)},
    {label:t.record,value:reference(item.subject_id)},
    {label:t.watch,value:reference(item.watch_id)},
    {label:t.versionBefore,value:formatNumber(item.expected_revision,locale)},
    {label:t.versionAfter,value:formatNumber(item.revision,locale)},
    {label:t.reasonReference,value:reference(item.reason_reference)},
    {label:t.changeReference,value:reference(item.operation_id)},
  ]}/>;
}

function Operation({scope,source,item}:{scope:string;source:Source;item:AuditReference}) {
  const t=copy[useLocale()];
  const result=usePageRead(operationRead(scope,source,item.organization_id,item.operation_id,item.revision));
  if(result.isPending)return <State kind="loading" title={t.loading}/>;
  if(result.isError||!result.data)return <ReadFailure error={result.error} retry={()=>{void result.refetch();}}/>;
  const state=result.data.state;
  if(state==='empty')return <State title={t.gone} body={t.goneBody}/>;
  if(state!=='ready'||!result.data.item)return <Recovery state={state==='ready'?'unavailable':state} t={t} retry={()=>{void result.refetch();}}/>;
  return <ChangeFacts item={result.data.item}/>;
}
