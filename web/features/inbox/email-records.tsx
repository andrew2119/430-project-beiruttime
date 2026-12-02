'use client';
import { useState } from 'react';
import { Mail } from 'lucide-react';
import type { Notice } from '@contracts/contracts-comms/inbox';
import type { Locale } from '@beirut-time/i18n';
import { Badge, Button, ButtonLink, Card, CardActions, CardHead, formatDateTime, RowSkeleton, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import { noticeAction, type OpenState } from './content';
import { DeskTabs, InboxGate, useNoticeOpener } from './shared';
import { inboxRead } from './reads';
import { emailCopy } from './email-copy';
import en from './en.json';
import ar from './ar.json';
import './canonical.css';

const LANGUAGES = ['en','ar'] as const;
const subjectOf = (language:Locale,kind:Notice['kind']) => kind==='case_update'?emailCopy[language].caseSubject:(language==='ar'?ar:en)[kind];

/** One notice written out as its email, in both languages whatever the page language is. */
export function EmailRecord({locale,notice,open,onOpen}:{locale:Locale;notice:Notice;open?:OpenState;onOpen:(notice:Notice)=>void}) {
  const copy=locale==='ar'?ar:en,words=emailCopy[locale],heading=`email-${notice.id}`;
  return <Card as="article" aria-labelledby={heading}><div className="l22-inbox-notice">
    <CardHead id={heading} icon={Mail} title={subjectOf(locale,notice.kind)} description={<>{words.recorded}: <time dateTime={notice.event_time}>{formatDateTime(notice.event_time,locale)}</time></>}/>
    <div className="l22-inbox-actions"><Badge tone="warning">{words.notSent}</Badge></div>
    {notice.sample&&<p className="bt-text">{copy.sampleNotice}</p>}
    {LANGUAGES.map(language=>{const email=emailCopy[language];return <section key={language} className="l22-email-part" lang={language} dir={language==='ar'?'rtl':'ltr'} aria-label={email.language}>
      <p className="bt-label">{email.language}</p>
      <p className="bt-text"><strong>{email.subject}: {subjectOf(language,notice.kind)}</strong></p>
      <p className="bt-text">{email.body[notice.kind]}</p>
      <p className="bt-description">{email.closing}</p>
    </section>;})}
    {open==='unreached'&&<p role="status" className="bt-text">{copy.openFailed}</p>}
    <CardActions>{notice.destination&&open!=='unserved'?<Button raised busy={open==='opening'} onClick={()=>onOpen(notice)}>{noticeAction(notice.kind,copy)}</Button>:<p className="bt-text">{copy.linkUnavailable}</p>}</CardActions>
  </div></Card>;
}

/** Reads the same notices as the inbox; nothing is stored or sent for these emails. */
function CurrentEmails({scope}:{scope:string}) {
  const locale=useLocale(),copy=locale==='ar'?ar:en,words=emailCopy[locale];
  const [cursors,setCursors]=useState<(string|null)[]>([null]);
  const inbox=usePageRead(inboxRead(scope,cursors[cursors.length-1])),{opens,open}=useNoticeOpener(scope);
  const retry=<Button raised busy={inbox.isFetching} onClick={()=>void inbox.refetch()}>{copy.retry}</Button>;
  if(inbox.error instanceof ApiError&&(inbox.error.status===401||inbox.error.status===403)) return <State kind="error" title={copy.accessDenied} body={copy.accessDeniedBody}>{retry}</State>;
  if(inbox.isPending) return <div role="status" aria-label={copy.loading} aria-busy="true"><RowSkeleton/><RowSkeleton/><RowSkeleton/></div>;
  const data=inbox.data,next=data?.next_cursor;
  return <div className="l22-inbox">
    <div className="l22-inbox-actions"><ButtonLink raised href={`/${locale}/inbox`} variant="outline">{words.back}</ButtonLink></div>
    {inbox.isError&&<State kind="error" title={copy.unavailable} body={copy.unavailableBody}>{retry}</State>}
    {data&&(data.items.length?data.items.map(notice=><EmailRecord key={notice.id} locale={locale} notice={notice} open={opens.get(notice.id)} onOpen={open}/>):<State title={words.empty} body={words.emptyBody}/>)}
    {(cursors.length>1||next)&&<nav className="l22-inbox-actions" aria-label={copy.pages}><Button raised variant="outline" disabled={cursors.length<2||inbox.isFetching} onClick={()=>setCursors(current=>current.slice(0,-1))}>{copy.previousPage}</Button><Button raised variant="outline" disabled={!next||inbox.isFetching} onClick={()=>{if(next)setCursors(current=>[...current,next]);}}>{copy.loadMore}</Button></nav>}
  </div>;
}

/** The sample emails of the signed-in person's inbox. */
export function EmailRecordsPage() {
  const words=emailCopy[useLocale()];
  return <PageFrame><PageHeader title={words.title} lead={words.lead} tabs={<DeskTabs/>}/><PageBody><InboxGate returnTo="/inbox/email">{scope=><CurrentEmails key={scope} scope={scope}/>}</InboxGate></PageBody></PageFrame>;
}
