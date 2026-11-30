'use client';
import './styles.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, ShoppingBag, Store } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, ButtonLink, Card, CardActions, CardHead, Facts, formatDateTime, formatMoney, formatNumber, State, StatusBadge, type BadgeTone } from '@beirut-time/ui/foundation';
import type { CaseDetail, Command, Context, DisputeState, Evidence, Result } from '@contracts/contracts-trust/disputes/v1';
import { watchSummary } from '@/features/buy-now/api';
import { refreshSession, useSession, useSessionState } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import { HeaderTabs, PageBody, PageFrame, PageHeader, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { claim, disputeRead, disputeWatchRead, download, failureOf, isDenied, listRead, refusedForGood, REVIEW, send, stage, type Failure, type Row, type View } from './api';
import { copy } from './copy';
import { DisputeFields } from './fields';
import { dollars, freshDraft } from './model';

const tone:Record<DisputeState,BadgeTone> = {hold_pending:'warning',open:'warning',responded:'warning',refund_pending:'warning',release_pending:'warning',refunded:'success',released:'success',denied:'error'};
const waiting = {not_paid:'notPaid',not_received:'notReceived',inspection_required:'inspectionRequired'} as const;
const signedOut = (cause:unknown) => cause instanceof ApiError && cause.status === 401;
const suffix:Record<Evidence['media_type'],string> = {'image/jpeg':'jpg','image/png':'png','application/pdf':'pdf'};

export default function DisputesScreen() {
  const session = useSession(), status = useSessionState(), locale = useLocale(), t = copy[locale];
  const [picked,setPicked] = useState<View>('buying'), [frozen,setFrozen] = useState(false);
  const reviewer = !!session?.principal.permissions.includes(REVIEW);
  const view:View = picked === 'reviewing' && !reviewer ? 'buying' : picked;
  const views = [{id:'buying',label:t.buying,icon:ShoppingBag},{id:'selling',label:t.selling,icon:Store},...(reviewer ? [{id:'reviewing',label:t.reviewing,icon:Eye}] : [])];
  const tabs = session ? <fieldset className="disputes-tabs" disabled={frozen}><HeaderTabs label={t.views} items={views} value={view} onChange={value=>setPicked(value as View)}/></fieldset> : undefined;
  return <PageFrame><PageHeader title={t.title} lead={t.intro} tabs={tabs}/><PageBody>
    {session ? <Access key={`${session.access_fingerprint}:${view}`} scope={session.access_fingerprint} view={view} freeze={setFrozen}/> :
      status === 'restoring' ? <PageLoading label={t.loading}/> :
      <div data-page-answer><State title={status === 'unavailable' ? t.unavailable : t.signIn} body={status === 'unavailable' ? t.unavailableBody : t.signInBody}>
        {status === 'unavailable' ? <Button raised onClick={()=>{void refreshSession().catch(()=>{});}}>{t.tryAgain}</Button> : <ButtonLink raised href={`/${locale}/account`}>{t.account}</ButtonLink>}
      </State></div>}
  </PageBody></PageFrame>;
}

/** One account's view. A refused answer removes every private record from the screen until access is checked again. */
function Access({scope,view,freeze}:{scope:string;view:View;freeze:(frozen:boolean)=>void}) {
  const t = copy[useLocale()];
  const [denied,setDenied] = useState(false);
  const [offsets,setOffsets] = useState([0]), [chosen,setChosen] = useState<Row|null>(null);
  const deny = useCallback(()=>{freeze(false);setChosen(null);setOffsets([0]);setDenied(true);},[freeze]);
  const cache = useQueryClient();
  // A refused account keeps nothing private in memory either.
  useEffect(()=>{
    if (!denied) return;
    const filters = {predicate:(query:{queryKey:readonly unknown[]})=>query.queryKey[2] === 'disputes.v1'};
    void cache.cancelQueries(filters);cache.removeQueries(filters);
  },[denied,cache]);
  if (denied) return <State kind="locked" title={t.denied} body={t.deniedBody}>
    <Button raised onClick={()=>setDenied(false)}>{t.refresh}</Button>
  </State>;
  return <div className="disputes-stack">{chosen ?
    <DisputeRecord key={chosen.subject} scope={scope} row={chosen} back={()=>setChosen(null)} freeze={freeze} onDenied={deny}/> :
    <DisputeList scope={scope} view={view} offset={offsets[offsets.length - 1]} open={setChosen} onDenied={deny}
      previous={offsets.length > 1 ? ()=>setOffsets(list=>list.slice(0,-1)) : undefined}
      next={value=>setOffsets(list=>[...list,value])}/>}
  </div>;
}

/** The case's own title, else the public listing name, else the plain word: never an internal reference. */
function WatchName({listing,title}:{listing:string|null;title:string|null}) {
  const locale = useLocale(), t = copy[locale];
  const read = usePageRead(!title && listing ? disputeWatchRead(listing) : null);
  const found = read.data ? watchSummary(read.data,locale).name : null;
  return <bdi>{title || found || t.watch}</bdi>;
}

function Unavailable({retry}:{retry:()=>void}) {
  const t = copy[useLocale()];
  return <State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={retry}>{t.tryAgain}</Button></State>;
}

export function DisputeList({scope,view,offset,open,previous,next,onDenied}:{
  scope:string; view:View; offset:number; open:(row:Row)=>void; previous?:()=>void; next:(offset:number)=>void; onDenied:()=>void;
}) {
  const locale = useLocale(), t = copy[locale];
  const read = usePageRead(listRead(scope,view,offset));
  const [claiming,setClaiming] = useState<string|null>(null), [error,setError] = useState<Failure|null>(null);
  const lifetime = useRef<AbortController|null>(null);
  useEffect(()=>{const controller = new AbortController();lifetime.current = controller;return ()=>controller.abort();},[]);
  const retry = ()=>{void read.refetch();};
  const refused = isDenied(read.error) || signedOut(read.error);
  useEffect(()=>{if (refused) onDenied();},[refused,onDenied]);
  async function take(row:Row) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || claiming) return;
    setClaiming(row.subject);setError(null);
    try {
      await claim(scope,row.subject,signal);
      if (!signal.aborted) open({...row,unclaimed:false});
    } catch (cause) {
      if (signal.aborted) return;
      if (isDenied(cause)) { onDenied();return; }
      setError(failureOf(cause));retry();
    } finally { if (!signal.aborted) setClaiming(null); }
  }
  if (refused) return <State kind="locked" title={t.denied} body={t.deniedBody}/>;
  if (!read.data) return read.error ? <Unavailable retry={retry}/> : <PageLoading label={t.loading}/>;
  const {rows,next:following} = read.data;
  return <div className="disputes-stack" data-page-answer>
    {!!read.error && <Unavailable retry={retry}/>}
    {error && <State live kind="error" title={t.failures[error]}/>}
    {!rows.length && (view === 'buying' ? <State title={t.emptyBuying} body={t.emptyBuyingBody}><ButtonLink raised href={`/${locale}/watches`}>{t.browse}</ButtonLink></State> :
      view === 'selling' ? <State title={t.emptySelling} body={t.emptySellingBody}/> : <State title={t.emptyReviewing} body={t.emptyReviewingBody}/>)}
    {rows.map(row=><Card key={row.subject} as="article" className="disputes-card">
      <CardHead title={<WatchName listing={row.listing} title={row.title}/>} status={row.state ? <StatusBadge tone={tone[row.state]}>{t.states[row.state]}</StatusBadge> : undefined}/>
      <Facts items={[
        {label:t.price,value:formatMoney(row.principal,'USD',locale)},
        ...(row.received ? [{label:t.received,value:formatDateTime(row.received,locale)}] : []),
        ...(row.closing ? [{label:t.closing,value:formatDateTime(row.closing,locale)}] : []),
      ]}/>
      <CardActions main={row.unclaimed ? <Button raised disabled={!!claiming} onClick={()=>void take(row)}>{t.claim}</Button> : <Button raised onClick={()=>open(row)}>{t.open}</Button>}/>
    </Card>)}
    {(previous || following !== null) && <div className="disputes-actions">
      {previous && <Button raised variant="outline" onClick={previous}>{t.previous}</Button>}
      {following !== null && <Button raised variant="outline" onClick={()=>next(following)}>{t.next}</Button>}
    </div>}
  </div>;
}

