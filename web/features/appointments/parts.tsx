'use client';
import type { ReactNode } from 'react';
import type { VisitSummary } from '@contracts/contracts-service/appointments';
import { Button, Card, CardHead, Facts, StatusBadge, formatNumber } from '@beirut-time/ui/foundation';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { useLocale } from '@/shell/locale-context';
import { businessLabel } from '@/shell/business-name';
import en from './en.json';
import ar from './ar.json';
import type { SendState } from './use-visit-command';

export type Copy = typeof en;
export const words:Record<'en'|'ar',Copy> = {en,ar};
const TONE = {requested:'warning',confirmed:'success',cancelled:'neutral'} as const;

/** A refusal in plain words. Unknown codes fall back to one honest sentence. */
export function refusal(t:Copy,code:string) {
  const known:Record<string,string> = {
    slot_conflict:t.slotTaken,confirmation_conflict:t.alreadyAnswered,elapsed:t.timePassed,missing_time:t.timeMissing,
    appointment_exists:t.alreadyBooked,already_requested:t.alreadyRequested,choice_changed:t.changed,stale_revision:t.changed,instant_mismatch:t.changed,
    duplicate_conflict:t.changed,cancelled:t.alreadyCancelled,too_many_visits:t.tooMany,not_official:t.notOfficial,
    denied:t.denied,not_found:t.changed,invalid_request:t.checkDetails,request_too_large:t.checkDetails,
    buyer_required:t.buyerOnly,
  };
  return known[code] ?? t.failed;
}

/** What happened to the last change: nothing, still unknown, or refused. */
export function SendNote({state,onRetry}:{state:SendState;onRetry:()=>void}) {
  const t = words[useLocale()];
  if (state.step === 'unsure') return <div className="notice" role="alert"><p>{t.unsure}</p><Button raised onClick={onRetry}>{t.retry}</Button></div>;
  if (state.step === 'refused' && state.code !== 'repeated_time') return <p className="notice" role="alert">{refusal(t,state.code)}</p>;
  return null;
}

export function VisitCard({visit,showBusiness,children}:{visit:VisitSummary;showBusiness:boolean;children?:ReactNode}) {
  const locale = useLocale(), t = words[locale];
  // On the night the clocks go back one clock time happens twice: say which of the two this is.
  const ahead = Date.parse(`${visit.civil_time.slice(0,16)}:00Z`) - Date.parse(visit.instant);
  const which = !visit.repeated_time_confirmed ? '' : ahead > 2.5 * 3_600_000 ? t.beforeChange : t.afterChange;
  return <Card as="article" className="appointments-visit">
    <CardHead headingLevel={3} title={t[visit.purpose]} status={<StatusBadge tone={TONE[visit.state]}>{t[visit.state]}</StatusBadge>}/>
    <Facts items={[
      ...(showBusiness ? [{key:'business',label:t.business,value:<bdi>{businessLabel(visit.business_name,locale)}</bdi>}] : []),
      {key:'time',label:t.when,value:<><time dateTime={visit.instant}>{formatBeirutDateTime(visit.instant,locale,t.zone)}</time>{which && ` · ${which}`}</>},
      {key:'length',label:t.duration,value:`${formatNumber(visit.duration_minutes,locale)} ${t.minutes}`},
    ]}/>
    {children}
  </Card>;
}
