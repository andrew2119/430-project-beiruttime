'use client';

import { useState } from 'react';
import { Button, ButtonLink, Card, State, StatusBadge, formatDateTime } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { useSession } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import { jobsRead, type Job, type JobKind } from './api';
import { AssessmentForm, ASSESS } from './view';
import BusinessSelect from '../authorized-work/business-select';
import { requestReference } from '../authorized-work/reference';
import { words } from './copy';
import './styles.css';

// The service decides what each business may see; these grants only decide whether to ask at all.
export const JOB_PERMISSIONS = [ASSESS, 'business.records.read', 'intake.read'];

export function BusinessJobs() {
  const session = useSession(), access = useAccessContext(), locale = useLocale(), t = words[locale];
  const grants = session?.principal.organization_grants?.filter(grant => grant.permissions.some(permission => JOB_PERMISSIONS.includes(permission))) ?? [];
  const [business, setBusiness] = useState('');
  if (!grants.length || !access.fingerprint) return null;
  const selected = grants.some(grant => grant.organization_id === business) ? business : grants[0].organization_id;
  return <Card className="bt-jobs"><h2>{t.jobs}</h2><p className="bt-text">{t.jobsLead}</p>
    <BusinessSelect id="business-jobs-business" organizations={grants.map(grant => grant.organization_id)} value={selected} onValueChange={setBusiness}/>
    <JobsList key={`${access.fingerprint}:${selected}`} fingerprint={access.fingerprint} business={selected}/>
  </Card>;
}

export function JobsList({ fingerprint, business }: { fingerprint: string; business: string }) {
  const locale = useLocale(), t = words[locale];
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [opened, setOpened] = useState<string | null>(null);
  const page = usePageRead(jobsRead(fingerprint, business, cursors.at(-1) ?? null));
  const denied = page.error instanceof ApiError && [401, 403].includes(page.error.status);
  const date = (value: string) => formatDateTime(value, locale);
  const label = (job: Job) => String(t[job.status as keyof typeof t] ?? t.missing);
  const move = (next: (string | null)[]) => { setOpened(null); setCursors(next); };
  if (denied) return <State kind="error" title={t.jobsDenied} body={t.jobsDeniedBody}/>;
  if (page.isPending && !page.data) return <State kind="loading" title={t.jobs} body={t.jobsLoading}/>;
  if (page.isError || !page.data) return <State kind="error" title={t.jobsUnavailable} body={t.jobsUnavailableBody}><Button raised onClick={() => void page.refetch()}>{t.retry}</Button></State>;
  const items = page.data.items, kinds = page.data.kinds;
  // The empty message names only the kinds this caller may see; a dealer, for example, sees intake requests and work only.
  const sees = (kind: JobKind) => kinds.includes(kind);
  const other = !sees('assessment') && !sees('intake') ? null : sees('assessment') === sees('intake') ? t.jobsEmptyBody : sees('assessment') ? t.jobsEmptyAssessment : t.jobsEmptyIntake;
  const emptyBody = !sees('work') ? other ?? t.jobsEmptyBody : other ? `${other} ${t.jobsEmptyWorkToo}` : t.jobsEmptyWork;
  return <section aria-label={t.jobs} className="bt-jobs-list">
    <p className="bt-text">{t.jobsNoName}</p>
    {items.length === 0 ? <State title={t.jobsEmpty} body={emptyBody}/> : <ul>
      {items.map(job => {
        // An assessment is a customer request, so it carries the short code the work pages show; other jobs go by their date.
        const code = job.kind === 'assessment' ? requestReference(job.id) : null;
        const named = code ?? date(job.date);
        return <li key={`${job.kind}:${job.id}`} className="bt-job">
        <dl>
          <dt>{t.jobStatus}</dt><dd><StatusBadge tone="neutral">{job.kind === 'assessment' ? t.kindAssessment : job.kind === 'work' ? t.kindWork : t.kindIntake}</StatusBadge> {label(job)}</dd>
          {code && <><dt>{t.jobReference}</dt><dd><bdi>{code}</bdi></dd></>}
          <dt>{t.jobDate}</dt><dd><time dateTime={job.date}>{date(job.date)}</time></dd>
        </dl>
        {job.kind === 'assessment' && <Button raised variant="outline" aria-expanded={opened === job.id} aria-label={`${opened === job.id ? t.closeJob : t.openJob}: ${named}`}
          onClick={() => setOpened(opened === job.id ? null : job.id)}>{opened === job.id ? t.closeJob : t.openJob}</Button>}
        {job.kind === 'work' && <ButtonLink raised variant="outline" aria-label={`${t.openWork}: ${named}`}
          href={`/business/work?organization_id=${encodeURIComponent(business)}&job=${encodeURIComponent(job.id)}`}>{t.openWork}</ButtonLink>}
        {job.kind === 'assessment' && opened === job.id && <AssessmentForm key={job.id} organizationId={business} initialSubject={job.id} embedded/>}
      </li>; })}
    </ul>}
    <div className="bt-jobs-pages">
      <Button raised variant="outline" disabled={page.isFetching} onClick={() => void page.refetch()}>{t.refresh}</Button>
      {cursors.length > 1 && <Button raised variant="outline" onClick={() => move(cursors.slice(0, -1))}>{t.previous}</Button>}
      {page.data.next_cursor && <Button raised variant="outline" disabled={page.isFetching} onClick={() => move([...cursors, page.data?.next_cursor ?? null])}>{t.more}</Button>}
    </div>
  </section>;
}
