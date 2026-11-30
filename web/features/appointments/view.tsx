'use client';
import { useRef, useState } from 'react';
import type { Binding, Purpose, VisitSummary } from '@contracts/contracts-service/appointments';
import { Button, Card, CardHead, Input, Select, State, formatNumber } from '@beirut-time/ui/foundation';
import { useConfirm } from '../../../packages/ui/src/foundation/confirm';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { PageBody, PageFrame, PageHeader, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import { businessLabel } from '@/shell/business-name';
import { useSession, useSessionState } from '@/features/identity/session';
import { CareLinks, CareStart } from '@/features/care-start/start';
import { selectMessages } from '@/features/service-directory/select-messages';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { contextRead, visitsRead } from './api';
import { answerCommand, askCommand, movedOn, type Wanted } from './command';
import { SendNote, VisitCard, words } from './parts';
import { TIMES, timeLabel } from './times';
import { useVisitCommand } from './use-visit-command';
import { retryFailed } from '@/lib/retry';

const PURPOSES:Purpose[] = ['intake','assessment','fit','collection'];
const LENGTHS = [15,30,45,60,90,120];
const FRESH:Wanted = {purpose:'intake',date:'',time:'',minutes:30,instant:null};

export default function Appointments() {
  const session = useSession(), sessionState = useSessionState(), access = useAccessContext();
  const t = words[useLocale()];
  const person = session?.principal.actor.subject_id;
  return <PageFrame>
    <PageHeader title={t.title} lead={t.lead}/>
    <PageBody>
      {session && person && access.fingerprint
        ? <Mine key={access.fingerprint} fingerprint={access.fingerprint} person={person}/>
        : <CareStart page="appointments" signedIn={false} sessionState={sessionState} returnTo="/appointments"/>}
    </PageBody>
  </PageFrame>;
}

function Mine({fingerprint,person}:{fingerprint:string;person:string}) {
  const locale = useLocale(), t = words[locale];
  const context = usePageRead(contextRead(fingerprint)), visits = usePageRead(visitsRead(fingerprint));
  const [form,setForm] = useState<Wanted>(FRESH);
  const [editing,setEditing] = useState<VisitSummary|null>(null);
  const [confirm,question] = useConfirm();
  const [sent,setSent] = useState<''|'asked'|'cancelled'>('');
  const formPlace = useRef<HTMLDivElement>(null);
  const refresh = ()=>{void context.refetch();void visits.refetch();};
  const command = useVisitCommand(fingerprint,visit=>{
    setSent(visit.state === 'cancelled' ? 'cancelled' : 'asked');
    if (visit.state !== 'cancelled') {setForm(FRESH);setEditing(null);}
    refresh();
  },refresh);

  const error = context.error ?? visits.error;
  if (error instanceof ApiError && error.code === 'buyer_required') return <State title={t.buyerOnlyTitle} body={t.buyerOnly}/>;
  const down = <State kind="error" title={t.unavailableTitle} body={t.unavailableBody}><Button raised onClick={()=>void retryFailed(context,visits)}>{t.retry}</Button></State>;
  if (visits.isError && !visits.data) return down;
  if (!visits.data) return <PageLoading label={t.loading}/>;

  // Visits stay readable and cancellable when a new request cannot be offered.
  const binding:Binding|null = context.data?.binding ?? null, items = visits.data.items;
  const business = businessLabel(context.data?.business_name ?? '',locale);
  // A move always names the visit as it was opened; if that visit has changed, the customer reviews it first.
  const outdated = editing !== null && !command.locked && movedOn(editing,items);
  const startOver = ()=>{setEditing(null);setForm(FRESH);command.reset();};
  const change = (next:Partial<Wanted>)=>{setForm(current=>({...current,...next,instant:null}));setSent('');command.reset();};
  const ask = (instant:string|null)=>{
    if (!binding || !form.date || !form.time || outdated) return;
    setSent('');
    void command.send(askCommand(binding,{...form,instant},editing,()=>crypto.randomUUID()));
  };
  const repeated = command.state.step === 'refused' && command.state.code === 'repeated_time' ? command.state.choices : [];
  const open = (visit:VisitSummary)=>{
    const [date = '',time = ''] = visit.civil_time.split('T');
    setEditing(visit);change({purpose:visit.purpose,date,time:time.slice(0,5),minutes:visit.duration_minutes});
    formPlace.current?.scrollIntoView({block:'start'});
  };

  const cancel = async (visit:VisitSummary)=>{
    if (!await confirm({title:t.cancelTitle,description:t.cancelBody,confirmLabel:t.cancelYes,cancelLabel:t.cancelNo,destructive:true})) return;
    setSent('');void command.send(answerCommand(visit,person,'cancel',()=>crypto.randomUUID()));
  };

  return <AnswerArrival view="appointments">
    <div className="appointments-layout">
      <div ref={formPlace} className="appointments-column">
        {sent && <p className="notice" role="status">{sent === 'asked' ? t.sentNotice : t.cancelledNotice}</p>}
        <SendNote state={command.state} onRetry={command.retry}/>
        {!context.data
          ? !context.isError ? <PageLoading label={t.loading}/>
            : error instanceof ApiError && error.code === 'not_official' ? <State title={t.needBusinessTitle} body={t.notOfficial}><CareLinks/></State> : down
        : !binding ? <State title={t.needBusinessTitle} body={t.needBusinessBody}><CareLinks/></State>
        : <Card as="section">
          <CardHead title={editing ? t.changeTitle : t.formTitle} description={<>{t.with} <bdi>{business}</bdi></>}/>
          <form className="appointments-form" onSubmit={event=>{event.preventDefault();ask(null);}}>
            <Select label={t.purpose} messages={selectMessages(locale)} disabled={command.locked} value={form.purpose}
              onValueChange={value=>change({purpose:value as Purpose})} options={PURPOSES.map(value=>({value,label:t[value]}))}/>
            <div className="appointments-when">
              <Input label={t.date} type="date" dir="ltr" required disabled={command.locked} value={form.date} onValueChange={date=>change({date})}/>
              <Select label={t.time} required searchable messages={{...selectMessages(locale),placeholder:t.chooseTime}} disabled={command.locked}
                value={form.time || null} onValueChange={time=>change({time})}
                options={(form.time && !TIMES.includes(form.time) ? [form.time,...TIMES] : TIMES).map(value=>({value,label:timeLabel(value,locale)}))}/>
            </div>
            <Select label={t.duration} messages={selectMessages(locale)} disabled={command.locked} value={String(form.minutes)}
              onValueChange={value=>change({minutes:Number(value)})} options={LENGTHS.map(value=>({value:String(value),label:`${formatNumber(value,locale)} ${t.minutes}`}))}/>
            {outdated && <div className="notice" role="alert"><p>{t.movedOn}</p>
              <Button raised variant="outline" onClick={startOver}>{t.startAgain}</Button></div>}
            {repeated.length > 0 && <fieldset className="appointments-repeated"><legend>{t.repeated}</legend>
              {repeated.map((instant,index)=><Button raised key={instant} variant="outline" onClick={()=>ask(instant)}>
                {index === 0 ? t.beforeChange : t.afterChange} · {formatBeirutDateTime(instant,locale,t.zone)}</Button>)}
            </fieldset>}
            <div className="appointments-actions">
              <Button raised type="submit" busy={command.state.step === 'sending'} disabled={command.locked || outdated || !form.date || !form.time}>{editing ? t.sendChange : t.send}</Button>
              {editing && !outdated && <Button raised variant="outline" disabled={command.locked} onClick={startOver}>{t.keepTime}</Button>}
            </div>
          </form>
        </Card>}
      </div>
      <section className="appointments-column" aria-labelledby="appointments-mine">
        <h2 id="appointments-mine" className="bt-heading">{t.yourVisits}</h2>
        {items.length === 0 ? <State headingLevel={3} title={t.noneTitle} body={t.noneBody}/>
        : items.map(visit=><VisitCard key={visit.appointment_id} visit={visit} showBusiness>
          {visit.state !== 'cancelled' && <div className="appointments-actions">
            {binding?.organization_id === visit.organization_id && binding.subject_id === visit.subject_id
              && <Button raised variant="outline" disabled={command.locked} onClick={()=>open(visit)}>{t.change}</Button>}
            <Button raised variant="outline" disabled={command.locked} onClick={()=>void cancel(visit)}>{t.cancel}</Button>
          </div>}
        </VisitCard>)}
      </section>
    </div>
    {question}
  </AnswerArrival>;
}
