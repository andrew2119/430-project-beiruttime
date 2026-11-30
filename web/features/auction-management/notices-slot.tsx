'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { AnimatedList, Button, ButtonLink, Card, CardHead, RowSkeleton, State, formatDateTime } from '@beirut-time/ui/foundation';
import type { SlotContext } from '@/registry-types';
import { authenticatedRequest, useSession, useSessionState, refreshSession } from '@/features/identity/session';
import { displayMinor, errorCopy } from './api';
import en from './en.json';
import ar from './ar.json';
import type { BidNotice as Notice, OpenedBidNotice as Opened } from '@contracts/contracts-comms/bid-notices';
const base='/api/web/v1/communications/v1/bid-notices';
export default function BidNotices({locale}:SlotContext) {
  const session=useSession(); const sessionState=useSessionState();
  return <NoticesView key={session?.access_fingerprint??'signed-out'} locale={locale} session={session} sessionState={sessionState}/>;
}
function NoticesView({locale,session,sessionState}:Pick<SlotContext,'locale'>&{session:ReturnType<typeof useSession>;sessionState:ReturnType<typeof useSessionState>}) {
  const owner=session?.access_fingerprint;const t=locale==='ar'?ar:en;
  const [selected,setSelected]=useState<string|null>(null);
  const list=useQuery({queryKey:['bid-notices',owner],enabled:!!owner,queryFn:({signal})=>authenticatedRequest<{items:Notice[]}>(base,{signal,accessFingerprint:owner}),refetchInterval:5000,retry:false});
  const opened=useQuery({queryKey:['bid-notice-current',owner,selected],enabled:!!owner&&!!selected,queryFn:({signal})=>authenticatedRequest<Opened>(`${base}/${selected}`,{signal,accessFingerprint:owner}),retry:false});
  const date=(instant:string)=><time dateTime={instant}>{formatDateTime(instant,locale)}</time>;
  if(!session) return sessionState==='unavailable'?<Card className="auction-feature"><State title={t.unavailable} kind="error"><Button raised onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State></Card>:null;
  const current=opened.data?.current;
  return <Card className="auction-feature"><CardHead title={t.notices} icon={Bell}/>
    {list.isError?<State headingLevel={3} title={errorCopy(list.error,t)} kind="error"><Button raised onClick={()=>void list.refetch()}>{t.retry}</Button></State>
    :!list.data?<RowSkeleton media="none"/>
    :<AnimatedList scopeKey={session.access_fingerprint} className="auction-notices" items={list.data.items} getKey={notice=>notice.id} empty={<State headingLevel={3} title={t.noNotices} icon={Bell}/>}>
      {notice=><article className="auction-notice"><div><strong>{t[notice.kind]}</strong>
          <p>{notice.currency==='USD'?displayMinor(notice.current_minor,'USD',locale):t.legacy_currency_review} · {date(notice.created_at)}</p>
          {notice.inbox_delivery==='pending'&&<small>{t.deliveryPending}</small>}</div>
        <Button raised variant="outline" onClick={()=>{setSelected(notice.id);if(selected===notice.id) void opened.refetch();}}>{t.viewCurrent}</Button></article>}
    </AnimatedList>}
    {selected&&<div className="auction-notice-current" aria-live="polite"><p className="muted">{t.noticeOld}</p>
      {opened.isError?<p>{errorCopy(opened.error,t)}</p>
      :current?.currency==='USD'?<><p>{t.current}: {displayMinor(current.current_minor,current.currency,locale)} · {date(current.ends_at)}</p>
        <ButtonLink raised href={`/${locale}${opened.data!.notice.href}`}>{t.viewCurrent}</ButtonLink></>
      :<p>{opened.isFetching?t.pending:t.unavailable}</p>}</div>}
  </Card>;
}
