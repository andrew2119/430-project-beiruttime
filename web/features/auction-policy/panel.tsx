'use client';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ReactNode } from 'react';
import { Button, Card, RowSkeleton, State, StatusBadge, Textarea } from '@beirut-time/ui';
import { useSession } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import type { PolicySnapshot, SellerPolicySnapshot } from '@contracts/contracts-auction/policy';
import { readPolicy, readSellerPolicy, requestSellerAction, type SellerAction, type SellerActionOutcome } from './api';
import en from './en.json';
import ar from './ar.json';
type Copy=typeof en;
type Attempt={action:SellerAction;reason:string;revision:number;key:string};
/** Every auction's rules link to the Help section that explains auctions. */
const HOW_AUCTIONS={en:'How auctions work',ar:'كيف تعمل المزادات'} as const;
export function PolicyPanel({id,locale,editable=false,organization='',heading}:{id:string;locale:'en'|'ar';editable?:boolean;organization?:string;currency?:string;heading?:ReactNode}){
  const session=useSession();const t=locale==='ar'?ar:en;const client=useQueryClient();
  const policy=useQuery<PolicySnapshot|SellerPolicySnapshot>({queryKey:['auction-policy',id,session?.access_fingerprint,organization,editable],enabled:!editable||!!session,queryFn:({signal})=>editable?readSellerPolicy(id,session!.access_fingerprint,signal,organization):readPolicy(id,signal),retry:false,refetchInterval:5000});
  if(editable&&!session)return <Card><p>{t.signedout}</p></Card>;
  if(policy.isPending)return <Card><RowSkeleton/><span role="status">{t.loading}</span></Card>;
  if(policy.isError)return <State kind="error" title={t.title} body={t.unavailable}><Button onClick={()=>policy.refetch()}>{t.retry}</Button></State>;
  return <Card className="auction-policy-panel"><PolicyFacts policy={policy.data} locale={locale} heading={heading}/>
    {editable&&session&&'cancellation_eligible' in policy.data&&<SellerActions policy={policy.data} locale={locale}
      send={command=>requestSellerAction(id,session.access_fingerprint,command,organization)}
      done={()=>void client.invalidateQueries({queryKey:['auction-policy',id]})}/>}
    <p><Link href={`/${locale}/help#help-auction`}>{HOW_AUCTIONS[locale]}</Link></p>
  </Card>;
}
/** The seller's own actions: both need an auction nobody has bid on, and ending early needs it to have started. */
export function sellerChoices(policy:SellerPolicySnapshot):SellerAction[]{
  if(!policy.cancellation_eligible)return [];
  return policy.schedule_state==='live'?['cancel','seller_end']:['cancel'];
}
export function outcomeCopy(code:string,t:Copy):string{
  const key=`outcome_${code}`;
  return key in t?t[key as keyof Copy]:t.outcome_unavailable;
}
/** Counted the way the server counts: by character, after trimming. */
export const reasonFits=(reason:string)=>{const length=[...reason.trim()].length;return length>=10&&length<=2000;};
export function SellerActions({policy,locale,send,done}:{policy:SellerPolicySnapshot;locale:'en'|'ar';send:(command:Attempt)=>Promise<SellerActionOutcome>;done:()=>void}){
  const t=locale==='ar'?ar:en;const hint=useId();
  const [choice,setChoice]=useState<SellerAction|null>(null);
  const [reason,setReason]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const attempt=useRef<Attempt|null>(null);
  const choices=sellerChoices(policy);
  const fits=reasonFits(reason);
  async function submit(){
    if(!choice||!fits||busy)return;
    const trimmed=reason.trim(), prior=attempt.current;
    // The same request keeps its key, so a retry after a lost reply can never act twice.
    const command=prior&&prior.action===choice&&prior.reason===trimmed&&prior.revision===policy.revision?prior:{action:choice,reason:trimmed,revision:policy.revision,key:crypto.randomUUID()};
    attempt.current=command;setBusy(true);setMessage('');
    try {
      const outcome=await send(command);
      attempt.current=null;setMessage(outcomeCopy(outcome.code,t));
      if(outcome.status!=='denied'){setChoice(null);setReason('');}
    } catch(error) {
      const refused=error instanceof ApiError&&error.status<500;
      if(refused)attempt.current=null;
      setMessage(error instanceof ApiError&&(refused||error.code==='follow_up_unavailable')?outcomeCopy(error.code,t):t.outcome_unknown);
    } finally { setBusy(false);done(); }
  }
  if(!choices.length&&!message)return null;
  return <div className="auction-policy-seller">
    {!choice&&choices.length>0&&<div className="auction-policy-actions">{choices.map(action=><Button key={action} type="button" chonk variant={action==='cancel'?'destructive':'outline'} onClick={()=>{setChoice(action);setMessage('');}}>{action==='cancel'?t.cancelAction:t.endAction}</Button>)}</div>}
    {choice&&<form className="auction-policy-seller-form" onSubmit={event=>{event.preventDefault();void submit();}}>
      <p>{choice==='cancel'?t.cancelExplain:t.endExplain}</p>
      <label>{t.reasonLabel}<Textarea required rows={3} maxLength={2000} value={reason} aria-describedby={hint} onChange={event=>setReason(event.target.value)}/></label>
      <p id={hint} className="muted">{t.reasonHint}</p>
      <div className="auction-policy-actions">
        <Button type="submit" chonk variant="destructive" disabled={!fits||busy}>{busy?t.sending:choice==='cancel'?t.confirmCancel:t.confirmEnd}</Button>
        <Button type="button" chonk variant="outline" disabled={busy} onClick={()=>{setChoice(null);setReason('');attempt.current=null;}}>{t.keep}</Button>
      </div>
    </form>}
    <p role="status" aria-live="polite">{message}</p>
  </div>;
}
export function PolicyFacts({policy,locale,heading}:{policy:PolicySnapshot|SellerPolicySnapshot;locale:'en'|'ar';currency?:string;heading?:ReactNode}){const t=locale==='ar'?ar:en;return <>
  <div className="auction-policy-row"><h2>{heading??t.title}</h2><StatusBadge hue={policy.frozen?'orange':'blue'}>{policy.frozen?t.frozen:t.fixedEnd}</StatusBadge></div>
  <p>{policy.reserve_set?t.reserve:t.noReserve}</p>
  {'reserve_met' in policy&&policy.reserve_set&&<p>{policy.reserve_met?t.reserveMet:t.reserveNotMet}</p>}
  <p>{t.fixedEnd}</p><p className="muted">{t.boundary}</p>
  <dl><div><dt>{t.ends}</dt><dd><time dateTime={policy.current_ends_at}>{new Intl.DateTimeFormat(locale,{timeZone:'Asia/Beirut',dateStyle:'medium',timeStyle:'short'}).format(new Date(policy.current_ends_at))}</time></dd></div></dl>
  <p>{t.excluded}</p>{policy.schedule_state==='ended_legacy_review'?<p role="status">{t.endedReview}</p>:policy.mode==='cancellation_pending'?<p role="status">{t.cancelling}</p>:policy.mode==='cancelled'?<p role="status">{t.cancelled}</p>:policy.mode!=='bidding'&&<p role="status">{t.held}</p>}
</>;}
