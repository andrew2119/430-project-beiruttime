'use client';
import { useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { Badge, Button, ButtonLink, Card, CardActions, CardHead, Facts, RowSkeleton, State, formatDateTime, formatNumber } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { OperationsTabs } from '@/shell/foundation/operations-tabs';
import { useLocale } from '@/shell/locale-context';
import { refreshSession, useSession, useSessionState } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { ApiError } from '@/lib/api/client';
import type { SignalResult } from '@contracts/contracts-trust/fraud-signals/v1';
import type { CaseSummaryV1 } from '@contracts/contracts-trust/moderation/v1';
import { casesRead, runCheck, signalRead, type Binding } from './read';
import { copy } from './copy';
import './styles.css';

const refused=(error:unknown)=>error instanceof ApiError&&(error.status===401||error.status===403);

export default function SignalsView() {
  const session=useSession(), state=useSessionState(), locale=useLocale(), t=copy[locale];
  return <PageFrame>
    <PageHeader title={t.title} lead={t.lead} tabs={<OperationsTabs locale={locale} path="/operations/fraud-signals"/>}/>
    <PageBody>{session?<Cases key={session.access_fingerprint} fingerprint={session.access_fingerprint} actor={session.principal.actor.subject_id}/>
      : state==='restoring'?<State kind="loading" title={t.loading}><RowSkeleton/></State>
      : state==='unavailable'?<State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>{void refreshSession().catch(()=>undefined);}}>{t.retry}</Button></State>
      : <State kind="error" title={t.denied} body={t.deniedBody}><ButtonLink raised href={`/${locale}/account`}>{t.signIn}</ButtonLink></State>}
    </PageBody>
  </PageFrame>;
}

function Failure({error,retry}:{error:unknown;retry:()=>void}) {
  const t=copy[useLocale()];
  return refused(error)?<State kind="error" title={t.denied} body={t.deniedBody}/>
    : <State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={retry}>{t.retry}</Button></State>;
}

/** The reviewer's own listing reports: holding one is what permits a check. */
function Cases({fingerprint,actor}:{fingerprint:string;actor:string}) {
  const locale=useLocale(), t=copy[locale];
  const [offsets,setOffsets]=useState([0]);
  const [selected,setSelected]=useState('');
  const result=usePageRead(casesRead(fingerprint,offsets[offsets.length-1]));
  if(result.isPending)return <State kind="loading" title={t.loading}><RowSkeleton/></State>;
  if(result.isError||!result.data)return <Failure error={result.error} retry={()=>{void result.refetch();}}/>;
  const held=result.data.items.filter(item=>item.target_kind==='listing'&&item.assigned_to===actor&&(item.status==='assigned'||item.status==='appealed'));
  const current=held.find(item=>item.id===selected)??held[0];
  const next=result.data.next_offset;
  const pages=(offsets.length>1||next!==null)&&<CardActions>
    <Button raised variant="outline" size="sm" disabled={offsets.length===1||result.isFetching} onClick={()=>setOffsets(seen=>seen.slice(0,-1))}>{t.previous}</Button>
    <Button raised variant="outline" size="sm" disabled={next===null||result.isFetching} onClick={()=>{if(next!==null)setOffsets(seen=>[...seen,next]);}}>{t.next}</Button>
  </CardActions>;
  return <AnswerArrival view="fraud-signals"><div className="fraud-stack">
    {current?<div className="fraud-columns">
      <Card as="section" aria-label={t.casesTitle} className="fraud-stack">
        <CardHead title={t.casesTitle} count={formatNumber(held.length,locale)} description={t.casesNote}/>
        <ul className="fraud-list">{held.map(item=><li key={item.id}><CaseRow item={item} current={item.id===current.id} choose={()=>setSelected(item.id)}/></li>)}</ul>
        {pages}
      </Card>
      <Checks key={current.id} fingerprint={fingerprint} caseId={current.id}/>
    </div>:<>
      <State title={t.emptyCases} body={t.emptyCasesBody}><ButtonLink raised href={`/${locale}/operations/moderation`}>{t.openModeration}</ButtonLink></State>
      {pages}
    </>}
  </div></AnswerArrival>;
}

