'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, ButtonLink, Select, State } from '@beirut-time/ui/foundation';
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
import { businessCleaningRead, sendBusinessCleaning } from './api';
import { businessCopy } from './business-copy';
import { RequestCard } from './business-card';
import { refusalOf, type BusinessSend } from './business-quote';

export default function BusinessCleaning() {
  const locale = useLocale(), t = businessCopy[locale], router = useRouter(), params = useSearchParams();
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
    <PageHeader title={t.title} lead={t.lead}
      tools={staff && organizations.length > 1 ? <div className="cleaning-business"><Select label={t.business} messages={{...selectMessages(locale),placeholder:t.chooseBusiness}}
        value={organization || null} options={organizations.map((id,index)=>({value:id,label:label(id,index)}))}
        onValueChange={id=>router.push(`/${locale}/business/cleaning?organization_id=${encodeURIComponent(id)}`)}/></div> : undefined}/>
    <PageBody>
      {!session ? (sessionState === 'restoring' ? <PageLoading label={t.loading}/>
          : <State title={t.signInTitle} body={t.staffOnly}><ButtonLink raised href={signInHref('/business/cleaning',locale)}>{t.signIn}</ButtonLink></State>)
        : !staff ? <State title={t.staffOnlyTitle} body={t.staffOnly}/>
        : !organization ? <State title={t.chooseBusiness} body={t.chooseBusinessBody}/>
        : <Requests key={`${access.fingerprint}:${organization}`} fingerprint={access.fingerprint!} organization={organization}/>}
    </PageBody>
  </PageFrame>;
}

type Sending = {step:'idle'} | {step:'sending';send:BusinessSend} | {step:'unsure';send:BusinessSend}
  | {step:'refused';message:string} | {step:'saved';kind:BusinessSend['kind']};

function Requests({fingerprint,organization}:{fingerprint:string;organization:string}) {
  const locale = useLocale(), t = businessCopy[locale];
  const requests = usePageRead(businessCleaningRead(fingerprint,organization));
  const [sending,setSending] = useState<Sending>({step:'idle'});
  const active = useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const refresh = ()=>requests.refetch();
  // An unanswered change is sent again exactly as it was, so it is never recorded twice.
  async function send(change:BusinessSend) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;setSending({step:'sending',send:change});
    try {
      await sendBusinessCleaning(change,organization,fingerprint,controller.signal);
      await refresh();
      if (!controller.signal.aborted) setSending({step:'saved',kind:change.kind});
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = refusalOf(t,error);
      if (message === null) setSending({step:'unsure',send:change});
      else {setSending({step:'refused',message});void refresh();}
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  if (requests.error instanceof ApiError && requests.error.status === 403) return <State title={t.noAccessTitle} body={t.noAccess}/>;
  if (requests.isError && !requests.data) return <State kind="error" title={t.unavailableTitle} body={t.unavailableBody}><Button raised onClick={()=>void refresh()}>{t.retry}</Button></State>;
  if (!requests.data) return <PageLoading label={t.loading}/>;
  const locked = sending.step === 'sending' || sending.step === 'unsure';
  return <AnswerArrival view="business-cleaning">
    <div className="cleaning-column">
      {sending.step === 'saved' && <p className="notice" role="status">{sending.kind === 'quote' ? t.saved : t.approved}</p>}
      {sending.step === 'refused' && <p className="notice" role="alert">{sending.message}</p>}
      {sending.step === 'unsure' && <div className="notice" role="alert"><p>{t.unsure}</p><Button raised onClick={()=>void send(sending.send)}>{t.sendAgain}</Button></div>}
      {!requests.data.offers && <div className="notice" role="status"><p>{t.notOffered}</p>
        <ButtonLink raised variant="outline" href={`/${locale}/services`}>{t.editProfile}</ButtonLink></div>}
      {requests.data.items.length === 0 ? requests.data.offers && <State title={t.noneTitle} body={t.noneBody}/>
      : <div className="cleaning-grid">{requests.data.items.map(item=><RequestCard
          key={`${item.request_id}:${item.revision}:${item.quote?.quote_id ?? ''}`} item={item} viewer={requests.data!.viewer_id}
          locked={locked} onSend={change=>void send(change)}/>)}</div>}
    </div>
  </AnswerArrival>;
}