/** Why the record offers nothing to do, in the order a person can act on it. */
function standing(context:Context,locale:'en'|'ar',now:number) {
  const t = copy[locale];
  if (context.case || context.actions.length) return null;
  if (context.waiting_reason) return t[waiting[context.waiting_reason]];
  return context.closing_at && Date.parse(context.closing_at) <= now ? t.late : t.quiet;
}

export function DisputeRecord({scope,row,back,freeze,onDenied}:{
  scope:string; row:Row; back:()=>void; freeze:(frozen:boolean)=>void; onDenied:()=>void;
}) {
  const locale = useLocale(), t = copy[locale];
  const read = usePageRead(disputeRead(scope,row.subject));
  const [draft,setDraft] = useState(freshDraft), [kind,setKind] = useState<Command['kind']>();
  const [fixed,setFixed] = useState<Command|null>(null), [result,setResult] = useState<Result|null>(null);
  const [error,setError] = useState<Failure|null>(null), [busy,setBusy] = useState(false);
  const lifetime = useRef<AbortController|null>(null), active = useRef(false);
  const fileInput = useRef<HTMLInputElement|null>(null);
  useEffect(()=>{const controller = new AbortController();lifetime.current = controller;return ()=>{controller.abort();freeze(false);};},[freeze]);
  const refused = isDenied(read.error) || signedOut(read.error);
  // Private text is drawn only from an answer given during this visit.
  const context = refused || read.isError || !read.isFetchedAfterMount ? undefined : read.data;
  const record = context?.case ?? null;
  const current = result && (!record || record.revision < result.revision) ? result : record;
  useEffect(()=>{if (refused) onDenied();},[refused,onDenied]);
  const actions = context?.actions ?? [];
  const action = kind && actions.includes(kind) ? kind : actions[0];
  const refresh = ()=>{void read.refetch();};

  async function act() {
    const signal = lifetime.current?.signal;
    if (active.current || !signal || signal.aborted) return;
    let body = fixed;
    if (!body && context && action) {
      const amount = action === 'refund' ? dollars(draft.amount) : 0;
      if (amount === null || (action === 'refund' && (amount < 1 || amount > context.principal_minor)) || draft.reason.trim().length < 3) { setError('invalid');return; }
      body = {schema_version:'disputes.v1',operation_id:crypto.randomUUID(),subject_id:row.subject,organization_id:context.role === 'responder' ? row.organization : null,
        expected_revision:context.expected_revision,source_revision:context.source_revision,assignment_revision:context.assignment_revision,kind:action,reason:draft.reason,evidence:[],amount_minor:amount};
    }
    if (!body) return;
    active.current = true;setBusy(true);setError(null);setFixed(body);freeze(true);
    try {
      if (draft.file && !body.evidence.length) {
        const evidence = await stage(scope,row.subject,draft.file,body.operation_id,signal);
        body = {...body,evidence:[evidence]};setFixed(body);
      }
      const answer = await send(scope,body,signal);
      if (signal.aborted) return;
      setResult(answer);setFixed(null);freeze(false);setDraft(freshDraft());setKind(undefined);
      if (fileInput.current) fileInput.current.value = '';
      refresh();
    } catch (cause) {
      if (signal.aborted) return;
      if (isDenied(cause)) { onDenied();return; }
      setError(failureOf(cause));
      if (refusedForGood(cause)) { setFixed(null);freeze(false);refresh(); }
    } finally { active.current = false;if (!signal.aborted) setBusy(false); }
  }

  const note = context ? standing(context,locale,Date.now()) : null;
  const form = !!context && !!action;
  return <>
    <Button className="disputes-back" raised variant="outline" size="sm" disabled={!!fixed} onClick={back}>{t.back}</Button>
    <h2><WatchName listing={row.listing} title={row.title}/></h2>
    {read.isError && !refused && <Unavailable retry={refresh}/>}
    {!context && !read.isError && <PageLoading label={t.loading}/>}
    {error && <State live kind="error" title={t.failures[error]}/>}
    {context && <div className="disputes-stack" data-page-answer><Card as="section" className="disputes-card">
      <CardHead headingLevel={3} title={current ? t.states[current.state] : t.none}/>
      <Facts items={[
        {label:t.price,value:formatMoney(context.principal_minor,context.currency,locale)},
        ...(context.received_at ? [{label:t.received,value:formatDateTime(context.received_at,locale)}] : []),
        ...(context.closing_at ? [{label:t.closing,value:formatDateTime(context.closing_at,locale)}] : []),
        ...(record?.decision?.kind === 'refund' ? [{label:t.decided,value:formatMoney(record.amount_minor,context.currency,locale)}] : []),
      ]}/>
      {note && <p>{note}</p>}
      {current?.state.endsWith('_pending') && <>
        <p role="status">{t.pending}</p>
        <div className="disputes-actions"><Button raised variant="outline" disabled={read.isFetching} onClick={refresh}>{t.check}</Button></div>
      </>}
      {record && <CaseNotes scope={scope} subject={row.subject} record={record} onDenied={onDenied}/>}
      <p>{t.fee}</p>
    </Card></div>}
    {form && <Card as="section" className="disputes-card">
      <DisputeFields locale={locale} draft={{...draft,operation:fixed}} onDraft={setDraft} kind={action} onKind={setKind} actions={actions}
        locked={busy || !!fixed} ready={!read.isFetching} fileInput={fileInput} onSubmit={()=>void act()}/>
    </Card>}
    {fixed && !busy && <div className="disputes-actions">
      <Button raised onClick={()=>void act()}>{t.retry}</Button>
    </div>}
  </>;
}

