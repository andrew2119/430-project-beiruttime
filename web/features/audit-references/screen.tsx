'use client';

import { Component, useState, type ReactNode } from 'react';
import { ApiError } from '@/lib/api/client';
import { Button, ButtonLink, Card, Dialog, DialogContent, Input, RowSkeleton, Select, State, formatNumber } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { OperationsTabs } from '@/shell/foundation/operations-tabs';
import { useLocale } from '@/shell/locale-context';
import { refreshSession, useSession, useSessionState } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import type { AuditQuery, AuditReference, ResultState, Source } from '@contracts/contracts-comms/audit-references';
import type { CurrentPrincipal } from '@contracts/contracts-identity/accounts';
import { auditRead, businessesRead, operationRead } from './read';
import { copy } from './copy';
import { emptyFilters, queryFrom } from './filters';
import './styles.css';

type Copy = typeof copy.en | typeof copy.ar;
type Messages = {placeholder:string;filter:string;emptyTitle:string;emptyBody:string;close:string;loading:string;errorTitle:string;errorBody:string;retry:string};
const sources:Source[] = ['trust','orders','service-operations'];
const PERMISSION = 'audit.references.read';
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
  const operator = !!session?.principal.roles.includes('operator');
  return <PageFrame><PageHeader title={t.title} lead={t.intro} tabs={operator ? <OperationsTabs locale={locale} path="/operations/audit"/> : undefined}/><PageBody>{session&&access ? <AuditForm key={session.access_fingerprint} scope={session.access_fingerprint}
    organization={session.principal.actor.organization_id ?? ''} operator={operator} platform={access.platform} businesses={access.businesses}/>
    : state==='restoring' ? <State kind="loading" title={t.loading} body={t.intro}><RowSkeleton/></State>
    : state==='unavailable' ? <State kind="error" title={t.unavailable} body={t.recovery}><Retry label={t.retry} onClick={()=>{void refreshSession().catch(()=>{});}}/></State>
    : <State title={t.signIn} body={t.deniedBody}><ButtonLink href={`/${locale}/account`}>{t.account}</ButtonLink></State>}
  </PageBody></PageFrame>;
}

function AuditForm({scope,organization,operator,platform,businesses}:{scope:string;organization:string;operator:boolean;platform:boolean;businesses:string[]}) {
  const locale=useLocale(), t=copy[locale];
  const choose=platform||businesses.length>1;
  const [filters,setFilters]=useState({...emptyFilters,organization:platform||businesses.includes(organization)?organization:businesses.length===1?businesses[0]:''});
  const [query,setQuery]=useState<AuditQuery|null>(null);
  const [invalid,setInvalid]=useState(false);
  const [missing,setMissing]=useState(false);
  const [generation,setGeneration]=useState(0);
  if (!platform&&!businesses.length) return <State title={t.noAccess} body={t.deniedBody}>{operator ? <ButtonLink raised href={`/${locale}/operations/dashboard`}>{t.openDesk}</ButtonLink> : null}</State>;
  const messages={placeholder:t.select,filter:t.filter,emptyTitle:t.noOptions,emptyBody:t.noOptionsBody,close:t.close,loading:t.loading,errorTitle:t.unavailable,errorBody:t.recovery,retry:t.retry};
  return <div className="audit-stack" data-page-answer><Card><form className="audit-filters" onSubmit={event=>{
    event.preventDefault();
    const next={...filters,operation:filters.operation||crypto.randomUUID()};
    setFilters(next);
    const value=queryFrom(next);setMissing(!next.organization);
    // A missing business has its own message; the general one is kept for the other fields, checked as if one were chosen.
    setInvalid(!value&&(!!next.organization||!queryFrom({...next,organization:next.operation})));
    if(value){setQuery(value);setGeneration(value=>value+1);}
  }}>
    {choose ? <AuditReadBoundary t={t}><BusinessChoice scope={scope} platform={platform} businesses={businesses} value={filters.organization} missing={missing} messages={messages}
      onValueChange={organization=>{setFilters({...filters,organization});setMissing(false);}}/></AuditReadBoundary>
      : <Input label={t.organization} value={filters.organization} readOnly/>}
    <Input label={t.actor} value={filters.actor} onValueChange={actor=>setFilters({...filters,actor})}/>
    <Input label={t.resource} value={filters.resource} onValueChange={resource=>setFilters({...filters,resource})}/>
    <Select label={t.outcome} messages={messages} value={filters.outcome} options={['','accepted','denied','pending','cancelled'].map(value=>({value,label:value?t[value as 'accepted'|'denied'|'pending'|'cancelled']:t.all}))} onValueChange={outcome=>setFilters({...filters,outcome})}/>
    <Input label={t.after} hint={t.dateHint} required value={filters.after} onValueChange={after=>setFilters({...filters,after})}/>
    <Input label={t.before} hint={t.dateHint} required value={filters.before} onValueChange={before=>setFilters({...filters,before})}/>
    <Input label={t.operation} value={filters.operation} onValueChange={operation=>setFilters({...filters,operation})}/>
    {invalid&&<State kind="error" title={t.invalid} body={t.dateHint}/>}
    <Button type="submit">{t.search}</Button>
  </form></Card>
  {query ? <AuditReadBoundary key={generation} t={t}><AnswerArrival view="audit-references"><div className="audit-stack">{sources.map(source=><SourcePanel key={`${source}:${generation}`} source={source} initial={query} scope={scope}/>)}</div></AnswerArrival></AuditReadBoundary>
    : <State title={t.initial} body={t.initialBody}/>}
  </div>;
}

