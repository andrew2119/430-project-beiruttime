'use client';
import { useState, type ReactNode } from 'react';
import { useLocale } from '@/shell/locale-context';
import { PageBody, PageFrame, PageHeader, HeaderTabs } from '@/shell/foundation/page';
import { useSession, useSessionState, refreshSession, signInHref } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { Button, ButtonLink, Radio, RowSkeleton, State, formatDateTime } from '@beirut-time/ui/foundation';
import type { Locale } from '@beirut-time/i18n';
import { validReference } from './money';
import { unconfirmedWrite } from './quote-commands';
import en from './quote-en.json';
import ar from './quote-ar.json';

export function useQuoteCopy(){ const locale=useLocale();return {locale,t:locale==='ar'?ar:en}; }
/** Fills `{name}` slots in a dictionary sentence. */
export function fill(text:string,values:Record<string,string>){return text.replace(/\{(\w+)\}/g,(slot,name:string)=>values[name]??slot);}
export function QuoteLoading(){
 const {t}=useQuoteCopy();
 return <div className="l14-wait" role="status" aria-label={t.loading} aria-busy="true"><RowSkeleton/><RowSkeleton/></div>;
}
export function QuoteDesk({kind,children}:{kind:'offers'|'brand-quotes'|'repair-quotes';children:ReactNode}){
 const {locale,t}=useQuoteCopy();
 const titles={'offers':t.offers,'brand-quotes':t.brandQuotes,'repair-quotes':t.repairQuotes};
 // Each tab says who it is for, what they do there and how to start.
 const leads={'offers':t.offersLead,'brand-quotes':t.brandLead,'repair-quotes':t.repairLead};
 return <PageFrame><PageHeader title={titles[kind]} count={leads[kind]} tabs={<HeaderTabs nav label={t.sections} value={kind} onChange={()=>{}} items={Object.entries(titles).map(([id,label])=>({id,label,href:`/${locale}/${id}`}))}/>}/><PageBody><div className="l14-desk">{children}</div></PageBody></PageFrame>;
}
/** Reads the current records again. Pages show it only beside records, so an empty page keeps its one action. */
export function QuoteRefresh({busy,onRefresh}:{busy:boolean;onRefresh:()=>void}){
 const {t}=useQuoteCopy();
 return <Button variant="outline" busy={busy} onClick={onRefresh}>{t.refresh}</Button>;
}
/** The chosen business lives in the URL; every scope change rewrites it there. */
function organizationInUrl(){
 if(typeof window==='undefined')return '';const value=new URLSearchParams(window.location.search).get('organization_id')??'';
 return validReference(value)?value:'';
}
/** Where sign-in brings the person back to: the page, what it was opened with and the business chosen by now. */
export function returnPath(path:string,query:string){
 const search=new URLSearchParams(query),organization=organizationInUrl();if(organization)search.set('organization_id',organization);
 return search.size?`${path}?${search}`:path;
}
function SignInLink({next}:{next:string}){const {locale,t}=useQuoteCopy();return <ButtonLink href={signInHref(next,locale)}>{t.signIn}</ButtonLink>;}
function Retry({onRetry}:{onRetry:()=>void}){const {t}=useQuoteCopy();return <Button variant="outline" onClick={onRetry}>{t.retry}</Button>;}
export function QuoteGate({children,next}:{children:ReactNode;next:string}){
 const session=useSession(),state=useSessionState(),{t}=useQuoteCopy();
 if(session)return children;
 if(state==='restoring')return <QuoteLoading/>;
 if(state==='unavailable')return <State kind="error" title={t.unavailableTitle} body={t.unavailable}><Retry onRetry={()=>void refreshSession().catch(()=>null)}/></State>;
 return <State title={t.signIn} body={t.signInBody}><SignInLink next={next}/></State>;
}
/** One plain refusal: says what happened, who can help, and offers Try again only when it can work.
 * `write` marks a change that was sent: when its answer is lost, the page must not claim nothing changed. */
export function QuoteFailure({error,retry,write=false}:{error:unknown;retry?:()=>void;write?:boolean}){
 const {t}=useQuoteCopy();if(!error)return null;const e=error instanceof ApiError?error:null;
 const invalid=(error instanceof Error&&['invalidMoney','invalidFields'].includes(error.message))||e?.status===422||e?.status===400;
 const denied=e?.status===403,conflict=e?.status===409;
 const [title,body]=invalid?[t.checkTitle,t.requiredFields]:denied?[t.deniedTitle,t.denied]:conflict?[t.conflictTitle,t.conflict]:write&&unconfirmedWrite(error)?[t.unconfirmedTitle,t.unconfirmed]:[t.unavailableTitle,t.unavailable];
 return <State kind="error" title={title} body={body}>{retry&&!invalid&&!denied&&<Retry onRetry={retry}/>}</State>;
}
export function useQuoteScope(){
 const session=useSession();const [saved,setOrganizationState]=useState(organizationInUrl);
 // A saved link can name a business the signed-in person does not belong to; they get their own view.
 const organization=saved&&session&&!session.principal.organizations?.includes(saved)?'':saved;
 const setOrganization=(value:string)=>{const url=new URL(window.location.href);if(value)url.searchParams.set('organization_id',value);else url.searchParams.delete('organization_id');window.history.replaceState(window.history.state,'',url);setOrganizationState(value);};
 // Only non-secret scope goes in the URL. Money, decisions and operation
 // outcomes remain service-owned; no financial record enters browser storage.
 return {session,organization,setOrganization,scope:`${session?.access_fingerprint}:${organization}`,
  suffix:organization?`?organization_id=${encodeURIComponent(organization)}`:'',
  asBusiness:!!organization};
}
/** Personal or one of the signed-in person's businesses; hidden when there is no business to choose. */
export function QuoteScope({value,onChange}:{value:string;onChange:(v:string)=>void}){
 const session=useSession(),{t}=useQuoteCopy();const orgs=session?.principal.organizations??[];
 if(!orgs.length)return null;
 const choices=[{value:'',label:t.personal},...orgs.map((id,index)=>({value:id,label:orgs.length===1?t.business:`${t.business} ${index+1}`}))];
 return <fieldset className="l14-scope"><legend className="bt-text">{t.scope}</legend>{choices.map(choice=><Radio key={choice.value||'personal'} name="quote-scope" value={choice.value} label={choice.label} checked={value===choice.value} onCheckedChange={checked=>{if(checked)onChange(choice.value);}}/>)}</fieldset>;
}
/** A chosen business's view of the customers who picked it. The server does not list them yet, so it stays this one sentence. */
export function ChosenCustomers({organization}:{organization:string}){
 const {t}=useQuoteCopy(),orgs=useSession()?.principal.organizations??[],index=orgs.indexOf(organization);
 // The same numbered name the scope choice shows; the session carries no business names.
 const business=orgs.length>1&&index>=0?`${t.business} ${index+1}`:t.yourBusiness;
 return <State title={t.chosenTitle} body={fill(t.chosenEmpty,{business})}/>;
}
export function SamplePolicy(){const {t}=useQuoteCopy();return <p className="bt-text l14-note">{t.sample}</p>;}
export const quoteBase='/api/web/v1/pricing/v1';
export function post(body:unknown,key:string):RequestInit{return {method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)};}
export function expiry(value:string,locale:Locale){return formatDateTime(value,locale);}
