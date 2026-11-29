'use client';

import { useState } from 'react';
import { Button, ButtonLink, Card, Select, State, StatusBadge } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { useSession } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import { jobsRead, type Job, type JobKind } from './api';
import { AssessmentForm, ASSESS, selectMessages } from './view';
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
    {grants.length > 1 && <Select label={t.business} value={selected} onValueChange={setBusiness} messages={selectMessages(t)}
      options={grants.map(grant => ({ value: grant.organization_id, label: grant.organization_id }))}/>}
    <JobsList key={`${access.fingerprint}:${selected}`} fingerprint={access.fingerprint} business={selected}/>
  </Card>;
}

export function JobsList({ fingerprint, business }: { fingerprint: string; business: string }) {
  const locale = useLocale(), t = words[locale];
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [opened, setOpened] = useState<string | null>(null);
  const page = usePageRead(jobsRead(fingerprint, business, cursors.at(-1) ?? null));
  const denied = page.error instanceof ApiError && [401, 403].includes(page.error.status);
  const date = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Beirut' }).format(new Date(value));
  const label = (job: Job) => String(t[job.status as keyof typeof t] ?? t.missing);
  const move = (next: (string | null)[]) => { setOpened(null); setCursors(next); };
  if (denied) return <State kind="error" title={t.jobsDenied} body={t.jobsDeniedBody}/>;
  if (page.isPending && !page.data) return <State kind="loading" title={t.jobs} body={t.jobsLoading}/>;
  if (page.isError || !page.data) return <State kind="error" title={t.jobsUnavailable} body={t.jobsUnavailableBody}><Button onClick={() => void page.refetch()}>{t.retry}</Button></State>;
  const items = page.data.items, kinds = page.data.kinds;
  // The empty message names only the kinds this caller may see; a dealer, for example, sees intake requests and work only.
  const sees = (kind: JobKind) => kinds.includes(kind);
  const other = !sees('assessment') && !sees('intake') ? null : sees('assessment') === sees('intake') ? t.jobsEmptyBody : sees('assessment') ? t.jobsEmptyAssessment : t.jobsEmptyIntake;
  const emptyBody = !sees('work') ? other ?? t.jobsEmptyBody : other ? `${other} ${t.jobsEmptyWorkToo}` : t.jobsEmptyWork;
  return <section aria-label={t.jobs} className="bt-jobs-list">
    <p className="bt-text">{t.jobsNoName}</p>
    {items.length === 0 ? <State title={t.jobsEmpty} body={emptyBody}/> : <ul>
      {items.map(job => <li key={`${job.kind}:${job.id}`} className="bt-job">
        <dl>
          <dt>{t.jobStatus}</dt><dd><StatusBadge tone="neutral">{job.kind === 'assessment' ? t.kindAssessment : job.kind === 'work' ? t.kindWork : t.kindIntake}</StatusBadge> {label(job)}</dd>
          <dt>{t.jobReference}</dt><dd><bdi>{job.reference}</bdi></dd>
          <dt>{t.jobDate}</dt><dd><time dateTime={job.date}>{date(job.date)}</time></dd>
        </dl>
        {job.kind === 'assessment' && <Button variant="outline" aria-expanded={opened === job.id} aria-label={`${opened === job.id ? t.closeJob : t.openJob}: ${job.reference}`}
          onClick={() => setOpened(opened === job.id ? null : job.id)}>{opened === job.id ? t.closeJob : t.openJob}</Button>}
        {job.kind === 'work' && <ButtonLink variant="outline" aria-label={`${t.openWork}: ${job.reference}`}
          href={`/business/work?organization_id=${encodeURIComponent(business)}&job=${encodeURIComponent(job.id)}`}>{t.openWork}</ButtonLink>}
        {job.kind === 'assessment' && opened === job.id && <AssessmentForm key={job.id} organizationId={business} initialSubject={job.id} embedded/>}
      </li>)}
    </ul>}
    <div className="bt-jobs-pages">
      <Button variant="outline" disabled={page.isFetching} onClick={() => void page.refetch()}>{t.refresh}</Button>
      {cursors.length > 1 && <Button variant="outline" onClick={() => move(cursors.slice(0, -1))}>{t.previous}</Button>}
      {page.data.next_cursor && <Button variant="outline" disabled={page.isFetching} onClick={() => move([...cursors, page.data?.next_cursor ?? null])}>{t.more}</Button>}
    </div>
  </section>;
}