export function CaseNotes({scope,subject,record,onDenied}:{scope:string;subject:string;record:CaseDetail;onDenied:()=>void}) {
  const locale = useLocale(), t = copy[locale];
  const [failed,setFailed] = useState(false), [busy,setBusy] = useState(false);
  const lifetime = useRef<AbortController|null>(null);
  useEffect(()=>{const controller = new AbortController();lifetime.current = controller;return ()=>controller.abort();},[]);
  async function save(item:Evidence,number:number) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || busy) return;
    setBusy(true);setFailed(false);
    try {
      const file = await download(scope,subject,item,signal);
      if (signal.aborted) return;
      const url = URL.createObjectURL(file), anchor = document.createElement('a');
      anchor.href = url;anchor.download = `dispute-file-${number}.${suffix[item.media_type]}`;anchor.click();URL.revokeObjectURL(url);
    } catch (cause) {
      if (signal.aborted) return;
      if (isDenied(cause)) onDenied(); else setFailed(true);
    } finally { if (!signal.aborted) setBusy(false); }
  }
  const parts = [{title:t.caseReason,body:record},...(record.response ? [{title:t.response,body:record.response}] : []),...(record.decision ? [{title:t.decision,body:record.decision}] : [])];
  const before = (index:number) => parts.slice(0,index).reduce((sum,part)=>sum + part.body.evidence.length,0);
  return <>
    {failed && <State live kind="error" title={t.downloadFailed}/>}
    {parts.map((part,index)=><div key={part.title} className="disputes-notes">
      <h3>{part.title}</h3>
      <p dir="auto">{part.body.reason}</p>
      {!!part.body.evidence.length && <div className="disputes-actions" role="group" aria-label={`${t.files}: ${part.title}`}>
        {part.body.evidence.map((item,position)=>{const number = before(index) + position + 1;
          return <Button key={item.reference} raised variant="outline" size="sm" disabled={busy} onClick={()=>void save(item,number)}>{t.download} {formatNumber(number,locale)}</Button>;})}
      </div>}
    </div>)}
  </>;
}