function BusinessChoice({scope,platform,businesses,value,missing,messages,onValueChange}:{scope:string;platform:boolean;businesses:string[];value:string;missing:boolean;messages:Messages;onValueChange:(value:string)=>void}) {
  const t=copy[useLocale()];
  const directory=usePageRead(businessesRead(scope));
  const listed=directory.isError?[]:directory.data??[];
  const names=new Map(listed.map(business=>[business.id,business.public_name]));
  // A business reader still chooses among its own businesses by reference when the directory cannot be read.
  const ids=platform?listed.map(business=>business.id):businesses;
  const options=[...ids,...(value&&!ids.includes(value)?[value]:[])].map(id=>({value:id,label:names.get(id)??id}));
  const waiting=platform&&directory.isPending, failed=platform&&directory.isError;
  return <>
    <Select label={t.business} hint={waiting?t.businessesLoading:t.businessHint} required searchable disabled={waiting||failed}
      messages={{...messages,placeholder:t.chooseBusiness}} value={value||null} options={options}
      error={failed?t.businessesUnavailable:missing?t.businessRequired:undefined} onValueChange={onValueChange}/>
    {failed&&<Retry label={t.retry} variant="outline" busy={directory.isFetching} onClick={()=>{void directory.refetch();}}/>}
  </>;
}

// Every retry on the page is drawn by this one Button, so a retry looks and behaves the same wherever it is offered.
function Retry({label,onClick,variant,busy,disabled}:{label:string;onClick:()=>void;variant?:'outline';busy?:boolean;disabled?:boolean}) {
  return <Button variant={variant} busy={busy} disabled={disabled} onClick={onClick}>{label}</Button>;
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
  if(error instanceof ApiError&&error.status===401)return <State kind="error" title={t.signIn} body={t.deniedBody}><ButtonLink href={`/${locale}/account`}>{t.account}</ButtonLink></State>;
  return <Recovery state={error instanceof ApiError&&error.status===403?'denied':'unavailable'} t={t} retry={retry}/>;
}

