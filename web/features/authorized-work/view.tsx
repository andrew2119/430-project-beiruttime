'use client';
import { useEffect, useReducer, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, Card, Input, Textarea, State, Skeleton, Select, StatusBadge, formatNumber } from '@beirut-time/ui/foundation';
import { PageHeader, PageFrame, PageBody } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { useSession } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import type { WorkContext, WorkJob, WorkOperation } from '@contracts/contracts-service/authorized-work/v1';
import { usePageRead } from '@/lib/page-speed/read';
import { jobsRead, workRead, historyRead, subjectRead, sendCommand, operationRead } from './read';
import { formReducer, initialForm, type Fields } from './form';
import { submitWithRecovery } from './recovery';
import en from './en.json';
import ar from './ar.json';

// Orders decides what each business may see and do; these grants only decide whether to ask at all.
export const WORK_PERMISSIONS = ['business.jobs.write', 'business.records.read'];
// Orders' typed refusals, each with its own plain message.
const REFUSALS = ['expired', 'unpaid', 'custody_not_current', 'commitment_not_current', 'stale', 'denied'];

/** The words for a refusal the service named, or null for a correction or an outage. */
export function refusal(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'paused') return 'workPaused';
  if (REFUSALS.includes(error.code)) return error.code;
  return error.status === 401 || error.status === 403 ? 'denied' : null;
}

/** Where a job stands, in the order the service checks it: a hold first, then the watch, then the payment. */
export function workStatus(job: WorkJob) {
  return job.held ? 'work_held' : !job.custody ? 'work_awaiting_custody' : job.payment_state === 'paid_held' ? 'work_authorized' : 'work_awaiting_payment';
}

export default function AuthorizedWork() {
  const locale = useLocale(); const t = locale === 'ar' ? ar : en;
  const session = useSession(), access = useAccessContext(), params = useSearchParams();
  const grants = session?.principal.organization_grants?.filter(grant => grant.permissions.some(permission => WORK_PERMISSIONS.includes(permission))) ?? [];
  const [business, setBusiness] = useState(params.get('organization_id') ?? '');
  const [locked, setLocked] = useState(false);
  const selected = grants.some(grant => grant.organization_id === business) ? business : grants[0]?.organization_id;
  // A link from the business jobs list opens its job directly, only inside the business it names.
  const linked = selected && selected === params.get('organization_id') ? (params.get('job') ?? '').slice(0, 36) : '';
  return <PageFrame><PageHeader title={t.title} notice={<p>{t.notice}</p>}/><PageBody>
    {!access.fingerprint || !selected ? <State title={t.denied} body={t.notice} kind="error"/> : <Card>
      {grants.length > 1 && <Select id="work-business" label={t.business} value={selected} onValueChange={setBusiness} disabled={locked} messages={t.select}
        options={grants.map(grant => ({ value: grant.organization_id, label: grant.organization_id }))}/>}
      <WorkForm key={`${access.fingerprint}:${selected}`} fingerprint={access.fingerprint} organization={selected} initialJob={linked} onLock={setLocked}/>
    </Card>}
  </PageBody></PageFrame>;
}

/** The jobs page being looked at, held by the form so that sending a command can ask for it again. */
export function useWorkJobs(fingerprint: string, organization: string) {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const page = usePageRead(jobsRead(fingerprint, organization, cursors.at(-1) ?? null));
  return { cursors, setCursors, page };
}

export function WorkJobs({ list, disabled, opened, onOpen }: { list: ReturnType<typeof useWorkJobs>; disabled: boolean; opened: string; onOpen: (job: string) => void }) {
  const locale = useLocale(); const t = locale === 'ar' ? ar : en;
  const { cursors, setCursors, page } = list;
  const date = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Beirut' }).format(new Date(value));
  if (page.error instanceof ApiError && [401, 403].includes(page.error.status)) return <State kind="error" title={t.denied} body={t.notice}/>;
  if (page.isPending && !page.data) return <State kind="loading" title={t.jobs} body={t.jobsLoading}/>;
  if (page.isError || !page.data) return <State kind="error" title={t.jobsUnavailable} body={t.notice}><Button onClick={() => void page.refetch()}>{t.retry}</Button></State>;
  return <section aria-label={t.jobs} className="bt-work-jobs">
    <h2 className="bt-heading">{t.jobs}</h2>
    {page.data.items.length === 0 ? <State title={t.jobsEmpty} body={t.jobsEmptyBody}/> : <ul>
      {page.data.items.map(job => <li key={job.id} className="bt-work-job">
        <dl>
          <dt>{t.jobStatus}</dt><dd><StatusBadge tone="neutral">{t[workStatus(job)]}</StatusBadge></dd>
          <dt>{t.job}</dt><dd><bdi>{job.id}</bdi></dd>
          <dt>{t.jobDate}</dt><dd><time dateTime={job.created_at}>{date(job.created_at)}</time></dd>
        </dl>
        <Button variant="outline" disabled={disabled || opened === job.id} aria-label={`${t.openWork}: ${job.id}`} onClick={() => onOpen(job.id)}>{t.openWork}</Button>
      </li>)}
    </ul>}
    <div className="bt-work-pages">
      <Button variant="outline" disabled={page.isFetching} onClick={() => void page.refetch()}>{t.refresh}</Button>
      {cursors.length > 1 && <Button variant="outline" onClick={() => setCursors(cursors.slice(0, -1))}>{t.previousJobs}</Button>}
      {page.data.next_cursor && <Button variant="outline" disabled={page.isFetching} onClick={() => setCursors([...cursors, page.data?.next_cursor ?? null])}>{t.moreJobs}</Button>}
    </div>
  </section>;
}

