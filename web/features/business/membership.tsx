'use client';
import { useState } from 'react';
import { useBusinessRead } from './reads';
import { Button, Card, Checkbox, Input, MiddleTruncate, State, formatNumber, verbatim } from '@beirut-time/ui/foundation';
import type { StaffMember, StaffWorkspace } from '@contracts/contracts-identity/businesses/workspace_v2';
import { useAccessContext } from '@/shell/access-context';
import { PageControls } from './pagination';
import { businessRequest } from './transport';
import { BusinessLoading, Feedback, Select, text, useCopy, Workspace, capabilityLabel } from './components';
import { PlatformMemberships, usePlatformMembershipAccess } from './platform-membership';
import { accessDenied, PendingRecovery, CommandForm, useCommandSnapshot, usePendingCommands, type PendingChange } from './command-form';
import { useLocale } from '@/shell/locale-context';
import { businessLabel } from '@/shell/business-name';
import { useMyBusinesses } from './mine';
import { ActionForm, ColleagueFinder, type FoundPerson } from './colleague-finder';
const ordinary = ['business.stock.write', 'business.jobs.write', 'business.records.read'];

/** Changes one colleague's access, or gives a confirmed new person their first access. */
export function StaffEditor({ data, member, person, refresh, onCancel, busy=false, onPending }: {data: StaffWorkspace; member?: StaffMember; person?: FoundPerson; refresh: () => void; onCancel?: () => void; busy?: boolean; onPending?: PendingChange}) {
  const t = useCopy();
  const [permissions, setPermissions] = useState(member?.permissions ?? []);
  const locale = useLocale();
  const others = data.replacements.filter(item => item.subject_id !== member?.subject_id);
  // Two people who share a name are told apart by their email, or by their place in this list.
  const replacementLabel = (item: (typeof others)[number], index: number) => {
    const name = item.display_name ?? t.unnamedColleague;
    if (others.every(other => other === item || (other.display_name ?? t.unnamedColleague) !== name)) return name;
    const email = data.items.find(row => row.subject_id === item.subject_id)?.email;
    return `${name} (${email ? verbatim(email) : formatNumber(index + 1, locale)})`;
  };
  return <Card>
    <h2><bdi>{member ? member.display_name ?? t.unnamedColleague : person?.display_name}</bdi></h2>
    {(member?.email ?? person?.email) && <p><MiddleTruncate text={member?.email ?? person?.email ?? ''} kind="email"/></p>}
    <p>{member ? t[member.state] : t.grantAction}</p>
    <CommandForm disabled={busy} onPending={onPending} onComplete={refresh} submit={(form, operation) => {
      const replacement = data.replacements.find(item => item.subject_id === text(form, 'replacement'));
      return operation.send('/v2/business-staff/commands', {
        actor_id: data.actor_id, subject_id: member?.subject_id ?? person?.id,
        organization_id: data.organization_id, expected_revision: member?.revision ?? 0,
        kind: text(form, 'kind'), permissions: permissions.filter(permission => ordinary.includes(permission) && data.ceiling.includes(permission)), reason: text(form, 'reason'),
        ceiling_revision: data.ceiling_revision,
        job_revisions: Object.fromEntries(data.jobs.map(job => [job.job_id, job.revision])),
        replacement_id: replacement?.subject_id ?? null, replacement_revision: replacement?.revision ?? null,
      });
    }}>
      <Select name="kind" label={t.decision} options={[
        {value:'grant',label:t.grantAction}, ...(member ? [{value:'suspend',label:t.suspend},{value:'remove',label:t.remove}] : []),
      ]} />
      {ordinary.filter(permission => data.ceiling.includes(permission)).map(permission => <Checkbox key={permission}
        label={capabilityLabel(permission,t)} checked={permissions.includes(permission)}
        onCheckedChange={checked => setPermissions(values => checked ? [...values,permission] : values.filter(value => value !== permission))} />)}
      <Select name="replacement" label={t.replacement} options={[
        {value:'',label:t.noReplacement}, ...others.map((item, index) => ({value:item.subject_id,label:replacementLabel(item, index)})),
      ]} />
      <Input name="reason" label={t.reason} required />
    </CommandForm>
    {onCancel && <ActionForm busy={busy} label={t.searchAgain} onAction={onCancel} quiet />}
  </Card>;
}
export default function Memberships() {
  const t = useCopy(), locale = useLocale(), access = useAccessContext();
  const [business, setBusiness] = useState(''), [page, setPage] = useState(1);
  const [person, setPerson] = useState<FoundPerson | null>(null);
  const {busy, onPending: setBusy, recovery} = usePendingCommands();
  const mine = useMyBusinesses(), platformTeam = usePlatformMembershipAccess();
  const owned = (mine.data?.items ?? []).filter(item => item.role === 'owner');
  const query = useBusinessRead({
    queryKey: ['business-v2','staff',access.fingerprint,business,page],
    queryFn: () => businessRequest<StaffWorkspace>(`/v2/business-staff/workspaces/${encodeURIComponent(business)}?page=${page}&page_size=25`),
    enabled: !!business, retry: false,
  });
  const data = useCommandSnapshot(
    query.isError || query.data?.organization_id !== business ? undefined : query.data,
    busy, access.fingerprint, accessDenied(query.error),
  );
  // A person is shown by the name the workspace read carries, never by an account reference.
  const personName = (id: string) => id === data?.actor_id ? t.yourself
    : [...(data?.items ?? []), ...(data?.replacements ?? [])].find(person => person.subject_id === id)?.display_name ?? t.unnamedColleague;
  return <Workspace title={t.membership} intro={t.staffHelp}>
    {mine.isLoading && <BusinessLoading />}
    <Feedback error={mine.error} />
    {mine.data && (owned.length ? <Card><form className="business-form" onSubmit={event => {
      event.preventDefault(); if (busy) return; setPage(1); setPerson(null); setBusiness(text(new FormData(event.currentTarget),'business'));
    }}><Select name="business" label={t.ownedBusiness} options={owned.map(item => ({value:item.id,label:businessLabel(item.name,locale)}))} />
      <Button raised type="submit" disabled={busy}>{t.openStaff}</Button></form></Card>
      // The platform team changes access with the tool below, so the owner advice is not for them.
      : !platformTeam && <State title={t.noOwnedBusiness} body={t.noOwnedBusinessHelp} />)}
    {business && <Button raised variant="outline" disabled={busy} onClick={() => void query.refetch()}>{t.reload}</Button>}
    {business && query.isPending && <BusinessLoading />}
    <Feedback error={query.error} />
    {busy && !data ? <PendingRecovery recovery={recovery} onPending={setBusy} refresh={() => void query.refetch()} /> : null}
    {data && <>
      <p>{t.ceiling}: {data.ceiling.map(permission => capabilityLabel(permission,t)).join(' · ')}</p>
      <p>{t.replacementHelp}</p>
      {data.jobs.map((job, index) => <p key={job.job_id}>{t.jobLabel} {formatNumber(index + 1,locale)} · {t.responsible}: <bdi>{personName(job.responsible_id)}</bdi></p>)}
      {!data.can_manage ? <State title={t.forbidden} body={t.noAuthority} /> : !data.responsibilities_current ? <State kind="error" title={t.unavailable} body={t.replacementHelp} /> : <>
        {person ? <StaffEditor key={`${business}:new:${person.id}:${data.ceiling_revision}`} data={data} person={person} busy={busy} onPending={setBusy}
          refresh={() => { setPerson(null); void query.refetch(); }} onCancel={() => setPerson(null)} /> : <ColleagueFinder key={`${business}:find`} data={data} busy={busy} onConfirm={setPerson} />}
        {data.items.filter(member => member.ordinary && member.subject_id !== data.actor_id).map(member => <StaffEditor
          key={`${business}:${member.subject_id}:${member.revision}:${data.ceiling_revision}`} data={data} member={member} busy={busy} onPending={setBusy} refresh={() => void query.refetch()} />)}
      </>}
      {data.items.length === 0 && <State title={t.noMembers} body="" />}
      <PageControls answer={data} change={setPage} disabled={busy} />
    </>}
    <PlatformMemberships />
  </Workspace>;
}
