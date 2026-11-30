'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { CreditCard, Inbox, ReceiptText } from 'lucide-react';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useSession, useSessionState, refreshSession, signInHref } from '@/features/identity/session';
import { Button, ButtonLink, Card, ImageFrame, RowSkeleton, Segmented, State, formatAmount } from '@beirut-time/ui/foundation';
import { discoveryApi } from '@/features/discovery/api';
import identityEn from '@/features/identity/en.json';
import identityAr from '@/features/identity/ar.json';
import en from './en.json';
import ar from './ar.json';
export function useCopy() { const locale=useLocale(); return {locale,t:locale==='ar'?ar:en}; }
export function Loading() {
  const {t}=useCopy();
  return <div className="l14-wait" role="status" aria-label={t.loading} aria-busy="true"><RowSkeleton/><RowSkeleton/></div>;
}
export function Desk({children,title,intro,current,before}:{children:ReactNode;title:string;intro:string;current:'prices'|'inbox'|'buying';before?:ReactNode}) {
  const {locale,t}=useCopy(),labels={prices:t.allQuotes,inbox:t.inbox,buying:t.buying};
  const icons={prices:ReceiptText,inbox:Inbox,buying:CreditCard};
  const tabs=<Segmented label={t.eyebrow} value={current} locale={locale} options={(['prices','inbox','buying'] as const).map(path=>{const Icon=icons[path];return {value:path,label:labels[path],icon:<Icon/>,href:`/${locale}/${path}`};})}/>;
  return <PageFrame><PageHeader title={title} lead={intro} tabs={tabs}/><PageBody><div className="l14-desk">{before}{children}</div></PageBody></PageFrame>;
}
/** Restores the session once, then shows the sign-in wall or the private desk. */
export function PrivateGate({children,next,purpose}:{children:ReactNode;next:string;purpose:'prices'|'buying'}) {
  const session=useSession(),state=useSessionState(),{t}=useCopy();
  if(session) return children;
  if(state==='restoring') return <Loading/>;
  if(state==='unavailable') return <State kind="error" title={t.unavailableTitle} body={t.unavailable}><Button raised variant="outline" onClick={()=>void refreshSession().catch(()=>null)}>{t.retry}</Button></State>;
  return <SignInWall next={next} purpose={purpose}/>;
}
export type WallPurpose='prices'|'buying'|'offers'|'quotes'|'consent'|'seller'|'requests'|'security'|'data'|'questions';
const wallBody={prices:'wallPrices',buying:'wallBuying',offers:'wallOffers',quotes:'wallQuotes',consent:'wallConsent',seller:'wallSeller',requests:'wallRequests',security:'wallSecurity',data:'wallData',questions:'wallQuestions'} as const;
const listingId=/^[A-Za-z0-9_-]{1,64}$/;
type WallDetail=Awaited<ReturnType<typeof discoveryApi.detail>>;
/** The chosen watch's photo, name and price; nothing while the watch is being read, and a retry when that read fails. */
export function ChosenWatch({listing}:{listing?:string}) {
  const locale=useLocale();
  // Held with its listing, so a newly chosen watch never shows under the one before it.
  const [held,setHeld]=useState<{listing:string;detail:WallDetail}|null>(null);
  const detail=held&&held.listing===listing?held.detail:null;
  const [failed,setFailed]=useState<string|null>(null),[attempt,setAttempt]=useState(0),t=locale==='ar'?identityAr:identityEn;
  useEffect(()=>{
    if(!listing||!listingId.test(listing))return;
    const abort=new AbortController();
    discoveryApi.detail(listing,abort.signal).then(detail=>setHeld({listing,detail}),()=>{if(!abort.signal.aborted)setFailed(listing);});
    return ()=>abort.abort();
  },[listing,attempt]);
  if(!detail&&failed&&failed===listing)return <div className="flex flex-wrap items-center gap-2"><p className="bt-text">{t.wallWatchUnread}</p><Button raised variant="outline" size="sm" onClick={()=>{setFailed(null);setAttempt(value=>value+1);}}>{t.retry}</Button></div>;
  if(!detail)return null;
  // Worded as it is drawn, so a language switch rewords the watch already read.
  const photo=detail.thumbnail??detail.photos?.[0]??null;
  const watch={name:detail.title||`${detail.brand} ${detail.model}`,price:detail.price?formatAmount(detail.price.amount,locale,detail.price.currency,'')||null:null,photo:photo?{url:photo.url,alt:(locale==='ar'?photo.alt_ar:null)??photo.alt}:null};
  return <div className="flex items-center gap-4"><ImageFrame src={watch.photo?.url} alt={watch.photo?.alt??''} width={96} height={96} placeholder={<span aria-hidden="true"/>}/><div className="grid gap-1 min-w-0"><p className="bt-text font-semibold"><bdi>{watch.name}</bdi></p>{watch.price&&<p className="bt-text"><bdi>{watch.price}</bdi></p>}</div></div>;
}
/** The one sign-in wall. It names the chosen watch when there is one, says the account is free,
 * and both choices keep the return path. */
