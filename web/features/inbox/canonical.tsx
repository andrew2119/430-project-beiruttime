'use client';
import { useEffect, useRef, useState } from 'react';
import type { BusinessNotice, Notice } from '@contracts/contracts-comms/inbox';
import { PageFrame, PageHeader, PageBody } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import { BusinessInboxContent, InboxContent, type NoticeAction } from './content';
import { DeskTabs, InboxGate, useNoticeOpener } from './shared';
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
  return {pending,failed,refused,perform,command,retry};
}

function CurrentInbox({scope}:{scope:string}) {
  const locale=useLocale(),{opens,open}=useNoticeOpener(scope);
  const [cursors,setCursors]=useState<(string|null)[]>([null]);
  const inbox=usePageRead(inboxRead(scope,cursors[cursors.length-1])),preferences=usePageRead(noticePreferencesRead(scope));
  const refresh=async()=>{await inbox.refetch();await preferences.refetch();};
  const {pending,failed,refused,perform,command,retry}=useInboxOperations(scope,refresh);
  const mark=(notice:Notice,action:NoticeAction)=>void perform(()=>command(`${inboxBase}/${notice.id}/${action}`,{expected_revision:notice.revision},`${notice.id}:${notice.revision}:${action}`));
  const preference=(enabled:boolean)=>{if(preferences.data){const revision=preferences.data.revision;void perform(()=>command(inboxBase+'/preferences',{optional_enabled:enabled,expected_revision:revision},`preferences:${revision}:${enabled}`,'PUT'));}};
  const denied=[inbox.error,preferences.error].some(error=>error instanceof ApiError&&(error.status===401||error.status===403));
  return <InboxContent locale={locale} scope={scope} status={denied?'denied':inbox.isPending?'loading':inbox.isError?'unavailable':'ready'} data={inbox.data} preferences={preferences.data} preferencesUnavailable={preferences.isError} opens={opens} pending={pending} failed={failed} refused={refused} refreshing={inbox.isFetching||preferences.isFetching} hasPrevious={cursors.length>1} onRefresh={()=>void refresh()} onPrevious={()=>setCursors(current=>current.slice(0,-1))} onNext={cursor=>setCursors(current=>[...current,cursor])} onPreference={preference} onMark={mark} onOpen={open} onRetry={retry}/>;
}

/** The shared inbox of one business, shown to staff whose session holds business.jobs.write for it; the server rechecks on every request. */
function BusinessNotices({scope,organizationId,ordinal}:{scope:string;organizationId:string;ordinal:number|null}) {
  const locale=useLocale();
  const [cursors,setCursors]=useState<(string|null)[]>([null]);
  const inbox=usePageRead(businessInboxRead(scope,organizationId,cursors[cursors.length-1]));
  const refresh=async()=>{await inbox.refetch();};
  const {pending,failed,refused,perform,command,retry}=useInboxOperations(scope,refresh);
  const mark=(notice:BusinessNotice,action:NoticeAction)=>void perform(()=>command(`${businessInboxBase(organizationId)}/${notice.id}/${action}`,{expected_revision:notice.revision},`${organizationId}:${notice.id}:${notice.revision}:${action}`));
  const denied=inbox.error instanceof ApiError&&(inbox.error.status===401||inbox.error.status===403);
  return <BusinessInboxContent locale={locale} scope={scope} organizationId={organizationId} ordinal={ordinal} status={denied?'denied':inbox.isPending?'loading':inbox.isError?'unavailable':'ready'} data={inbox.data} pending={pending} failed={failed} refused={refused} refreshing={inbox.isFetching} hasPrevious={cursors.length>1} onRefresh={()=>void refresh()} onPrevious={()=>setCursors(current=>current.slice(0,-1))} onNext={cursor=>setCursors(current=>[...current,cursor])} onMark={mark} onRetry={retry}/>;
}

/** Uses the existing root cache and shell on the personal inbox route. */
export function CanonicalInboxPage() {
  const locale=useLocale(),copy=locale==='ar'?ar:en,session=useSession();
  const businesses=careJobBusinesses(session?.principal.organization_grants??[]);
  return <PageFrame><PageHeader title={copy.inboxTitle} lead={copy.inboxIntro} tabs={<DeskTabs/>}/><PageBody><InboxGate returnTo="/inbox">{scope=><><CurrentInbox key={scope} scope={scope}/>{businesses.map((organizationId,index,all)=><BusinessNotices key={scope+':'+organizationId} scope={scope} organizationId={organizationId} ordinal={all.length>1?index+1:null}/>)}</>}</InboxGate></PageBody></PageFrame>;
}
