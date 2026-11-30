'use client';
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { AnimatedList, Button, ButtonLink, Card, CardHead, Facts, Input, RangeCalendar, RowSkeleton, Select, State, formatDateTime, formatNumber, type ChipHue, type Fact, type RangeCalendarMessages } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { businessLabel } from '@/shell/business-name';
import { PolicyPanel } from '@/features/auction-policy/panel';
import { WatchName } from '@/features/auction-policy/prebid-slot';
import policyEn from '@/features/auction-policy/en.json';
import policyAr from '@/features/auction-policy/ar.json';
import { listingApiFor, scopedHref } from '@/features/listing-editor/api';
import { selectMessages } from '@/features/service-directory/select-messages';
import { useLocale } from '@/shell/locale-context';
import { useSession, useSessionState, refreshSession, authenticatedRequest, signInHref } from '@/features/identity/session';
import { ApiError, request } from '@/lib/api/client';
import { readNonSecretDraft, saveNonSecretDraft } from '@/shell/private-state';
import { auctionBase, command, displayMinor, errorCopy, incrementBands, minor, readLots, reviewSchedule, type ScheduleReview } from './api';
import en from './en.json';
import ar from './ar.json';
import { useOperationScope } from './operation-scope';
import { heldCopy } from './held';
import type { SellerAuctionSnapshot } from '@contracts/contracts-auction/core';
import type { PolicySnapshot } from '@contracts/contracts-auction/policy';
import {restoreDraft,type Draft} from './draft';

