'use client';
import type { ReactNode } from 'react';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { HeaderTabs, PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useSession, useSessionState, refreshSession, signInHref } from '@/features/identity/session';
import { Button, ButtonLink, RowSkeleton, State } from '@beirut-time/ui/foundation';
import en from './en.json';
import ar from './ar.json';
export function useCopy() { const locale=useLocale(); return {locale,t:locale==='ar'?ar:en}; }
export function Loading() {
  const {t}=useCopy();
  return <div className="l14-wait" role="status" aria-label={t.loading} aria-busy="true"><RowSkeleton/><RowSkeleton/></div>;
}
export function Desk({children,title,intro,current,before}:{children:ReactNode;title:string;intro:string;current:'prices'|'inbox'|'buying';before?:ReactNode}) {
  const {locale,t}=useCopy(),labels={prices:t.allQuotes,inbox:t.inbox,buying:t.buying};
  const tabs=<HeaderTabs nav label={t.eyebrow} value={current} onChange={()=>{}} items={(['prices','inbox','buying'] as const).map(path=>({id:path,label:labels[path],href:`/${locale}/${path}`}))}/>;
  return <PageFrame><PageHeader title={title} lead={intro} tabs={tabs}/><PageBody><div className="l14-desk">{before}{children}</div></PageBody></PageFrame>;
}
/** Restores the session once, then shows sign-in or the private desk. */
export function PrivateGate({children,next}:{children:ReactNode;next:string}) {
  const session=useSession(),state=useSessionState(),{locale,t}=useCopy();
  if(session) return children;
  if(state==='restoring') return <Loading/>;
  if(state==='unavailable') return <State kind="error" title={t.unavailableTitle} body={t.unavailable}><Button raised variant="outline" onClick={()=>void refreshSession().catch(()=>null)}>{t.retry}</Button></State>;
  return <State title={t.signIn} body={t.signInBody}><ButtonLink raised href={signInHref(next,locale)}>{t.signIn}</ButtonLink><ButtonLink raised variant="outline" href={`/${locale}/help#help-buyer`}>{t.buyingHelp}</ButtonLink></State>;
}
/** One plain refusal: what happened, who can help, and Try again only when it can work. */
export function Failure({error,retry,next='/prices'}:{error:unknown;retry?:()=>void;next?:string}) {
  const {locale,t}=useCopy();
  if(!error) return null;
  const e=error instanceof ApiError?error:null;
  const local=error instanceof Error?error.message:'';
  const [title,body,canRetry]:[string,string,boolean]=local==='invalidMoney'?[t.checkTitle,t.invalidMoney,false]
    :local==='invalidReference'?[t.checkTitle,t.invalidReference,false]
    :e?.code==='quote_expired'||e?.code==='quote_binding_mismatch'?[t.reviewTitle,t.reviewCurrent,false]
    :e?.status===401?[t.signIn,t.unauthorized,false]
    :e?.status===403?[t.deniedTitle,t.forbidden,false]
    :e?.status===409?[t.conflictTitle,t.conflict,true]
    :e?.status===422||e?.status===400?[t.checkTitle,t.checkFields,false]
    :[t.unavailableTitle,t.unavailable,true];
  return <State kind="error" headingLevel={3} title={title} body={body}>{e?.status===401?<ButtonLink raised href={signInHref(next,locale)}>{t.signIn}</ButtonLink>:canRetry&&retry&&<Button raised variant="outline" onClick={retry}>{t.retry}</Button>}</State>;
}
export function command(body:unknown,key:string,method='POST'):RequestInit { return {method,headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)}; }
