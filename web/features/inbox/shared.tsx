'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { CreditCard, Inbox as InboxIcon, ReceiptText } from 'lucide-react';
import type { Notice } from '@contracts/contracts-comms/inbox';
import { Button, ButtonLink, Segmented, State } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { authenticatedRequest, refreshSession, signInHref, useSession } from '@/features/identity/session';
import { noticePath, type OpenState } from './content';
import { inboxBase } from './reads';
import en from './en.json';
import ar from './ar.json';

/** The buying desk's three tabs, kept on the inbox pages it opens. */
export function DeskTabs() {
  const locale=useLocale(),copy=locale==='ar'?ar:en;
  const icons={prices:ReceiptText,inbox:InboxIcon,buying:CreditCard},labels={prices:copy.tabPrices,inbox:copy.tabInbox,buying:copy.tabBuying};
  return <Segmented label={copy.tabsLabel} value="inbox" locale={locale==='ar'?'ar':'en'} options={(['prices','inbox','buying'] as const).map(path=>{const Icon=icons[path];return {value:path,label:labels[path],icon:<Icon/>,href:`/${locale}/${path}`};})}/>;
}

/** Shows a private inbox page to its signed-in person, and says what is missing to anyone else. */
export function InboxGate({returnTo,children}:{returnTo:string;children:(scope:string)=>ReactNode}) {
  const locale=useLocale(),copy=locale==='ar'?ar:en,session=useSession();
  const [restored,setRestored]=useState(false),[restoreFailed,setRestoreFailed]=useState(false);
  const restore=()=>{setRestoreFailed(false);void refreshSession().then(()=>setRestored(true)).catch(()=>{setRestored(true);setRestoreFailed(true);});};
  useEffect(()=>{let active=true;if(!session)void refreshSession().then(()=>{if(active)setRestored(true);}).catch(()=>{if(active){setRestored(true);setRestoreFailed(true);}});return()=>{active=false;};},[session]);
  if(session) return <>{children(session.access_fingerprint)}</>;
  if(restoreFailed) return <State kind="error" title={copy.unavailable} body={copy.unavailableBody}><Button raised onClick={restore}>{copy.retry}</Button></State>;
  if(!restored) return <State kind="loading" title={copy.loading} body={copy.loadingBody}/>;
  return <State title={copy.signIn} body={copy.signInBody}><ButtonLink raised href={signInHref(returnTo,locale)}>{copy.signIn}</ButtonLink></State>;
}

/** Opens the page a notice leads to. Opening only reads where it leads, so what goes wrong stays on that
 * notice and blocks nothing else. */
export function useNoticeOpener(scope:string) {
  const locale=useLocale(),router=useRouter(),currentLocale=useRef(locale),active=useRef(true),lastOpened=useRef('');
  const [opens,setOpens]=useState<ReadonlyMap<string,OpenState>>(new Map());
  useEffect(()=>{currentLocale.current=locale;},[locale]);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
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
  return {opens,open};
}
