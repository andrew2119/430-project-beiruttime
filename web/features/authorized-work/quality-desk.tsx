'use client';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, Card, State, formatDateTime } from '@beirut-time/ui/foundation';
import { PageHeader, PageFrame, PageBody } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { useSession } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { qualityRead } from './read';
import { WORK_PERMISSIONS, WorkJobs, useWorkJobs } from './view';
import BusinessSelect from './business-select';
import { chooseBusiness, useChosenBusiness } from '@/shell/business-choice';
import Quality from './quality';
import { JobHistory } from './history';
import SignedOut from './signed-out';
import { copyFor, comma, jobKind } from './words';

/** The shop's finished work, one job at a time, for the staff member who checks it. */
export default function QualityDesk() {
  const locale = useLocale(); const t = copyFor(locale);
  const session = useSession(), access = useAccessContext(), params = useSearchParams();
  const organizations = session?.principal.organization_grants
    ?.filter(grant => grant.permissions.some(permission => WORK_PERMISSIONS.includes(permission)))
    .map(grant => grant.organization_id) ?? [];
  const [business, setBusiness] = useState(params.get('organization_id') ?? '');
  // The business the link names or the person picks here, else the one last chosen on a business page.
  const chosen = useChosenBusiness();
  const selected = organizations.includes(business) ? business : chosen && organizations.includes(chosen) ? chosen : organizations[0];
  const named = organizations.includes(business) ? business : '';
  useEffect(() => { if (named) chooseBusiness(named); }, [named]);
  // A link opens its job directly, only inside the business it names.
  const linked = selected && selected === params.get('organization_id') ? (params.get('job') ?? '').slice(0, 36) : '';
  const query = params.toString();
  return <PageFrame><PageHeader title={t.qualityPageTitle}/><PageBody>
    {!session ? <SignedOut next={query ? `/business/quality?${query}` : '/business/quality'} body={t.qualityGuest}/>
      : !access.fingerprint || !selected ? <State title={t.noBusiness} body={t.noBusinessBody} kind="error"/> : <>
        <BusinessSelect id="quality-business" organizations={organizations} value={selected} onValueChange={setBusiness}/>
        <QualityJobs key={`${access.fingerprint}:${selected}`} fingerprint={access.fingerprint} organization={selected} initialJob={linked}/>
      </>}
  </PageBody></PageFrame>;
}

export function QualityJobs({ fingerprint, organization, initialJob = '' }: { fingerprint: string; organization: string; initialJob?: string }) {
  const locale = useLocale(); const t = copyFor(locale);
  const [selected, setSelected] = useState(initialJob);
  const jobs = useWorkJobs(fingerprint, organization);
  const standing = usePageRead(selected ? qualityRead(fingerprint, organization, selected) : null);
  const job = jobs.page.data?.items.find(row => row.id === selected);
  // The opened job sits above the list, so opening one further down brings it into view.
  const opened = useRef<HTMLDivElement>(null);
  useEffect(() => { if (selected) opened.current?.focus(); }, [selected]);
  return <>
    {selected ? <div ref={opened} tabIndex={-1} className="bt-work-opened"><Card>
      {job && <p className="bt-text"><strong>{t[jobKind(job.order_kind)]}{comma(locale)}<time dateTime={job.created_at}>{formatDateTime(job.created_at, locale)}</time></strong></p>}
      <JobHistory key={`history:${selected}`} fingerprint={fingerprint} organization={organization} job={selected} revision={standing.data?.revision}/>
      <Quality key={selected} fingerprint={fingerprint} organization={organization} job={selected} standing={standing} disabled={false}
        onRecorded={() => { void standing.refetch(); void jobs.page.refetch(); }}/>
      <Button raised variant="outline" onClick={() => setSelected('')}>{t.qualityClose}</Button>
    </Card></div> : <p className="bt-text">{t.qualityAbout}</p>}
    <Card><WorkJobs list={jobs} disabled={false} opened={selected} onOpen={setSelected}/></Card>
  </>;
}