export function WorkForm({ fingerprint, organization, initialJob = '', onLock }: { fingerprint: string; organization: string; initialJob?: string; onLock?: (locked: boolean) => void }) {
  const locale = useLocale(); const t = locale === 'ar' ? ar : en;
  const [form, dispatch] = useReducer(formReducer, initialJob ? {...initialForm, fields:{...initialForm.fields, job:initialJob, selected:initialJob}} : initialForm);
  const {selected,kind,note,nextActor,nextAction,line,part,quantity,disposition,before,after,beforeAt,afterAt,method} = form.fields;
  const attempt = form.attempt;
  const field = (key:keyof Fields,value:string)=>dispatch({type:'field',field:key,value});
  const [status, setStatus] = useState(''); const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WorkOperation | null>(null);
  const context = usePageRead(selected ? workRead(fingerprint,organization,selected) : null);
  const jobs = useWorkJobs(fingerprint, organization);

  const [offset,setOffset] = useState(0);
  const history = usePageRead(selected ? historyRead(fingerprint,organization,selected,offset) : null);
  const contextRefusal = refusal(context.error);
  const privateDenied = status === 'denied' || contextRefusal === 'denied' || isAccessDenied(history.error);
  // Switching business remounts this form, so it stays put while a command is unresolved; lost access releases it.
  const locked = busy || (Boolean(attempt) && !privateDenied);
  useEffect(() => { onLock?.(locked); }, [locked, onLock]);
  const open = (job:string) => { dispatch({type:'open',job}); setOffset(0); setResult(null); setStatus(''); };
  const submit = async () => {
    if (!context.data || privateDenied || busy) return;
    let submission = attempt;
    setBusy(true); setStatus('pending');
    try {
      if (!submission) {
        const fresh = await subjectRead(fingerprint,organization,selected);
        const c = context.data;
        if (['subject_id','watch_id','actor_id','organization_id','expected_revision','source_revision',
             'quote_id','quote_revision','policy_revision','responsible_actor_id'].some(key=>
               fresh[key as keyof WorkContext] !== c[key as keyof WorkContext])) {
          void context.refetch();
          setStatus('stale');
          return;
        }
        const operation = crypto.randomUUID(); const now = new Date(fresh.server_now);
        const readings = kind === 'progress' ? [
          {phase:'before',value:before,instant:beforeAt},
          {phase:'after',value:after,instant:afterAt},
        ].filter(row=>row.value!=='').map(row=>{
          if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(row.instant) ||
              !Number.isFinite(Date.parse(row.instant)) || Date.parse(row.instant)>now.getTime()) {
            throw new RangeError('Invalid observation time');
          }
          return {phase:row.phase,seconds_per_day:Number(row.value),method,observed_at:new Date(row.instant).toISOString()};
        }) : [];
        submission = {operation,body:JSON.stringify({schema_version:'authorized-work.v1',operation_id:operation,
          subject_id:c.subject_id,watch_id:c.watch_id,actor_id:c.actor_id,organization_id:c.organization_id,
          expected_revision:c.expected_revision,source_revision:c.source_revision,quote_id:c.quote_id,
          quote_revision:c.quote_revision,policy_revision:c.policy_revision,kind,line_ids:kind==='progress'?[line]:[],
          parts:kind==='progress'&&part?[{line_id:line,reference:part,quantity:Number(quantity),disposition}]:[],
          readings,note,observed_at:now.toISOString(),next_actor:nextActor || c.responsible_actor_id,next_action:nextAction,
          next_review_at:new Date(now.getTime()+3600000).toISOString()})};
        dispatch({type:'prepare',attempt:submission});
      }
      const answer = await submitWithRecovery(submission,
        retained=>sendCommand(fingerprint,organization,retained.body),
        operation=>operationRead(fingerprint,organization,operation),
        error=>error instanceof ApiError && (error.status===401 || error.status===403 || error.status===422 || error.details.not_applied===true));
      setResult(answer); setStatus(answer.state);
      if (answer.state !== 'pending') { dispatch({type:'acknowledged',operation:answer.operation_id}); void context.refetch(); void history.refetch(); }
    } catch (error) {
      // A refusal the service kept ends this operation; an outage keeps it for a retry with the same reference.
      const definitive = error instanceof ApiError && (error.status===422 || error.details.not_applied===true);
      const named = refusal(error);
      if (definitive && submission) dispatch({type:'acknowledged',operation:submission.operation});
      if (error instanceof RangeError) setStatus('correction');
      else if (named) { setStatus(named); void context.refetch(); }
      else if (definitive) { setStatus('correction'); void context.refetch(); }
      else setStatus(error instanceof ApiError && error.status===409?'stale':'unavailable');
    } finally {
      setBusy(false);
      // A hold shows on its job as soon as it is stored, whatever answer came back.
      void jobs.page.refetch();
    }
  };
  return <>
    <WorkJobs list={jobs} disabled={busy || Boolean(attempt)} opened={selected} onOpen={open}/>
    {privateDenied ? <State title={t.denied} body={t.notice} kind="error"/> : <>
      {context.isPending && selected && <Skeleton/>}
      {context.isError && (contextRefusal
        ? <State title={String(t[contextRefusal as keyof typeof t])} body={t.notice} kind="error"/>
        : <State title={t.unavailable} body={t.notice} kind="error"><Button onClick={()=>void context.refetch()}>{t.retry}</Button></State>)}
      {!selected && <State title={t.empty} body={t.notice}/>}
      {context.data && <fieldset disabled={busy || Boolean(attempt)}>
        <p className="bt-text">{t.job}: <bdi>{selected}</bdi></p>
        <Select id="work-kind" label={t.kind} value={kind} onValueChange={value=>field('kind',value)} messages={t.select} options={['progress','material_change','loss','damage','waiting_parts','waiting_customer','declined_return'].map(value=>({value,label:String(t[value as keyof typeof t])}))}/>
        <Select id="work-line" label={t.line} value={line} onValueChange={value=>field('line',value)} messages={t.select} options={context.data.accepted_lines.map(row=>({value:row.id,label:row.label}))}/>
        {kind==='progress' && <>
          <Input id="work-part" label={t.part} value={part} onValueChange={value=>field('part',value.slice(0,160))}/>
          <Input id="work-quantity" label={t.quantity} type="number" min={1} max={1000} step={1} value={quantity} onValueChange={value=>field('quantity',value)}/>
          <Select id="work-disposition" label={t.disposition} value={disposition} onValueChange={value=>field('disposition',value)} messages={t.select} options={['installed','consumed','removed_return','unused_return'].map(value=>({value,label:String(t[value as keyof typeof t])}))}/>
          <Input id="work-before" label={t.before} type="number" min={-86400} max={86400} step={1} value={before} onValueChange={value=>field('before',value)}/>
          <Input id="work-before-at" label={t.beforeAt} value={beforeAt} onValueChange={value=>field('beforeAt',value)} placeholder="2026-11-17T12:00:00Z"/>
          <Input id="work-after" label={t.after} type="number" min={-86400} max={86400} step={1} value={after} onValueChange={value=>field('after',value)}/>
          <Input id="work-after-at" label={t.afterAt} value={afterAt} onValueChange={value=>field('afterAt',value)} placeholder="2026-11-17T12:00:00Z"/>
          <Input id="work-method" label={t.method} value={method} onValueChange={value=>field('method',value.slice(0,160))}/>
        </>}
        <Textarea id="work-note" label={t.note} value={note} onValueChange={value=>field('note',value.slice(0,2000))}/>
        <Input id="work-actor" label={t.nextActor} value={nextActor} onValueChange={value=>field('nextActor',value.slice(0,36))}/>
        <Textarea id="work-next" label={t.nextAction} value={nextAction} onValueChange={value=>field('nextAction',value.slice(0,500))}/>
      </fieldset>}
      {context.data && <Button disabled={busy || !note.trim() || !nextAction.trim() || (kind==='progress'&&!line)} onClick={()=>void submit()}>{attempt?t.retry:t.save}</Button>}
      {status && <State title={String(t[status as keyof typeof t] ?? t.unavailable)} body={t.notice} kind={status==='pending'?'loading':status==='recorded'||status==='paused'?'empty':'error'}/>}
      {(result || attempt) && <p className="bt-text"><bdi>{attempt?.operation ?? result?.operation_id}</bdi></p>}
      {history.data && <section aria-label={t.history}>
        <h2 className="bt-heading">{t.history} · {formatNumber(history.data.total,locale)}</h2>
        {history.data.items.length===0 && <State title={t.empty} body={t.notice}/>}
        {history.data.items.map(row=><Card key={row.operation_id}><p className="bt-text">{String(t[row.kind as keyof typeof t] ?? t.note)}</p><p className="bt-text">{row.note}</p><p className="bt-text">{row.next_action}</p><time dateTime={row.observed_at}>{new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Beirut'}).format(new Date(row.observed_at))}</time></Card>)}
        <Button disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-50))}>{t.previous}</Button>
        <Button disabled={history.data.next_offset===null} onClick={()=>setOffset(history.data?.next_offset ?? offset)}>{t.next}</Button>
      </section>}
      {history.isError && !privateDenied && <State title={t.unavailable} body={t.notice} kind="error"><Button onClick={()=>void history.refetch()}>{t.retry}</Button></State>}
    </>}
  </>;
}

function isAccessDenied(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}