export function SignInWall({next,purpose,listing}:{next:string;purpose:WallPurpose;listing?:string}) {
  const locale=useLocale(),t=locale==='ar'?identityAr:identityEn,{t:pricing}=useCopy();
  const signIn=signInHref(next,locale);
  const choices=[{href:signIn.replace('/account?','/account?mode=register&'),label:t.register,variant:'default'},{href:signIn,label:t.signin,variant:'outline'}] as const;
  return <Card><section className="grid gap-4" aria-labelledby="sign-in-wall-title">
    <ChosenWatch listing={listing}/>
    <h2 id="sign-in-wall-title" className="bt-heading">{t.wallTitle}</h2>
    <p className="bt-text">{t[wallBody[purpose]]}</p>{listing&&<p className="bt-text">{t.wallWatch}</p>}
    <div className="flex flex-wrap gap-2">{choices.map(choice=><ButtonLink key={choice.variant} raised variant={choice.variant} href={choice.href}>{choice.label}</ButtonLink>)}{(purpose==='prices'||purpose==='buying')&&<ButtonLink raised variant="ghost" href={`/${locale}/help#help-buyer`}>{pricing.buyingHelp}</ButtonLink>}</div>
  </section></Card>;
}
/** The wall once the visitor is known to be signed out. While the session is still being restored,
 * or could not be, the page keeps what it passes in, which says so and offers the retry. */
export function GuestWall({children,next,purpose}:{children:ReactNode;next:string;purpose:WallPurpose}) {
  return useSessionState()==='signed-out'?<SignInWall next={next} purpose={purpose}/>:children;
}
/** One plain refusal: what happened, who can help, and Try again only when it can work. */
export function Failure({error,retry,next='/prices',fields}:{error:unknown;retry?:()=>void;next?:string;fields?:string}) {
  const {locale,t}=useCopy();
  if(!error) return null;
  const e=error instanceof ApiError?error:null;
  const local=error instanceof Error?error.message:'';
  const [title,body,canRetry]:[string,string,boolean]=local==='invalidMoney'?[t.checkTitle,t.invalidMoney,false]
    :e?.code==='quote_expired'||e?.code==='quote_binding_mismatch'?[t.reviewTitle,t.reviewCurrent,false]
    :e?.status===401?[t.signIn,t.unauthorized,false]
    :e?.status===403?[t.deniedTitle,t.forbidden,false]
    :e?.status===409?[t.conflictTitle,t.conflict,true]
    :e?.status===422||e?.status===400?[fields?t.checkTitle:t.checkEntryTitle,fields??t.checkFields,false]
    :[t.unavailableTitle,t.unavailable,true];
  return <State kind="error" headingLevel={3} title={title} body={body}>{e?.status===401?<ButtonLink raised href={signInHref(next,locale)}>{t.signIn}</ButtonLink>:canRetry&&retry&&<Button raised variant="outline" onClick={retry}>{t.retry}</Button>}</State>;
}
export function command(body:unknown,key:string,method='POST'):RequestInit { return {method,headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)}; }
