'use client';

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, ButtonLink, Input, Textarea, State, Select, formatDateTime } from '@beirut-time/ui/foundation';
import { PageFrame, PageHeader, PageBody, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { useSession, useSessionState } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import type { Current, Command, Kind, Feasibility } from '../../../packages/contracts-service/brand-assessment/v1';
import { assessmentRead, submit, lookupOperation } from './api';
import { words } from './copy';
import './styles.css';

export const ASSESS = 'business.jobs.write';

export function selectMessages(t: (typeof words)['en']) {
  return { placeholder: t.choose, filter: t.filter, emptyTitle: t.noOptions, emptyBody: t.noOptions, close: t.close, loading: t.optionLoading, errorTitle: t.optionError, errorBody: t.optionBody, retry: t.retry };
}

// A brand member opening a request whose watch or people are not chosen yet is told so, never refused.
export function awaitingPeople(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.code === 'awaiting_people';
}
export function reconcileAssessment(result: Current | null, current: Current | undefined) {
  if (!result || !current) return result ?? current;
  const sameBinding = result.subject_id === current.subject_id
    && result.organization_id === current.organization_id
    && result.actor_id === current.actor_id && result.watch_id === (current.current_watch_id ?? current.watch_id)
    && result.request_revision === (current.current_request_revision ?? current.request_revision)
    && result.capability_revision === (current.current_capability_revision ?? current.capability_revision);
  return sameBinding && result.revision > current.revision ? result : current;
}

function Shell({ embedded, title, lead, children }: { embedded: boolean; title: string; lead?: string; children: ReactNode }) {
  if (embedded) return <section className="bt-assessment-embedded" aria-label={title}><h3>{title}</h3>{lead && <p className="bt-text">{lead}</p>}{children}</section>;
  return <PageFrame><PageHeader title={title} lead={lead}/><PageBody>{children}</PageBody></PageFrame>;
}

export function AssessmentForm({ organizationId, initialSubject = '', embedded = false, picker }: { organizationId: string; initialSubject?: string; embedded?: boolean; picker?: ReactNode }) {
  const locale = useLocale(), t = words[locale];
  const [draft, setDraft] = useState({ request: initialSubject, parts: '', limitations: '', basis: '', reason: '' });
  const [subject, setSubject] = useState(initialSubject);
  const [feasibility, setFeasibility] = useState<Feasibility>('manual');
  const read = usePageRead(subject ? assessmentRead(organizationId, subject) : null);
  const [result, setResult] = useState<Current | null>(null);
  const [operation, setOperation] = useState<Command | null>(null);
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  const revoked = useRef(false);
  const [status, setStatus] = useState<'idle' | 'saved' | 'pending' | 'denied' | 'awaiting' | 'stale' | 'unavailable' | 'invalid'>('idle');
  const current = reconcileAssessment(result, read.data);
  const scope = current?.current_scope ?? read.data?.current_scope;
  async function send(command: Command) {
    if (flight.current || revoked.current) return;
    flight.current = true;
    setBusy(true); setOperation(command); setStatus('pending');
    try {
      const answer = await submit(command);
      if (revoked.current) return;
      setResult(answer);
      setStatus(answer.pending_reason ? 'pending' : 'saved');
    } catch (error) {
      if (revoked.current) return;
      if (error instanceof ApiError && [401, 403].includes(error.status)) {
        revoked.current = true;
        setResult(null); setOperation(null); setSubject('');
        setDraft({ request: '', parts: '', limitations: '', basis: '', reason: '' });
        setFeasibility('manual');
      }
      setStatus(error instanceof ApiError && [401, 403].includes(error.status) ? 'denied' : awaitingPeople(error) ? 'awaiting' : error instanceof ApiError && error.status === 409 ? 'stale' : error instanceof ApiError && error.status === 422 ? 'invalid' : 'unavailable');
    } finally { flight.current = false; setBusy(false); }
  }
  async function recoverOperation() {
    if (!current?.operation_id || flight.current || revoked.current) return;
    flight.current = true;
    setBusy(true);
    try {
      const answer = await lookupOperation(organizationId, current.subject_id, current.operation_id);
      if (revoked.current) return;
      setResult(answer);
      setStatus(answer.pending_reason ? 'pending' : 'saved');
      void read.refetch();
    } catch (error) {
      if (revoked.current) return;
      if (error instanceof ApiError && [401, 403].includes(error.status)) {
        revoked.current = true;
        setResult(null); setOperation(null); setSubject('');
        setDraft({ request: '', parts: '', limitations: '', basis: '', reason: '' });
        setFeasibility('manual'); setStatus('denied');
      } else setStatus('unavailable');
    } finally { flight.current = false; setBusy(false); }
  }
  function act(kind: Kind) {
    if (!current || busy || status === 'pending' || status === 'unavailable') return;
    const parts = draft.parts.split('\n').map(part => part.trim()).filter(Boolean);
    if (draft.limitations.length > 4000 || draft.basis.length > 2000 || draft.reason.length > 2000 || parts.length > 50 || parts.some(part => part.length > 300) || (kind === 'assess' && (!draft.limitations.trim() || !draft.basis.trim())) || (kind === 'correct' && !draft.reason.trim())) { setStatus('invalid'); return; }
    const command: Command = {
      schema_version: 'brand-assessment.v1', operation_id: crypto.randomUUID(), subject_id: subject,
      actor_id: current.actor_id, organization_id: current.organization_id, watch_id: current.current_watch_id ?? current.watch_id,
      expected_revision: current.revision, request_revision: current.current_request_revision ?? current.request_revision,
      assignment_revision: current.assignment_revision, capability_revision: current.current_capability_revision ?? current.capability_revision,
      kind, feasibility, replacement_id: null,
      parts, limitations: draft.limitations,
      lead_time_basis: draft.basis, reason: draft.reason,
    };
    void send(command);
  }
  const blocked = busy || ['pending', 'unavailable', 'denied', 'awaiting', 'stale'].includes(status) || !!current?.pending_reason;
  const readDenied = read.error instanceof ApiError && [401, 403].includes(read.error.status);
  const readAwaiting = awaitingPeople(read.error);
  useEffect(() => {
    if (!readDenied) return;
    revoked.current = true;
    // Revoke the mounted private form before any later refresh can reveal it.
    const reset = () => {
      setResult(null); setOperation(null); setSubject(''); setStatus('denied');
      setDraft({ request: '', parts: '', limitations: '', basis: '', reason: '' });
      setFeasibility('manual');
    };
    reset();
  }, [readDenied]);
  if (status === 'denied' || readDenied) return <Shell embedded={embedded} title={t.title}><State kind="error" title={t.denied} body={t.deniedBody}/></Shell>;
  return <Shell embedded={embedded} title={t.title} lead={t.lead}>
    {picker}
    {!initialSubject && <><Input identifier label={t.request} value={draft.request} onValueChange={request => setDraft({ ...draft, request })}/>
    <Button raised disabled={busy || status === 'pending' || status === 'unavailable' || !draft.request.trim() || draft.request.length > 100} onClick={() => { if (subject !== draft.request.trim()) setDraft({ request: draft.request.trim(), parts: '', limitations: '', basis: '', reason: '' }); setSubject(draft.request.trim()); setResult(null); setStatus('idle'); setOperation(null); }}>{t.open}</Button></>}
    {!subject && <State title={t.empty} body={t.emptyBody}/>}
    {read.isLoading && <PageLoading label={t.loading}/>}
    {read.isError && <State kind="error" title={readDenied ? t.denied : readAwaiting ? t.awaiting : t.unavailable} body={readDenied ? t.deniedBody : readAwaiting ? t.awaitingBody : t.recovery}><Button raised onClick={() => void read.refetch()}>{t.retry}</Button></State>}
    {current && !read.isError && <>
      <p>{t.status}: {t[current.state as keyof typeof t] ?? t.missing}</p>
      {current.next_review_at && <p>{t.review}: <bdi>{formatDateTime(current.next_review_at, locale)}</bdi></p>}
      {scope && !embedded && <dl className="bt-assessment-scope"><dt>{t.base}</dt><dd><bdi>{scope.base_id}</bdi></dd><dt>{t.caliber}</dt><dd><bdi>{scope.caliber_id}</bdi></dd>{scope.option_snapshots.map(option => <Fragment key={option.dimension}><dt>{t[option.dimension as keyof typeof t] ?? t.missing}</dt><dd><bdi>{option.option_id}</bdi></dd></Fragment>)}</dl>}
      {!embedded && <p className="bt-text">{t.next}: <bdi>{current.responsible_operator_id ?? current.next_actor}</bdi></p>}
      {current.next_action && <p>{t.nextAction}: {current.next_action === 'recover_catalog_receipt' ? t.recoverCatalog : t.assignmentPending}</p>}
      {current.escalation_at && <p>{t.escalation}: <bdi>{formatDateTime(current.escalation_at, locale)}</bdi></p>}
      {current.pending_reason && current.operation_id && <State title={t.pending} body={t.pendingBody}>
        {!embedded && <p className="bt-text">{t.operation}: <bdi>{current.operation_id}</bdi></p>}
        <Button raised disabled={busy} onClick={() => void recoverOperation()}>{t.retry}</Button>
      </State>}
      <SavedAssessment current={current} embedded={embedded}/>
      <QuoteLink current={current} organizationId={organizationId}/>
      <Select label={t.feasibility} value={feasibility} onValueChange={value => setFeasibility(value as Feasibility)}
        options={(['feasible', 'incompatible', 'parts_unavailable', 'manual'] as const).map(value => ({ value, label: t[value] }))}
        messages={{ ...selectMessages(t), placeholder: t.feasibility }}/>
      {(['parts', 'limitations', 'basis', 'reason'] as const).map(key => <Textarea key={key} label={t[key]} value={draft[key]} onValueChange={value => setDraft({ ...draft, [key]: value })}/>)}
      {(['claim', 'assess', 'release'] as const).map(kind => <Button raised key={kind} disabled={blocked} onClick={() => act(kind)}>{t[kind]}</Button>)}
    </>}
    {operation && !embedded && <p className="bt-text">{t.operation}: <bdi>{operation.operation_id}</bdi></p>}
    {status !== 'idle' && <State kind={status === 'stale' || status === 'awaiting' ? 'error' : 'empty'} title={t[status]} body={status === 'saved' ? t.savedBody : status === 'pending' ? t.pendingBody : status === 'stale' ? t.staleBody : status === 'awaiting' ? t.awaitingBody : status === 'invalid' ? t.invalidBody : t.recovery}>
      {(status === 'pending' || status === 'unavailable') && operation && <Button raised disabled={busy} onClick={() => void send(operation)}>{t.retry}</Button>}
      {(status === 'stale' || status === 'saved') && <Button raised onClick={() => { setResult(null); setStatus('idle'); void read.refetch(); }}>{t.reload}</Button>}
    </State>}
  </Shell>;
}

export function AssessmentView() {
  const signedIn = useSession(), session = useSessionState(), access = useAccessContext(), locale = useLocale(), t = words[locale];
  const grants = signedIn?.principal.organization_grants?.filter(grant => grant.permissions.includes(ASSESS)) ?? [];
  const [business, setBusiness] = useState('');
  if (session === 'restoring') return <PageLoading label={t.loading}/>;
  if (session !== 'authenticated' || !grants.length) return <PageFrame><PageHeader title={t.title}/><PageBody><State title={t.denied} body={t.deniedBody}/></PageBody></PageFrame>;
  const selected = grants.some(grant => grant.organization_id === business) ? business : grants[0].organization_id;
  const picker = grants.length > 1 ? <Select label={t.business} value={selected} onValueChange={setBusiness} messages={selectMessages(t)} options={grants.map(grant => ({ value: grant.organization_id, label: grant.organization_id }))}/> : null;
  return <AssessmentForm key={`${access.fingerprint}:${selected}`} organizationId={selected} picker={picker}/>;
}

/** Opens the brand quote form for a feasible recorded assessment. Pricing prices the request at its current revision
 * against this assessment, and the quote page opens its form only from these four values and the business it acts
 * for, so this is the way from a recorded assessment to its quote. */
function QuoteLink({ current, organizationId }: { current: Current; organizationId: string }) {
  const locale = useLocale(), t = words[locale];
  if (current.feasibility !== 'feasible' || !current.assessment_id || !current.assessment_revision) return null;
  const query = new URLSearchParams({
    source_id: current.subject_id,
    source_revision: String(current.current_request_revision ?? current.request_revision),
    assessment_id: current.assessment_id,
    assessment_revision: String(current.assessment_revision),
    organization_id: organizationId,
  });
  return <ButtonLink raised href={`/${locale}/brand-quotes?${query}`}>{t.sendQuote}</ButtonLink>;
}

export function SavedAssessment({ current, embedded = false }: { current: Current; embedded?: boolean }) {
  const t = words[useLocale()];
  if (!current.assessment_id) return null;
  const Heading = embedded ? 'h4' : 'h2';
  return <section className="bt-assessment-scope" aria-label={t.saved}><Heading>{t.saved}</Heading><dl>
    {!embedded && <><dt>{t.assessment}</dt><dd><bdi>{current.assessment_id}</bdi> · {current.assessment_revision}</dd>
    <dt>{t.assessor}</dt><dd><bdi>{current.assessor_id}</bdi></dd></>}
    <dt>{t.feasibility}</dt><dd>{current.feasibility ? t[current.feasibility] : t.missing}</dd>
    <dt>{t.parts}</dt><dd>{current.parts?.length ? current.parts.map((part, index) => <p key={index}><bdi>{part}</bdi></p>) : t.noParts}</dd>
    <dt>{t.limitations}</dt><dd><bdi>{current.limitations || t.missing}</bdi></dd>
    <dt>{t.basis}</dt><dd><bdi>{current.lead_time_basis || t.missing}</bdi></dd>
  </dl></section>;
}