function Recovery({state,t,retry}:{state:ResultState;t:Copy;retry:()=>void}) {
  return <State kind={state==='denied'||state==='stale'||state==='unavailable'?'error':state==='pending'?'loading':'empty'}
    title={t[state]} body={state==='denied'?t.deniedBody:state==='stale'?t.staleBody:t.recovery}>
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
    {result.isPending ? <State kind="loading" title={t.loading} body={t.intro}><RowSkeleton/></State>
      : result.isError||!part ? <ReadFailure error={result.error} retry={retry}/>
      : part.state!=='ready' ? <Recovery state={part.state} t={t} retry={retry}/>:null}
    {result.isFetching&&!result.isPending&&<p role="status">{t.loading}</p>}
    {page&&<><p>{t.total}: {formatNumber(page.total,locale)} · {t.revision}: {formatNumber(page.revision,locale)}</p>
      <ol className="audit-records">{page.items.map(item=><li key={item.operation_id}><Reference item={item} t={t}/>
        <Button variant="outline" onClick={()=>setSelected(item)}>{t.inspect}</Button></li>)}</ol>
      <div className="audit-actions"><Button variant="outline" disabled={query.offset===0||result.isFetching} onClick={()=>move(Math.max(0,query.offset-query.limit))}>{t.previous}</Button>
        <Button variant="outline" disabled={page.next_offset===null||result.isFetching} onClick={()=>{if(page.next_offset!==null)move(page.next_offset);}}>{t.next}</Button>
        <Retry label={t.retry} variant="outline" disabled={result.isFetching} onClick={retry}/></div></>}
    <Dialog open={selected!==null&&!result.isError&&part?.state==='ready'} onOpenChange={open=>{if(!open)setSelected(null);}}>
      <DialogContent title={t.inspect} description={t.intro} closeLabel={t.close}>
        {selected&&!result.isError&&part?.state==='ready'&&<Operation scope={scope} source={source} item={selected}/>}</DialogContent>
    </Dialog>
  </section></Card>;
}

function Reference({item,t}:{item:AuditReference;t:Copy}) {
  const locale=useLocale();
  const date=(value:string)=>new Intl.DateTimeFormat(locale==='ar'?'ar-u-nu-arab':'en-u-nu-latn',{dateStyle:'medium',timeStyle:'long',timeZone:'Asia/Beirut'}).format(new Date(value));
  return <dl className="audit-reference">
    <dt>{t.operation}</dt><dd><bdi>{item.operation_id}</bdi></dd>
    <dt>{t.subject}</dt><dd><bdi>{item.subject_id}</bdi></dd>
    <dt>{t.actor}</dt><dd><bdi>{item.actor_id}</bdi></dd>
    <dt>{t.watch}</dt><dd><bdi>{item.watch_id??t.missing}</bdi></dd>
    <dt>{t.outcome}</dt><dd>{t[item.state]}</dd>
    <dt>{t.revision}</dt><dd>{formatNumber(item.expected_revision,locale)} → {formatNumber(item.revision,locale)}</dd>
    <dt>{t.occurred}</dt><dd><time dateTime={item.occurred_at}>{date(item.occurred_at)}</time></dd>
    <dt>{t.reason}</dt><dd>{t[item.reason_code]} · <bdi>{item.reason_reference}</bdi></dd>
    {item.state==='pending'&&<><dt>{t.nextActor}</dt><dd><bdi>{item.next_actor??t.missing}</bdi></dd><dt>{t.nextReview}</dt><dd>{item.next_review_at?<time dateTime={item.next_review_at}>{date(item.next_review_at)}</time>:t.missing}</dd></>}
  </dl>;
}

function Operation({scope,source,item}:{scope:string;source:Source;item:AuditReference}) {
  const t=copy[useLocale()];
  const result=usePageRead(operationRead(scope,source,item.organization_id,item.operation_id,item.revision));
  if(result.isPending)return <State kind="loading" title={t.loading} body={t.intro}/>;
  if(result.isError||!result.data)return <ReadFailure error={result.error} retry={()=>{void result.refetch();}}/>;
  if(result.data.state!=='ready'||!result.data.item)return <Recovery state={result.data.state==='ready'?'unavailable':result.data.state} t={t} retry={()=>{void result.refetch();}}/>;
  return <Reference item={result.data.item} t={t}/>;
}