type Locale='en'|'ar';
type Copy=typeof en;
const LOCAL_TIME=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
/** Today's date in Beirut, as "2026-11-30". */
function beirutToday() {
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Beirut',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(part=>[part.type,part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
const PLURAL={one:'dayOne',two:'dayTwo',few:'dayFew',many:'dayMany',other:'dayOther',zero:'dayOther'} as const;
function calendarMessages(t:Copy,locale:Locale):RangeCalendarMessages {
  const rules=new Intl.PluralRules(locale);
  return {previous:t.previousMonth,next:t.nextMonth,pickFirst:t.pickFirst,pickLast:t.pickLast,days:count=>t[PLURAL[rules.select(count)]].replace('{count}',formatNumber(count,locale))};
}

export default function AuctionStudio() {
  const locale=useLocale(); const session=useSession(); const sessionState=useSessionState();
  return <StudioScope key={session?.access_fingerprint??'signed-out'} session={session} locale={locale} sessionState={sessionState}/>;
}
function StudioScope({session,locale,sessionState}:{session:ReturnType<typeof useSession>;locale:Locale;sessionState:ReturnType<typeof useSessionState>}) {
  const t=locale==='ar'?ar:en; const owner=session?.access_fingerprint;
  const permitted=session?.principal.organization_grants.filter(grant=>grant.permissions.includes('identity.listings.publish'))??[];
  const [choice,setChoice]=useState(()=>owner?readNonSecretDraft(owner,'auction-organization')??session?.principal.actor.organization_id??'':'');
  const organization=permitted.some(grant=>grant.organization_id===choice)?choice:'';
  const ids=permitted.map(grant=>grant.organization_id);
  const names=useQuery({queryKey:['auction-sellers',ids],enabled:ids.length>0,retry:false,queryFn:async({signal})=>Object.fromEntries(await Promise.all(ids.map(async id=>{
    // A business whose public name cannot be read is still offered, by its place in the list.
    try { return [id,(await request<{public_name:string}>(`/api/web/v1/identity/v1/businesses/${encodeURIComponent(id)}`,{signal})).public_name] as const; } catch { return [id,''] as const; }
  })))});
  const control=permitted.length?<Select id="auction-seller" className="auction-organization" label={t.organization} value={organization} messages={selectMessages(locale)} onValueChange={next=>{
    setChoice(next);
    if(owner) { try { saveNonSecretDraft(owner,'auction-organization',next); } catch { /* Optional convenience only. */ } }
  }} options={[{value:'',label:t.individual},...ids.map((id,index)=>{const name=names.data?.[id];return {value:id,label:name?businessLabel(name,locale):`${t.businessNumber} ${index+1}`};})]}/>:null;
  return <AuctionStudioView key={organization||'individual'} session={session} locale={locale} organization={organization} organizationControl={control} sessionState={sessionState}/>;
}
function AuctionStudioView({session,locale,organization,organizationControl,sessionState}:{session:ReturnType<typeof useSession>;locale:Locale;organization:string;organizationControl:React.ReactNode;sessionState:ReturnType<typeof useSessionState>}) {
  const t=locale==='ar'?ar:en; const cache=useQueryClient(); const operationScope=useOperationScope();
  const canManage=!!session&&(organization?session.principal.organization_grants.some(grant=>grant.organization_id===organization&&grant.permissions.includes('identity.listings.publish')):session.principal.permissions.includes('identity.listings.publish'));
  const owner=session?.access_fingerprint; const scopeQuery=organization?`?organization_id=${encodeURIComponent(organization)}`:'';
  const draftKey=`auction-schedule:${organization||'individual'}`;
  const [draft,setDraft]=useState<Draft>(()=>{
    const saved=owner?readNonSecretDraft(owner,draftKey):null;
    return restoreDraft(saved);
  }); const [reserve,setReserve]=useState('');
  const [timeReview,setTimeReview]=useState<ScheduleReview|null>(null);
  const [message,setMessage]=useState(''); const [pending,setPending]=useState(false); const [checking,setChecking]=useState(false); const [uncertain,setUncertain]=useState(false); const [scheduled,setScheduled]=useState('');
  const attempt=useRef<{key:string;body:{listing_id:string}}|null>(null);
  const lots=useQuery({queryKey:['auction-studio',owner,organization],enabled:!!owner&&canManage,queryFn:({signal})=>authenticatedRequest<{items:SellerAuctionSnapshot[]}>(`${auctionBase}/seller/auctions${scopeQuery}`,{signal,accessFingerprint:owner}),retry:false});
  const watches=useQuery({queryKey:['auction-studio-watches',owner,organization],enabled:!!owner&&canManage,retry:false,queryFn:async()=>{
    const api=listingApiFor(owner!,organization); const items:Awaited<ReturnType<typeof api.list>>['items']=[]; let cursor:string|undefined;
    // The whole stock is read, a page at a time: a watch left out could not be scheduled.
    do{const answer=await api.list(cursor);items.push(...answer.items);cursor=answer.next_cursor??undefined;}while(cursor);
    return items;
  }});
  const names=new Map((watches.data??[]).map(row=>[row.id,[[row.facts.brand,row.facts.model].filter(Boolean).join(' '),row.facts.reference].filter(Boolean).join(' · ')]));
  // A watch can be auctioned once: any earlier auction, finished or not, rules it out.
  const taken=new Set((lots.data?.items??[]).map(lot=>lot.listing_id));
  const eligible=lots.isSuccess?(watches.data??[]).filter(row=>row.status==='published'&&!row.is_hidden&&row.facts.sale_mode==='auction'&&!taken.has(row.id)):[];
  const chosen=eligible.some(row=>row.id===draft.listing)?draft.listing:'';
  // The seller's list holds only the newest auctions, so the chosen watch is also asked about by itself.
  const earlier=useQuery({queryKey:['auction-studio-earlier',owner,chosen],enabled:!!chosen,retry:false,queryFn:({signal})=>readLots(chosen,signal)});
  const free=earlier.isSuccess&&!earlier.data.items.length;
  // Dates that changed after they were checked are no longer the dates read back.
  // The days come from the calendar and the times from their own fields; each half is kept even before the other is set.
  const [startDay='',startTime='']=draft.starts.split('T'),[endDay='',endTime='']=draft.ends.split('T');
  const [today]=useState(beirutToday);
  const reviewed=timeReview&&timeReview.starts.local===draft.starts&&timeReview.ends.local===draft.ends?timeReview:null;
  const ready=free&&!!reviewed;
  const blocked=earlier.isError?t.watchCheckFailed:earlier.data?.items.length?t.already_opened:chosen&&reviewed?t.checkingWatch:t.chooseFirst;
  function update<K extends keyof Draft>(key:K,value:Draft[K]) { change({[key]:value}); }
  function change(patch:Partial<Draft>) {
    const next={...draft,...patch}; setDraft(next); attempt.current=null; setScheduled('');
    if('starts' in patch||'ends' in patch)setTimeReview(null);
    if(owner) { try { saveNonSecretDraft(owner,draftKey,JSON.stringify(next)); } catch { /* Optional convenience only. */ } }
  }
  async function interpretTimes(){
    if(!owner||pending||checking||uncertain)return;
    const scope=operationScope();setChecking(true);setTimeReview(null);
    try{const result=await reviewSchedule(draft.starts,draft.ends,owner,scope.controller.signal);if(scope.active){setTimeReview(result);setMessage('');}}
    catch(error){if(scope.active)setMessage(errorCopy(error,t));}
    finally{if(scope.active)setChecking(false);}
  }
  async function submit(event:React.FormEvent) {
    event.preventDefault(); if(pending||!owner||!canManage) return;
    const scope=operationScope(); setPending(true); setMessage(t.pending);
    try {
      if(!attempt.current) {
        if(!reviewed)throw new ApiError(422,'schedule_review_required','');
        if(!chosen||!free)throw new ApiError(422,'invalid','');
        attempt.current={key:crypto.randomUUID(),body:{listing_id:chosen,currency:'USD',opening_minor:minor(draft.opening),increment_bands:incrementBands(draft.step,draft.bands),reserve_minor:reserve?minor(reserve):null,starts_local:draft.starts,ends_local:draft.ends,confirmed_starts_at:reviewed.starts.utc,confirmed_ends_at:reviewed.ends.utc} as {listing_id:string}};
      }
      const {listing_id}=attempt.current.body;
      const result=await command(`/auctions${scopeQuery}`,attempt.current.body,attempt.current.key,scope.controller.signal,owner);
      if(!scope.active) return;
      // An answer naming an auction that was already there scheduled nothing.
      const done=result.status==='succeeded'&&result.code!=='already_opened';
      setScheduled(done?listing_id:''); setUncertain(false); setMessage(done?t.success:(t[result.code as keyof Copy]??t.invalid));
      attempt.current=null; void cache.invalidateQueries({queryKey:['auction-studio',owner,organization]}); void cache.invalidateQueries({queryKey:['auction-studio-earlier',owner]});
    } catch(error) {
      if(scope.active) {
        const unknown=!!attempt.current&&(!(error instanceof ApiError)||error.status>=500);
        setUncertain(unknown); if(!unknown) attempt.current=null;
        setMessage(errorCopy(error,t));
      }
    }
    finally { if(scope.active) setPending(false); }
  }
  const instant=(value:ScheduleReview['starts'])=><>{formatDateTime(value.utc,locale)} <bdi dir="ltr" className="auction-studio-offset">(UTC{value.offset})</bdi></>;
  const noWatch=watches.isSuccess&&lots.isSuccess&&!eligible.length&&!uncertain;
  return <div className="auction-studio" data-session-state={sessionState}><PageFrame><PageHeader title={t.title} count={t.subtitle}/><PageBody>
    {!session?sessionState==='restoring'?<State kind="loading" title={t.title} body={t.restoringSession}/>:sessionState==='unavailable'?<State kind="error" title={t.title} body={t.unavailable}><Button raised onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State>:<State title={t.title} body={t.signedout}><ButtonLink raised href={signInHref('/seller/auctions',locale)}>{t.signin}</ButtonLink></State>:<>
    {organizationControl}
    {!canManage?<State title={t.title} body={t.approvalNeeded}><ButtonLink raised href={`/${locale}/seller/verification`}>{t.applySeller}</ButtonLink></State>:<div className="auction-studio-grid">
      <Card as="section" aria-labelledby="auction-schedule-title"><CardHead id="auction-schedule-title" title={t.schedule} description={t.createHelp}/>
        {watches.isError&&!uncertain?<State kind="error" headingLevel={3} title={t.watchesFailed} body={t.unavailable}><Button raised onClick={()=>void watches.refetch()}>{t.retry}</Button></State>
        :noWatch?<State headingLevel={3} title={t.noWatchTitle} body={t.noWatchBody}><ButtonLink raised href={scopedHref(`/${locale}/seller/listings`,organization||null)}>{t.yourListings}</ButtonLink></State>
        :<form className="auction-studio-form" onSubmit={submit}><fieldset className="auction-studio-fields" disabled={pending||uncertain}>
          <Select id="auction-watch" className="auction-span" label={t.listing} required disabled={pending||uncertain||!watches.data||!lots.isSuccess} hint={lots.isError?t.auctionsUnread:undefined} value={chosen||null} onValueChange={value=>update('listing',value)}
            messages={{...selectMessages(locale),placeholder:watches.isPending||lots.isPending?t.loadingWatches:t.chooseWatch}} options={eligible.map(row=>({value:row.id,label:names.get(row.id)||t.listing}))}/>
          <Input id="auction-opening" label={t.opening} required inputMode="decimal" value={draft.opening} onValueChange={value=>update('opening',value)}/>
          <Input id="auction-step" label={t.step} required inputMode="decimal" value={draft.step} onValueChange={value=>update('step',value)}/>
          {draft.bands.map((band,index)=><fieldset className="auction-span auction-studio-fields" key={index}><legend>{t.band} {index+2}</legend>
            <Input id={`auction-band-from-${index}`} label={t.bandFrom} required inputMode="decimal" value={band.from} onValueChange={from=>update('bands',draft.bands.map((value,i)=>i===index?{...value,from}:value))}/>
            <Input id={`auction-band-step-${index}`} label={t.step} required inputMode="decimal" value={band.step} onValueChange={step=>update('bands',draft.bands.map((value,i)=>i===index?{...value,step}:value))}/>
            <div className="auction-span"><Button raised type="button" variant="ghost" onClick={()=>update('bands',draft.bands.filter((_,i)=>i!==index))}>{t.removeBand} {index+2}</Button></div>
          </fieldset>)}
          <div className="auction-span"><Button raised type="button" variant="outline" disabled={draft.bands.length>=19} onClick={()=>update('bands',[...draft.bands,{from:'',step:''}])}>{t.addBand}</Button></div>
          <Input id="auction-reserve" className="auction-span" label={t.reserve} hint={t.reserveHint} inputMode="decimal" autoComplete="off" value={reserve} onValueChange={value=>{setReserve(value);attempt.current=null;}}/>
          <RangeCalendar className="auction-span" label={t.days} from={startDay} to={endDay} today={today} min={today} locale={locale} messages={calendarMessages(t,locale)}
            onPick={(from,to)=>change({starts:`${from}T${startTime}`,ends:`${to}T${endTime}`})}/>
          <Input id="auction-starts" label={t.starts} required type="time" dir="ltr" value={startTime} onValueChange={value=>change({starts:`${startDay}T${value}`})}/>
          <Input id="auction-ends" label={t.ends} required type="time" dir="ltr" value={endTime} onValueChange={value=>change({ends:`${endDay}T${value}`})}/>
          <div className="auction-span"><Button raised type="button" variant="outline" busy={checking} onClick={()=>void interpretTimes()} disabled={!LOCAL_TIME.test(draft.starts)||!LOCAL_TIME.test(draft.ends)}>{t.interpretTime}</Button></div>
          {reviewed&&<div className="auction-span auction-studio-review" role="status"><p>{t.confirmTime}</p><Facts items={[{label:t.startsFact,value:instant(reviewed.starts)},{label:t.endsFact,value:instant(reviewed.ends)}]}/></div>}
        </fieldset>
        <div><Button raised type="submit" busy={pending} disabled={pending||(!uncertain&&!ready)} reason={!pending&&!uncertain&&!ready?blocked:undefined}>{uncertain?t.retry:t.open}</Button>
          {earlier.isError&&!uncertain&&<Button raised variant="outline" onClick={()=>void earlier.refetch()}>{t.retry}</Button>}</div>
        </form>}
        <p className="auction-studio-message" role="status" aria-live="polite">{message}</p>
        {scheduled&&<ButtonLink raised variant="outline" href={`/${locale}/watches/${scheduled}`}>{t.viewWatch}</ButtonLink>}
      </Card>
      <section className="auction-list" aria-label={t.yourAuctions} aria-busy={lots.isFetching}>
        {lots.isError?<State kind="error" title={t.yourAuctions} body={errorCopy(lots.error,t)}><Button raised onClick={()=>void lots.refetch()}>{t.retry}</Button></State>
        :lots.isPending?<Card><RowSkeleton media="cover"/><span className="bt-sr-only" role="status">{t.loadingAuction}</span></Card>
        :!lots.data?.items.length?<State title={t.empty} body={t.emptyBody}/>
        :<AnimatedList scopeKey={organization||'individual'} className="auction-list" items={lots.data.items} getKey={lot=>lot.id}>{lot=><PolicyPanel id={lot.id} locale={locale} editable organization={organization}
          heading={<Link href={`/${locale}/watches/${lot.listing_id}`}>{names.get(lot.listing_id)||<WatchName listingId={lot.listing_id} t={locale==='ar'?policyAr:policyEn}/>}</Link>}
          facts={policy=>lotFacts(lot,locale,lotPhase(lot,policy))} status={policy=>lotStatus(lot,policy,locale)}/>}</AnimatedList>}
      </section></div>}
    </>}
  </PageBody></PageFrame></div>;
}
/** What the seller needs about one of their own auctions: the prices, the start and the reserve they set. */
export function lotFacts(lot:SellerAuctionSnapshot,locale:Locale,phase:SellerAuctionSnapshot['status']=lot.status):Fact[] {
  const t=locale==='ar'?ar:en;
  if(lot.currency!=='USD')return [{label:t.currency,value:t.legacy_currency_review}];
  const money=(value:number)=>displayMinor(value,lot.currency,locale);
  const bidding=phase!=='ended';
  return [
    phase==='scheduled'?{label:t.openingFact,value:money(lot.opening_minor)}:{label:bidding?t.current:t.lastPrice,value:money(lot.current_minor||lot.opening_minor)},
    ...(bidding?[{label:t.next,value:money(lot.next_minimum_minor)}]:[]),
    {label:t.startsFact,value:<time dateTime={lot.starts_at}>{formatDateTime(lot.starts_at,locale)}</time>},
    ...(lot.reserve_minor?[{label:t.reservePrice,value:money(lot.reserve_minor)}]:[]),
    {label:t.bidSteps,value:<>{lot.increment_bands.map(band=><span className="auction-studio-step" key={band.from_minor}>{t.bidStepRule.replace('{amount}',money(band.from_minor)).replace('{step}',money(band.step_minor))}</span>)}</>},
  ];
}
/** Where the auction is now. The policy read is the current one; the list may be older. */
export function lotPhase(lot:SellerAuctionSnapshot&{mode?:string},policy:PolicySnapshot):SellerAuctionSnapshot['status'] {
  const mode=policy.mode??lot.mode;
  if(mode==='closed_winner'||mode==='closed_no_sale'||mode==='cancelled')return 'ended';
  return policy.schedule_state==='scheduled'||policy.schedule_state==='live'?policy.schedule_state:'ended';
}
/** One word for where the auction stands. */
export function lotStatus(lot:SellerAuctionSnapshot&{mode?:string},policy:PolicySnapshot,locale:Locale):{label:string;hue:ChipHue} {
  const t=locale==='ar'?ar:en; const mode=policy.mode??lot.mode;
  if(mode==='closed_winner')return {label:t.soldStatus,hue:'green'};
  if(mode==='closed_no_sale')return {label:t.noSaleStatus,hue:'neutral'};
  if(mode&&mode!=='bidding'){const held=heldCopy(mode,t);return {label:held.status,hue:held.hue};}
  const phase=lotPhase(lot,policy);
  return {label:t[phase],hue:phase==='live'?'green':phase==='scheduled'?'blue':'neutral'};
}
