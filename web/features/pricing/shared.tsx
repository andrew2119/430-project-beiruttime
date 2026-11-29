'use client';
import { useEffect, useState } from 'react';
import { CreditCard, Inbox, ReceiptText } from 'lucide-react';
import { PageHeader, PageLayout } from '@/shell/page-header';
import { LoadingRows } from '@beirut-time/ui';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { useSession, useSessionState, refreshSession, signInHref } from '@/features/identity/session';
import { BidiReference, Button, ButtonLink, Card, HeaderTabs } from '@beirut-time/ui';
import { ImageFrame, formatAmount } from '@beirut-time/ui/foundation';
import { discoveryApi } from '@/features/discovery/api';
import identityEn from '@/features/identity/en.json';
import identityAr from '@/features/identity/ar.json';
import en from './en.json';
import ar from './ar.json';
export function useCopy() { const locale=useLocale(); return {locale,t:locale==='ar'?ar:en}; }
export function Desk({children,title,intro,current}:{children:React.ReactNode;title:string;intro:string;current:'prices'|'inbox'|'buying'}) {
  const {locale,t}=useCopy();
  return <PageLayout className="l07"><PageHeader title={title} count={intro} tag={<span className="hx-tag">{t.eyebrow}</span>} nav={<WorkspaceTabs current={current} locale={locale} labels={{prices:t.allQuotes,inbox:t.inbox,buying:t.buying}} label={t.eyebrow}/>}/>{children}</PageLayout>;
}
/** Shared tabs retain locale-aware links and keyboard semantics. */
function WorkspaceTabs({current,locale,labels,label}:{current:'prices'|'inbox'|'buying';locale:string;labels:Record<'prices'|'inbox'|'buying',string>;label:string}) {
  const icons={prices:ReceiptText,inbox:Inbox,buying:CreditCard};
  return <HeaderTabs nav label={label} value={current} onChange={()=>{}} items={(['prices','inbox','buying'] as const).map(path=>({id:path,label:labels[path],icon:icons[path],href:`/${locale}/${path}`}))}/>;
}
export function PrivateGate({children,next,purpose}:{children:React.ReactNode;next:string;purpose:'prices'|'buying'}) {
  const session=useSession(),{t}=useCopy();
  const [checked,setChecked]=useState(false),[restoreError,setRestoreError]=useState<unknown>(null);
  useEffect(()=>{if(session)return;let active=true;void refreshSession().then(()=>{if(active){setRestoreError(null);setChecked(true);}}).catch(error=>{if(active){setRestoreError(error);setChecked(true);}});return()=>{active=false;};},[session]);
  if(!session&&!checked) return <Card><LoadingRows label={t.loading}/></Card>;
  if(!session) return <><SignInWall next={next} purpose={purpose}/><Failure error={restoreError} retry={()=>{setRestoreError(null);setChecked(false);void refreshSession().then(()=>setChecked(true)).catch(error=>{setRestoreError(error);setChecked(true);});}}/></>;
  return children;
}
export type WallPurpose='prices'|'buying'|'offers'|'quotes'|'consent'|'seller'|'requests';
const wallBody={prices:'wallPrices',buying:'wallBuying',offers:'wallOffers',quotes:'wallQuotes',consent:'wallConsent',seller:'wallSeller',requests:'wallRequests'} as const;
const listingId=/^[A-Za-z0-9_-]{1,64}$/;
type WallWatch={name:string;price:string|null;photo:{url:string;alt:string}|null};
/** The one sign-in wall. It names the chosen watch when there is one, says the account is free,
 * and both choices keep the return path. */
export function SignInWall({next,purpose,listing}:{next:string;purpose:WallPurpose;listing?:string}) {
  const locale=useLocale(),t=locale==='ar'?identityAr:identityEn;
  const [watch,setWatch]=useState<WallWatch|null>(null);
  useEffect(()=>{
    if(!listing||!listingId.test(listing))return;
    const abort=new AbortController();
    discoveryApi.detail(listing,abort.signal).then(detail=>{
      const photo=detail.thumbnail??detail.photos?.[0]??null;
      setWatch({name:detail.title||`${detail.brand} ${detail.model}`,price:detail.price?formatAmount(detail.price.amount,locale,t.currency,'')||null:null,photo:photo?{url:photo.url,alt:(locale==='ar'?photo.alt_ar:null)??photo.alt}:null});
    },()=>undefined);
    return ()=>abort.abort();
  },[listing,locale,t.currency]);
  const signIn=signInHref(next,locale);
  const choices=[{href:signIn.replace('/account?','/account?mode=register&'),label:t.register,variant:'default'},{href:signIn,label:t.signin,variant:'outline'}] as const;
  return <Card className="l07-stack"><section className="grid gap-4" aria-labelledby="sign-in-wall-title">
    {watch&&<div className="flex items-center gap-4"><ImageFrame src={watch.photo?.url} alt={watch.photo?.alt??''} width={96} height={96} placeholder={<span aria-hidden="true"/>}/><div className="grid gap-1 min-w-0"><p className="font-semibold"><bdi>{watch.name}</bdi></p>{watch.price&&<p><bdi>{watch.price}</bdi></p>}</div></div>}
    <h2 id="sign-in-wall-title">{t.wallTitle}</h2>
    <p>{t[wallBody[purpose]]}</p>{listing&&<p>{t.wallWatch}</p>}
    <div className="flex flex-wrap gap-2">{choices.map(choice=><ButtonLink key={choice.variant} chonk variant={choice.variant} href={choice.href}>{choice.label}</ButtonLink>)}</div>
  </section></Card>;
}
/** The wall once the visitor is known to be signed out. While the session is still being restored,
 * or could not be, the page keeps what it passes in, which says so and offers the retry. */
export function GuestWall({children,next,purpose}:{children:React.ReactNode;next:string;purpose:WallPurpose}) {
  return useSessionState()==='signed-out'?<SignInWall next={next} purpose={purpose}/>:children;
}
export function Failure({error,retry}:{error:unknown;retry?:()=>void}) {
  const {locale,t}=useCopy();
  if(!error) return null;
  const e=error instanceof ApiError?error:null;
  const message=e?(e.code==='quote_expired'||e.code==='quote_binding_mismatch'?t.reviewCurrent:e.status===401?t.unauthorized:e.status===403?t.forbidden:e.status===409?t.conflict:e.status===422||e.status===400?t.checkFields:t.unavailable):error instanceof Error&&error.message==='invalidMoney'?t.invalidMoney:error instanceof Error&&error.message==='invalidReference'?t.invalidReference:t.unavailable;
  return <div role="alert" className="l07-error"><p>{message}</p>{e?.requestId&&<small>{t.support}: <BidiReference>{e.requestId}</BidiReference></small>}<div className="l07-actions">{e?.status===401?<ButtonLink href={signInHref('/prices',locale)}>{t.signIn}</ButtonLink>:retry&&<Button chonk size="sm" variant="outline" onClick={retry}>{t.retry}</Button>}</div></div>;
}
export function command(body:unknown,key:string,method='POST'):RequestInit { return {method,headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)}; }
