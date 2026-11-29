'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CreditCard, Inbox as InboxIcon, ReceiptText } from 'lucide-react';
import type { BusinessNotice, Notice } from '@contracts/contracts-comms/inbox';
import { Button, ButtonLink, State } from '@beirut-time/ui/foundation';
import { HeaderTabs, PageFrame, PageHeader, PageBody } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import { authenticatedRequest, refreshSession, signInHref, useSession } from '@/features/identity/session';
import { BusinessInboxContent, InboxContent, noticePath, type NoticeAction, type OpenState } from './content';
import { businessInboxBase, businessInboxRead, careJobBusinesses, inboxBase, inboxRead, noticePreferencesRead } from './reads';
import en from './en.json';
import ar from './ar.json';
import { InboxRecovery } from './recovery';
import './canonical.css';

/** Holds one unresolved command per inbox, with its exact request and operation key, until it is confirmed or refused. */
function useInboxOperations(scope:string,refresh:()=>Promise<void>) {
  const [pending,setPending]=useState(false),[failed,setFailed]=useState(false),[refused,setRefused]=useState(false);
  const operationKeys=useRef(new Map<string,string>()),recovery=useRef(new InboxRecovery()),active=useRef(true);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const perform=async(action:()=>Promise<void>)=>{
    const operation=recovery.current;
    if(operation.busy||(operation.current&&operation.current!==action))return;
    setPending(true);setFailed(false);setRefused(false);
    const result=await operation.run(action);
    if(active.current){
      setFailed(result==='uncertain');setRefused(result==='refused');
      if(result==='confirmed'||result==='refused')await refresh();
      if(active.current)setPending(false);
    }
  };
  const command=async(path:string,body:unknown,identity:string,method='POST')=>{
    if(!operationKeys.current.has(identity))operationKeys.current.set(identity,crypto.randomUUID());
    await authenticatedRequest(path,{accessFingerprint:scope,method,headers:{'Content-Type':'application/json','Idempotency-Key':operationKeys.current.get(identity)!},body:JSON.stringify(body)});
  };
  const retry=()=>{if(recovery.current.current)void perform(recovery.current.current);};
  return {pending,failed,refused,active,perform,command,retry};
}

function CurrentInbox({scope}:{scope:string}) {
  const locale=useLocale(),router=useRouter(),currentLocale=useRef(locale);
  useEffect(()=>{currentLocale.current=locale;},[locale]);
  const [cursors,setCursors]=useState<(string|null)[]>([null]);
  const inbox=usePageRead(inboxRead(scope,cursors[cursors.length-1])),preferences=usePageRead(noticePreferencesRead(scope));
  const [opens,setOpens]=useState<ReadonlyMap<string,OpenState>>(new Map()),lastOpened=useRef('');
  const refresh=async()=>{await inbox.refetch();await preferences.refetch();};
  const {pending,failed,refused,active,perform,command,retry}=useInboxOperations(scope,refresh);
  const mark=(notice:Notice,action:NoticeAction)=>void perform(()=>command(`${inboxBase}/${notice.id}/${action}`,{expected_revision:notice.revision},`${notice.id}:${notice.revision}:${action}`));
  const preference=(enabled:boolean)=>{if(preferences.data){const revision=preferences.data.revision;void perform(()=>command(inboxBase+'/preferences',{optional_enabled:enabled,expected_revision:revision},`preferences:${revision}:${enabled}`,'PUT'));}};
  // Opening only reads where a notice leads, so what goes wrong stays on that notice and blocks nothing else.
  const open=(notice:Notice)=>void (async()=>{
    const show=(state?:OpenState)=>{if(active.current)setOpens(current=>{const next=new Map(current);if(state)next.set(notice.id,state);else next.delete(notice.id);return next;});};
    lastOpened.current=notice.id;
    show('opening');
    try {
      const result=await authenticatedRequest<{url:string}>(`${inboxBase}/${notice.id}/destination`,{accessFingerprint:scope});
      const path=noticePath(result.url);
      show(path?undefined:'unserved');
      // Only the notice pressed last moves the page.
      if(path&&active.current&&lastOpened.current===notice.id)router.push(`/${currentLocale.current}${path}`);
    } catch {show('unreached');}
  })();
  const denied=[inbox.error,preferences.error].some(error=>error instanceof ApiError&&(error.status===401||error.status===403));
  return <InboxContent locale={locale} scope={scope} status={denied?'denied':inbox.isPending?'loading':inbox.isError?'unavailable':'ready'} data={inbox.data} preferences={preferences.data} preferencesUnavailable={preferences.isError} opens={opens} pending={pending} failed={failed} refused={refused} refreshing={inbox.isFetching||preferences.isFetching} hasPrevious={cursors.length>1} onRefresh={()=>void refresh()} onPrevious={()=>setCursors(current=>current.slice(0,-1))} onNext={cursor=>setCursors(current=>[...current,cursor])} onPreference={preference} onMark={mark} onOpen={open} onRetry={retry}/>;
}

