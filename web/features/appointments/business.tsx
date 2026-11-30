'use client';
import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { VisitSummary } from '@contracts/contracts-service/appointments';
import { Button, ButtonLink, Select, State } from '@beirut-time/ui/foundation';
import { useConfirm } from '../../../packages/ui/src/foundation/confirm';
import { PageBody, PageFrame, PageHeader, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { businessLabel } from '@/shell/business-name';
import { signInHref, useSession, useSessionState } from '@/features/identity/session';
import { workspaceNamesRead } from '@/features/brand-decisions/read';
import { selectMessages } from '@/features/service-directory/select-messages';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { businessVisitsRead } from './api';
import { answerCommand } from './command';
import { SendNote, VisitCard, words } from './parts';
import { useVisitCommand } from './use-visit-command';

export default function BusinessAppointments() {
  const locale = useLocale(), t = words[locale], router = useRouter(), params = useSearchParams();
  const session = useSession(), sessionState = useSessionState(), access = useAccessContext();
  // Only the businesses the person works for, and a linked one only when it is among them.
  const organizations = session?.principal.organization_grants
    .filter(grant=>grant.roles.some(role=>role === 'dealer' || role === 'brand')).map(grant=>grant.organization_id) ?? [];
  const staff = !!session && !!access.fingerprint && organizations.length > 0;
  const asked = params.get('organization_id'), own = session?.principal.actor.organization_id;
  const organization = asked && organizations.includes(asked) ? asked : own && organizations.includes(own) ? own : organizations.length === 1 ? organizations[0] : '';
  const names = usePageRead(staff ? workspaceNamesRead(organizations.join(',')) : null);
  const label = (id:string,index:number)=>{
    const name = names.data?.items.find(item=>item.id === id)?.public_name;
    return name ? businessLabel(name,locale) : `${t.business} ${index + 1}`;
  };
  return <PageFrame>
    <PageHeader title={t.businessTitle} lead={t.businessLead}
      tools={staff && organizations.length > 1 ? <div className="appointments-business"><Select label={t.business} messages={{...selectMessages(locale),placeholder:t.chooseBusiness}}
        value={organization || null} options={organizations.map((id,index)=>({value:id,label:label(id,index)}))}
        onValueChange={id=>router.push(`/${locale}/business/appointments?organization_id=${encodeURIComponent(id)}`)}/></div> : undefined}/>
    <PageBody>
      {!session ? (sessionState === 'restoring' ? <PageLoading label={t.loading}/>
          : <State title={t.staffSignIn} body={t.staffOnly}><ButtonLink raised href={signInHref('/business/appointments',locale)}>{t.signIn}</ButtonLink></State>)
        : !staff ? <State title={t.staffOnlyTitle} body={t.staffOnly}/>
        : !organization ? <State title={t.chooseBusiness} body={t.chooseBusinessBody}/>
        : <Requests key={`${access.fingerprint}:${organization}`} fingerprint={access.fingerprint!} organization={organization} person={session.principal.actor.subject_id}/>}
    </PageBody>
  </PageFrame>;
}

function Requests({fingerprint,organization,person}:{fingerprint:string;organization:string;person:string}) {
  const t = words[useLocale()];
  const visits = usePageRead(businessVisitsRead(fingerprint,organization));
  const [confirm,question] = useConfirm();
  const [done,setDone] = useState<''|'confirmed'|'cancelled'>('');
  const refresh = ()=>{void visits.refetch();};
  const command = useVisitCommand(fingerprint,visit=>{setDone(visit.state === 'confirmed' ? 'confirmed' : 'cancelled');refresh();},refresh);
  const answer = (visit:VisitSummary,kind:'confirm'|'cancel')=>{setDone('');void command.send(answerCommand(visit,person,kind,()=>crypto.randomUUID()));};
  const cancel = async (visit:VisitSummary)=>{
    if (await confirm({title:t.cancelTitle,description:t.refuseBody,confirmLabel:t.cancelYes,cancelLabel:t.cancelNo,destructive:true})) answer(visit,'cancel');
  };
  if (visits.error instanceof ApiError && visits.error.status === 403) return <State title={t.noAccessTitle} body={t.noAccess}/>;
  if (visits.isError && !visits.data) return <State kind="error" title={t.unavailableTitle} body={t.unavailableBody}><Button raised onClick={refresh}>{t.retry}</Button></State>;
  if (!visits.data) return <PageLoading label={t.loading}/>;
  return <AnswerArrival view="business-appointments">
    <div className="appointments-column">
      {done && <p className="notice" role="status">{done === 'confirmed' ? t.confirmedNotice : t.cancelledNotice}</p>}
      <SendNote state={command.state} onRetry={command.retry}/>
      {visits.data.items.length === 0 ? <State title={t.staffNoneTitle} body={t.staffNoneBody}/>
      : <div className="appointments-grid">{visits.data.items.map(visit=><VisitCard key={visit.appointment_id} visit={visit} showBusiness={false}>
        {visit.state !== 'cancelled' && <div className="appointments-actions">
          {visit.state === 'requested' && <Button raised disabled={command.locked} onClick={()=>answer(visit,'confirm')}>{t.confirm}</Button>}
          <Button raised variant="outline" disabled={command.locked} onClick={()=>void cancel(visit)}>{visit.state === 'requested' ? t.refuse : t.cancel}</Button>
        </div>}
      </VisitCard>)}</div>}
    </div>
    {question}
  </AnswerArrival>;
}
