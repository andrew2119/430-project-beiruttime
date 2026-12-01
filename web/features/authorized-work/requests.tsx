'use client';
import { useState } from 'react';
import { requestReference } from './reference';
import { Button, Card, Skeleton, State, formatDateTime } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { usePageRead } from '@/lib/page-speed/read';
import { requestsRead, diagnosesRead, jobsRead } from './read';
import RequestDiagnosis from './diagnosis';
import { copyFor, isAccessDenied, workStatus } from './words';

/** Customers who chose this shop on the services page. The shop is not told who they are. */
export default function CustomerRequests({ fingerprint, organization }: { fingerprint: string; organization: string }) {
  const locale = useLocale(); const t = copyFor(locale);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const page = usePageRead(requestsRead(fingerprint, organization, cursors.at(-1) ?? null));
  const asked = (page.data?.items ?? []).filter(row => row.purpose !== 'customization').map(row => row.id).join(',');
  const diagnoses = usePageRead(asked ? diagnosesRead(fingerprint, organization, asked) : null);
  // The newest jobs, the same page the jobs list opens on: a request the customer accepted has become one of them.
  const jobs = usePageRead(jobsRead(fingerprint, organization, null));
  // Either refusal wins over whatever was loaded or being written.
  if (isAccessDenied(page.error) || isAccessDenied(diagnoses.error)) return null;
  if (page.isPending && !page.data) return <State kind="loading" title={t.requests} body={t.requestsLoading}/>;
  if (page.isError || !page.data) return <State kind="error" title={t.requests} body={t.requestsUnavailable}><Button raised onClick={() => void page.refetch()}>{t.retry}</Button></State>;
  return <section aria-label={t.requests} className="bt-work-jobs">
    <h2 className="bt-heading">{t.requests}</h2>
    {page.data.items.length === 0 ? <State title={t.requestsEmpty} body={t.requestsEmptyBody} headingLevel={3}/> : <ul>
      {page.data.items.map(request => { const job = jobs.data?.items.find(row => row.request_id === request.id); return <li key={request.id}><Card>
        <h3 className="bt-heading">{request.purpose === 'customization' ? t.requestPersonal : t.requestService}</h3>
        <p className="bt-text">{t.requestDate}: <time dateTime={request.chosen_at}>{formatDateTime(request.chosen_at, locale)}</time></p>
        <p className="bt-text">{t.reference}: <bdi>{requestReference(request.id)}</bdi></p>
        {job ? <><p className="bt-text">{t.requestBecameJob}</p><p className="bt-text"><strong>{t[workStatus(job)]}</strong></p></>
          : request.purpose === 'customization' ? <p className="bt-text">{t.requestPersonalNext}</p>
          : diagnoses.data ? <RequestDiagnosis fingerprint={fingerprint} organization={organization} request={request.id}
              revision={request.revision} saved={diagnoses.data.items.find(row => row.case_id === request.id)}
              onSaved={() => { void page.refetch(); void diagnoses.refetch(); }}/>
          : diagnoses.isError ? <State kind="error" title={t.diagnosisText} body={t.requestsUnavailable} headingLevel={3}><Button raised onClick={() => void diagnoses.refetch()}>{t.retry}</Button></State>
          : <Skeleton/>}
      </Card></li>; })}
    </ul>}
    {(cursors.length > 1 || page.data.next_after) && <div className="bt-work-pages">
      {cursors.length > 1 && <Button raised variant="outline" onClick={() => setCursors(cursors.slice(0, -1))}>{t.previousRequests}</Button>}
      {page.data.next_after && <Button raised variant="outline" disabled={page.isFetching} onClick={() => setCursors([...cursors, page.data?.next_after ?? null])}>{t.moreRequests}</Button>}
    </div>}
  </section>;
}