/** The shared inbox of one business, shown to staff whose session holds business.jobs.write for it; the server rechecks on every request. */
function BusinessNotices({scope,organizationId,showReference}:{scope:string;organizationId:string;showReference:boolean}) {
  const locale=useLocale();
  const [cursors,setCursors]=useState<(string|null)[]>([null]);
  const inbox=usePageRead(businessInboxRead(scope,organizationId,cursors[cursors.length-1]));
  const refresh=async()=>{await inbox.refetch();};
  const {pending,failed,refused,perform,command,retry}=useInboxOperations(scope,refresh);
  const mark=(notice:BusinessNotice,action:NoticeAction)=>void perform(()=>command(`${businessInboxBase(organizationId)}/${notice.id}/${action}`,{expected_revision:notice.revision},`${organizationId}:${notice.id}:${notice.revision}:${action}`));
  const denied=inbox.error instanceof ApiError&&(inbox.error.status===401||inbox.error.status===403);
  return <BusinessInboxContent locale={locale} scope={scope} organizationId={organizationId} showReference={showReference} status={denied?'denied':inbox.isPending?'loading':inbox.isError?'unavailable':'ready'} data={inbox.data} pending={pending} failed={failed} refused={refused} refreshing={inbox.isFetching} hasPrevious={cursors.length>1} onRefresh={()=>void refresh()} onPrevious={()=>setCursors(current=>current.slice(0,-1))} onNext={cursor=>setCursors(current=>[...current,cursor])} onMark={mark} onRetry={retry}/>;
}

/** The buying desk's three tabs, kept on the inbox it opens. */
function DeskTabs({locale,copy}:{locale:string;copy:typeof en}) {
  const icons={prices:ReceiptText,inbox:InboxIcon,buying:CreditCard},labels={prices:copy.tabPrices,inbox:copy.tabInbox,buying:copy.tabBuying};
  return <HeaderTabs nav label={copy.tabsLabel} value="inbox" onChange={()=>{}} items={(['prices','inbox','buying'] as const).map(path=>({id:path,label:labels[path],icon:icons[path],href:`/${locale}/${path}`}))}/>;
}

/** Uses the existing root cache and shell on the personal inbox route. */
export function CanonicalInboxPage() {
  const locale=useLocale(),copy=locale==='ar'?ar:en,session=useSession();
  const [restored,setRestored]=useState(false),[restoreFailed,setRestoreFailed]=useState(false);
  const restore=()=>{setRestoreFailed(false);void refreshSession().then(()=>setRestored(true)).catch(()=>{setRestored(true);setRestoreFailed(true);});};
  useEffect(()=>{let active=true;if(!session)void refreshSession().then(()=>{if(active)setRestored(true);}).catch(()=>{if(active){setRestored(true);setRestoreFailed(true);}});return()=>{active=false;};},[session]);
  return <PageFrame><PageHeader title={copy.inboxTitle} lead={copy.inboxIntro} tabs={<DeskTabs locale={locale} copy={copy}/>}/><PageBody>{session?<><CurrentInbox key={session.access_fingerprint} scope={session.access_fingerprint}/>{careJobBusinesses(session.principal.organization_grants).map((organizationId,_,all)=><BusinessNotices key={session.access_fingerprint+':'+organizationId} scope={session.access_fingerprint} organizationId={organizationId} showReference={all.length>1}/>)}</>:restoreFailed?<State kind="error" title={copy.unavailable} body={copy.unavailableBody}><Button onClick={restore}>{copy.retry}</Button></State>:!restored?<State kind="loading" title={copy.loading} body={copy.loadingBody}/>:<State title={copy.signIn} body={copy.signInBody}><ButtonLink href={signInHref('/inbox',locale)}>{copy.signIn}</ButtonLink></State>}</PageBody></PageFrame>;
}
