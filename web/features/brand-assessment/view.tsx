'use client';

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Input, Textarea, State, Select, formatDateTime, formatNumber } from '@beirut-time/ui/foundation';
import { PageFrame, PageHeader, PageBody, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { useSession, useSessionState } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import { shortReference } from '@/lib/short-reference';
import { businessLabel } from '@/shell/business-name';
import { movementChoicesRead, optionCatalogRead, workspaceNamesRead } from '@/features/brand-decisions/read';
import { configurationSelectionLabel } from '@/features/brand-options/configuration-copy';
import type { Current, Command, Kind, Feasibility } from '../../../packages/contracts-service/brand-assessment/v1';
import { assessmentRead, submit, lookupOperation } from './api';
import { words } from './copy';
import './styles.css';

export const ASSESS = 'business.jobs.write';

export function selectMessages(t: (typeof words)['en']) {
  return { placeholder: t.choose, filter: t.filter, emptyTitle: t.noOptions, emptyBody: t.noOptions, close: t.close, loading: t.optionLoading, errorTitle: t.optionError, errorBody: t.optionBody, retry: t.retry };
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

/** The businesses to choose between, each by its public name. One whose name has
 * not been read goes by its place in the list; its reference is never shown. */
export function BusinessPicker({ organizations, value, onChange }: { organizations: string[]; value: string; onChange: (value: string) => void }) {
  const locale = useLocale(), t = words[locale];
  const names = usePageRead(workspaceNamesRead(organizations.join(','))).data?.items;
  return <Select label={t.business} value={value} onValueChange={onChange} messages={selectMessages(t)}
    options={organizations.map((id, index) => {
      const name = names?.find(item => item.id === id)?.public_name;
      return { value: id, label: name ? businessLabel(name, locale) : `${t.business} ${formatNumber(index + 1, locale)}` };
    })}/>;
}

/** The chosen options by the names the brand lists for them. */
function ScopeOptions({ organizationId, options }: { organizationId: string; options: NonNullable<Current['current_scope']>['option_snapshots'] }) {
  const locale = useLocale(), t = words[locale], access = useAccessContext();
  const parts = usePageRead(access.fingerprint ? optionCatalogRead(access.fingerprint, organizationId) : null).data;
  const movements = usePageRead(movementChoicesRead(organizationId)).data;
  const listed: { id: string }[] = [...(parts?.items ?? []), ...(movements?.items ?? [])];
  return <>{options.map(option => {
    const found = listed.find(item => item.id === option.option_id);
    return <Fragment key={option.dimension}><dt>{t[option.dimension as keyof typeof t] ?? t.missing}</dt>
      <dd><bdi>{found ? configurationSelectionLabel(found as unknown as Record<string, unknown>, locale) : shortReference(option.option_id)}</bdi></dd></Fragment>;
  })}</>;
}

/** Who holds the next step, in words. */
function nextActor(current: Current, t: (typeof words)['en']) {
  const holder: string = current.responsible_operator_id ?? current.next_actor;
  if (holder === current.actor_id) return t.you;
  if (holder === 'buyer') return t.actorBuyer;
  if (holder === 'catalog') return t.actorCatalog;
  if (holder === 'assignment_unavailable') return t.actorUnassigned;
  return t.colleague;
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
  const [status, setStatus] = useState<'idle' | 'saved' | 'pending' | 'denied' | 'stale' | 'unavailable' | 'invalid'>('idle');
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
      setStatus(error instanceof ApiError && [401, 403].includes(error.status) ? 'denied' : error instanceof ApiError && error.status === 409 ? 'stale' : error instanceof ApiError && error.status === 422 ? 'invalid' : 'unavailable');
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
  const blocked = busy || ['pending', 'unavailable', 'denied', 'stale'].includes(status) || !!current?.pending_reason;
  const readDenied = read.error instanceof ApiError && [401, 403].includes(read.error.status);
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
    {!initialSubject && <><Input label={t.request} value={draft.request} onValueChange={request => setDraft({ ...draft, request })}/>
    <Button disabled={busy || status === 'pending' || status === 'unavailable' || !draft.request.trim() || draft.request.length > 100} onClick={() => { if (subject !== draft.request.trim()) setDraft({ request: draft.request.trim(), parts: '', limitations: '', basis: '', reason: '' }); setSubject(draft.request.trim()); setResult(null); setStatus('idle'); setOperation(null); }}>{t.open}</Button></>}
    {!subject && <State title={t.empty} body={t.emptyBody}/>}
    {read.isLoading && <PageLoading label={t.loading}/>}
    {read.isError && <State kind="error" title={readDenied ? t.denied : t.unavailable} body={readDenied ? t.deniedBody : t.recovery}><Button onClick={() => void read.refetch()}>{t.retry}</Button></State>}
    {current && !read.isError && <>
      <p>{t.status}: {t[current.state as keyof typeof t] ?? t.missing}</p>
      {current.next_review_at && <p>{t.review}: <bdi>{formatDateTime(current.next_review_at, locale)}</bdi></p>}
      {scope && <dl className="bt-assessment-scope"><dt>{t.base}</dt><dd><bdi>{scope.base_id}</bdi></dd><dt>{t.caliber}</dt><dd><bdi>{scope.caliber_id}</bdi></dd><ScopeOptions organizationId={organizationId} options={scope.option_snapshots}/></dl>}
      <p className="bt-text">{t.next}: {nextActor(current, t)}</p>
      {current.next_action && <p>{t.nextAction}: {current.next_action === 'recover_catalog_receipt' ? t.recoverCatalog : t.assignmentPending}</p>}
      {current.escalation_at && <p>{t.escalation}: <bdi>{formatDateTime(current.escalation_at, locale)}</bdi></p>}
      {current.pending_reason && current.operation_id && <State title={t.pending} body={t.pendingBody}>
        <p className="bt-text">{t.operation}: <bdi>{shortReference(current.operation_id)}</bdi></p>
        <Button disabled={busy} onClick={() => void recoverOperation()}>{t.retry}</Button>
      </State>}
      <SavedAssessment current={current} embedded={embedded}/>
      <Select label={t.feasibility} value={feasibility} onValueChange={value => setFeasibility(value as Feasibility)}
        options={(['feasible', 'incompatible', 'parts_unavailable', 'manual'] as const).map(value => ({ value, label: t[value] }))}
        messages={{ ...selectMessages(t), placeholder: t.feasibility }}/>
      {(['parts', 'limitations', 'basis', 'reason'] as const).map(key => <Textarea key={key} label={t[key]} value={draft[key]} onValueChange={value => setDraft({ ...draft, [key]: value })}/>)}
      {(['claim', 'assess', 'release'] as const).map(kind => <Button key={kind} disabled={blocked} onClick={() => act(kind)}>{t[kind]}</Button>)}
    </>}
    {operation && <p className="bt-text">{t.operation}: <bdi>{shortReference(operation.operation_id)}</bdi></p>}
    {status !== 'idle' && <State kind={status === 'stale' ? 'error' : 'empty'} title={t[status]} body={status === 'saved' ? t.savedBody : status === 'pending' ? t.pendingBody : status === 'stale' ? t.staleBody : status === 'invalid' ? t.invalidBody : t.recovery}>
      {(status === 'pending' || status === 'unavailable') && operation && <Button disabled={busy} onClick={() => void send(operation)}>{t.retry}</Button>}
      {(status === 'stale' || status === 'saved') && <Button onClick={() => { setResult(null); setStatus('idle'); void read.refetch(); }}>{t.reload}</Button>}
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
  const picker = grants.length > 1 ? <BusinessPicker organizations={grants.map(grant => grant.organization_id)} value={selected} onChange={setBusiness}/> : null;
  return <AssessmentForm key={`${access.fingerprint}:${selected}`} organizationId={selected} picker={picker}/>;
}

export function SavedAssessment({ current, embedded = false }: { current: Current; embedded?: boolean }) {
  const locale = useLocale(), t = words[locale];
  if (!current.assessment_id) return null;
  const Heading = embedded ? 'h4' : 'h2';
  return <section className="bt-assessment-scope" aria-label={t.saved}><Heading>{t.saved}</Heading><dl>
    <dt>{t.assessment}</dt><dd><bdi>{shortReference(current.assessment_id)}</bdi> · {formatNumber(current.assessment_revision, locale)}</dd>
    <dt>{t.assessor}</dt><dd>{!current.assessor_id ? t.missing : current.assessor_id === current.actor_id ? t.you : t.colleague}</dd>
    <dt>{t.feasibility}</dt><dd>{current.feasibility ? t[current.feasibility] : t.missing}</dd>
    <dt>{t.parts}</dt><dd>{current.parts?.length ? current.parts.map((part, index) => <p key={index}><bdi>{part}</bdi></p>) : t.noParts}</dd>
    <dt>{t.limitations}</dt><dd><bdi>{current.limitations || t.missing}</bdi></dd>
    <dt>{t.basis}</dt><dd><bdi>{current.lead_time_basis || t.missing}</bdi></dd>
  </dl></section>;
}