function CaseRow({item,current,choose}:{item:CaseSummaryV1;current:boolean;choose:()=>void}) {
  const locale=useLocale(), t=copy[locale];
  const category=item.category as 'counterfeit'|'misleading'|'harassment'|'payment_abuse'|'other';
  return <div className="fraud-row" data-current={current||undefined}>
    <Facts items={[
      {label:t.category,value:t[category]??t.other},
      {label:t.reported,value:<time dateTime={item.created_at}>{formatDateTime(item.created_at,locale)}</time>,key:'reported'},
      {label:t.report,value:<bdi>{item.id}</bdi>},
    ]}/>
    <CardActions><Badge>{item.status==='appealed'?t.appealed:t.assigned}</Badge>
      {current?<Badge tone="success">{t.selected}</Badge>
        :<Button raised variant="outline" size="sm" onClick={choose}>{t.choose}</Button>}</CardActions>
  </div>;
}

function Checks({fingerprint,caseId}:{fingerprint:string;caseId:string}) {
  const locale=useLocale(), t=copy[locale];
  const [page,setPage]=useState(1);
  const [running,setRunning]=useState(false);
  const [problem,setProblem]=useState<'changed'|'tooMuch'|'unconfirmed'|'denied'|null>(null);
  const attempt=useRef<{operation:string;record:string}|null>(null);
  const result=usePageRead(signalRead(fingerprint,caseId,page));
  const data=result.isError?undefined:result.data;
  async function run(binding:Binding) {
    const record=JSON.stringify(binding);
    if(attempt.current?.record!==record)attempt.current={operation:crypto.randomUUID(),record};
    setRunning(true);setProblem(null);
    try {
      await runCheck(fingerprint,caseId,attempt.current.operation,binding);
      attempt.current=null;setPage(1);await result.refetch();
    } catch(error) {
      const status=error instanceof ApiError?error.status:0;
      setProblem(status===409?'changed':status===422?'tooMuch':refused(error)?'denied':'unconfirmed');
      if(status===409){attempt.current=null;await result.refetch();}
    } finally {setRunning(false);}
  }
  return <Card as="section" aria-label={t.checksTitle} className="fraud-stack">
    <CardHead title={t.checksTitle} icon={ShieldAlert} count={data?formatNumber(data.total,locale):undefined} description={t.runNote}/>
    {result.isPending?<State kind="loading" title={t.loading} headingLevel={3}><RowSkeleton/></State>
      : !data?<Failure error={result.error} retry={()=>{void result.refetch();}}/>:<>
      <CardActions main={<Button raised busy={running} disabled={running||result.isFetching} onClick={()=>{void run(data.binding);}}>{running?t.running:t.run}</Button>}/>
      {problem&&<State kind="error" headingLevel={3} title={problem==='denied'?t.denied:t[problem]} body={problem==='denied'?t.deniedBody:undefined}/>}
      {data.items.length?<ol className="fraud-list">{data.items.map(item=><li key={item.operation_id}><Result item={item}/></li>)}</ol>
        : <State title={t.noChecks} body={t.noChecksBody} headingLevel={3}/>}
      {data.total>data.page_size&&<CardActions>
        <Button raised variant="outline" size="sm" disabled={page===1||result.isFetching} onClick={()=>setPage(value=>value-1)}>{t.previous}</Button>
        <Button raised variant="outline" size="sm" disabled={page*data.page_size>=data.total||result.isFetching} onClick={()=>setPage(value=>value+1)}>{t.next}</Button>
      </CardActions>}
    </>}
  </Card>;
}

export function Result({item}:{item:SignalResult}) {
  const locale=useLocale(), t=copy[locale];
  const review=item.state==='review_required';
  return <div className="fraud-row" role="group" aria-label={review?t.review:t.clear}>
    <div><Badge tone={review?'warning':'neutral'}>{review?t.review:t.clear}</Badge></div>
    {!review&&<p>{t.clearBody}</p>}
    <Facts items={[
      ...item.reasons.map(reason=>({label:reason.kind==='exact_photo_reuse'?t.photo:t.pair,value:formatNumber(reason.count,locale),key:reason.kind})),
      {label:t.follow,value:<time dateTime={item.next_review_at}>{formatDateTime(item.next_review_at,locale)}</time>,key:'follow'},
      {label:t.operation,value:<bdi>{item.operation_id}</bdi>,key:'operation'},
    ]}/>
  </div>;
}
