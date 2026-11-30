'use client';
import { labSignal } from '@/features/lab/signal';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authenticatedRequest, useSession, useSessionState } from '@/features/identity/session';
import { ApiError, request } from '@/lib/api/client';
import { Badge, Button, ButtonLink, Card, Input, State, formatUsd } from '@beirut-time/ui/foundation';
import type { Quote } from '@contracts/contracts-pricing/quotes';
import type { Offer, OfferOutcome } from '@contracts/contracts-pricing/offers';
import { parseMinor, validReference } from '@/features/pricing/money';
import { unconfirmedWrite } from '@/features/pricing/quote-commands';
import { orderReviewHref } from './order-link';
import { offerRoute } from './admission';
import { useOfferCopy } from './copy';
import { Fees, offerPreview, reviewPreview, useStableKeys } from './shared';
import { BuyerCounter, CounterNote, SellerCounter } from './counter';
import { PrivateMinimums } from './minimums';
import { HowOffersWork } from './how';
import { QuoteDesk, QuoteGate, QuoteLoading, QuoteRefresh, QuoteScope, QuoteFailure, SamplePolicy, fill, returnPath, useQuoteCopy, useQuoteScope, quoteBase, post, expiry } from '@/features/pricing/quote-shared';
import { retryFailed } from '@/lib/retry';

type Listing={id:string;revision:number;status:string;facts:{brand:string;model:string;currency:'USD'|'LBP';price_minor:number|null;sale_mode:string};is_demo:boolean};
type Availability={listing_id:string;status:string;sale_mode:string};
function useOfferListing(listingId:string){
 return useQuery({queryKey:['l14','offer-source',listingId],queryFn:({signal})=>request<Listing>(`/api/web/v1/catalog/v1/listings/${listingId}`,{signal})});
}
/** Names the watch an offer is for. Until that is known, the card keeps its link to the watch alone. */
function WatchName({listingId}:{listingId:string}){
 const facts=useOfferListing(listingId).data?.facts;
 return facts?<h2 className="bt-heading">{facts.brand} · {facts.model}</h2>:null;
}
type Ask={id:string;revision:number;currency:Parameters<typeof offerPreview>[2];price_minor:number};
function Make({listingId,onSaved}:{listingId:string;onSaved:()=>void}){
 const {locale,t}=useQuoteCopy(),c=useOfferCopy(locale),[amount,setAmount]=useState(''),[amountError,setAmountError]=useState(''),[preview,setPreview]=useState<Quote|null>(null),keys=useStableKeys(),field=useRef<HTMLInputElement>(null);
 const source=useOfferListing(listingId);
 const availability=useQuery({queryKey:['l14','offer-availability',listingId],queryFn:({signal})=>request<Availability>(`/api/web/v1/orders/v1/listings/${listingId}/availability`,{signal})});
 // The variables are the whole request, so Try again repeats exactly what was sent.
 const build=useMutation({mutationFn:(ask:Ask)=>offerPreview(ask.id,ask.revision,ask.currency,ask.price_minor,keys),onSuccess:setPreview});
 const send=useMutation({mutationFn:async(q:Quote)=>{
  await reviewPreview(q,keys);
  return authenticatedRequest<OfferOutcome>(`${quoteBase}/offers`,post({listing_id:q.subject_id,listing_revision:q.subject_revision,amount_minor:q.price_minor,currency:q.currency,schedule_id:q.schedule_id,fee_quote_id:q.id},keys.stable('offer:'+q.id)));
 },onSuccess:result=>{if(result.status!=='denied')labSignal('offer-sent');setPreview(null);setAmount('');keys.clear();onSaved();field.current?.focus();}});
 const limited=send.error instanceof ApiError&&send.error.code==='offer_limit';
 const listing=source.data,open=!!listing&&listing.status==='published'&&listing.facts.currency==='USD'&&availability.data?.listing_id===listingId&&availability.data.status==='available'&&offerRoute(listing.facts.sale_mode,availability.data.sale_mode);
 // The amount stays still while a request is out, so a late preview can never differ from the field.
 const waiting=build.isPending||send.isPending;
 const review=()=>{
  if(!listing||waiting)return;
  let minor:number;
  try {minor=parseMinor(amount,listing.facts.currency);} catch {setAmountError(t.requiredFields);field.current?.focus();return;}
  setAmountError('');setPreview(null);build.mutate({id:listing.id,revision:listing.revision,currency:listing.facts.currency,price_minor:minor});
 };
 // A new amount drops what belonged to the old one; a send whose answer was lost stays on screen.
 const retype=(value:string)=>{setAmount(value);setAmountError('');setPreview(null);build.reset();if(!unconfirmedWrite(send.error))send.reset();};
 const askingMinor=listing?.facts.price_minor,asking=askingMinor!=null?fill(t.askingPrice,{price:formatUsd(askingMinor,locale)}):undefined;
 const failure=source.error||availability.error;
 return <div data-offer-compose><Card className="l14-stack"><h2 className="bt-heading">{t.newOffer}</h2>
  {source.isPending||availability.isPending?<QuoteLoading/>:failure?<QuoteFailure error={failure} retry={()=>void retryFailed(source,availability)}/>:open?<>
   <p className="bt-text">{listing.facts.brand} · {listing.facts.model}</p>
   {listing.is_demo&&<div className="l14-row"><Badge>{t.sampleListing}</Badge></div>}
   <form className="l14-form" noValidate onSubmit={event=>{event.preventDefault();review();}}>
    <Input ref={field} name="offer-amount" label={t.amount} hint={asking} error={amountError||undefined} inputMode="decimal" autoComplete="off" required readOnly={waiting} value={amount} onValueChange={retype}/>
    <div className="l14-actions"><Button type="submit" raised variant="outline" size="sm" busy={build.isPending} disabled={send.isPending}>{t.preview}</Button></div>
   </form>
   <QuoteFailure write error={build.error} retry={()=>build.mutate(build.variables!)}/>
   {preview&&<>
    <Fees quote={preview}/>
    <p className="bt-text">{fill(t.previewExpires,{time:expiry(preview.expires_at,locale)})}</p>
    <p className="l14-copy">{t.offerValidity}</p>
    <div className="l14-actions"><Button raised busy={send.isPending} onClick={()=>send.mutate(preview)}>{send.isPending?t.working:t.sendOffer}</Button></div>
   </>}
   {send.isSuccess&&<p className="bt-text" role="status">{send.data?.offer?.state==='rejected'?c.declined:t.offerSent}</p>}
  </>:<State title={t.offerUnavailable} body={t.offerUnavailableBody} headingLevel={3}/>}
  {/* Outside the form: a failed re-read or a new amount must not hide what happened to a sent offer. */}
  {limited?<State kind="error" title={c.limitTitle} body={c.limitBody} headingLevel={3}/>:<QuoteFailure write error={send.error} retry={()=>send.mutate(send.variables!)}/>}
 </Card></div>;
}
function Offers({initialListing}:{initialListing?:string}){
 const {session,scope,organization,setOrganization,suffix}=useQuoteScope(),{locale,t}=useQuoteCopy(),c=useOfferCopy(locale),cache=useQueryClient(),keys=useRef(new Map<string,string>());
 const rows=useQuery({queryKey:['l14',scope,'offers'],queryFn:({signal})=>authenticatedRequest<{items:Offer[]}>(`${quoteBase}/offers${suffix}`,{signal})});
 const reread=(at:string)=>{void cache.invalidateQueries({queryKey:['l14',at,'offers']});};
 const refresh=()=>{reread(scope);if(initialListing){void cache.invalidateQueries({queryKey:['l14','offer-source',initialListing]});void cache.invalidateQueries({queryKey:['l14','offer-availability',initialListing]});}};
 // Blocking has no revision to tell one click from the next, so a confirmed outcome ends its saved keys:
 // the next click is a new decision, and only a lost answer is repeated with its own key.
 const settle=(kind:string)=>{if(kind!=='block'&&kind!=='unblock')return;for(const token of [...keys.current.keys()])if(/:(?:un)?block:/.test(token))keys.current.delete(token);};
 const action=useMutation({mutationFn:async({offer,kind,suffix}:{offer:Offer;suffix:string;scope:string;kind:'accept'|'reject'|'reconcile'|'block'|'unblock'})=>{
  const token=`${offer.id}:${kind}:${offer.revision}`;if(!keys.current.has(token))keys.current.set(token,crypto.randomUUID());
  return authenticatedRequest<OfferOutcome>(`${quoteBase}/offers/${offer.id}/${kind==='accept'||kind==='reject'?'answer':kind}${suffix}`,post(kind==='accept'||kind==='reject'?{expected_revision:offer.revision,action:kind}:{},keys.current.get(token)!));
 },
 // A repeated answer can belong to a business that is no longer on screen: its list is read again too.
 onSuccess:(result,{kind,scope:from})=>{if((kind==='accept'||kind==='reject')&&result.status!=='denied')labSignal('offer-answered');settle(kind);refresh();if(from!==scope)reread(from);},onError:(error,{kind,scope:from})=>{if(!unconfirmedWrite(error))settle(kind);refresh();if(from!==scope)reread(from);}});
 const items=rows.data?.items??[];
 // A lost answer that landed shows on the re-read row, which has moved on: nothing is left to repeat.
 const sent=action.variables,landed=!!sent&&(sent.kind==='accept'||sent.kind==='reject'||sent.kind==='reconcile')&&unconfirmedWrite(action.error)&&items.some(row=>row.id===sent.offer.id&&row.revision!==sent.offer.revision);
 const unanswered=landed?null:action.error;
 // Settled for good: another view, whose list lacks that row, must not offer the retry again.
 const {reset}=action;
 useEffect(()=>{if(landed)reset();},[landed,reset]);
 // The right to publish listings, for oneself or for the chosen business, makes this person a seller here.
 const sells=organization?!!session?.principal.organization_grants.some(grant=>grant.organization_id===organization&&grant.permissions.includes('identity.listings.publish')):!!session?.principal.permissions?.includes('identity.listings.publish');
 return <>
  <QuoteScope value={organization} onChange={setOrganization}/>
  <SamplePolicy/>
  {initialListing&&!organization&&<Make key={`${scope}:${initialListing}`} listingId={initialListing} onSaved={refresh}/>}
  {/* What happened to a sent answer comes first: a failed re-read must not say nothing changed. */}
  <QuoteFailure write error={unanswered} retry={()=>{if(action.variables&&unconfirmedWrite(action.error))action.mutate(action.variables);else refresh();}}/>
  <QuoteFailure error={unanswered?null:rows.error} retry={refresh}/>
  {sells&&<PrivateMinimums key={scope} scope={scope} organization={organization}/>}
  {/* A re-read lost on the way keeps the cards last read, so a lost counter answer keeps its Try again. */}
  {rows.isPending?<QuoteLoading/>:rows.isError&&!(items.length&&unconfirmedWrite(rows.error))?null:items.length===0?<State title={t.empty} body={t.emptyBody}><ButtonLink raised href={`/${locale}/watches`}>{t.emptyOffersAction}</ButtonLink></State>:<>
   <div className="l14-actions"><Link className="l14-more" href={`/${locale}/watches`}>{t.browse}</Link><QuoteRefresh busy={rows.isFetching} onRefresh={()=>void cache.invalidateQueries({queryKey:['l14']})}/></div>
   <div className="l14-grid">{items.map(offer=>{
    const isBuyer=offer.buyer_id===session!.principal.actor.subject_id&&!organization;
    const countered=offer.counter_minor!=null,open=offer.state==='open';
    const label=countered&&open?(isBuyer?c.badgeAnswer:c.badgeSent):countered&&offer.state==='closed'?c.badgeClosed:t[offer.state];
    return <article key={offer.id} data-offer-id={offer.id} className="l14-stack"><Card className="l14-stack">
     <p className="l14-copy">{offer.agreed_counter?c.badgeAgreed:isBuyer?t.yourOffer:t.receivedOffer}</p>
     <WatchName listingId={offer.listing_id}/>
     <div className="l14-row"><ButtonLink raised variant="outline" size="sm" href={`/${locale}/watches/${offer.listing_id}`}>{t.watchContext}</ButtonLink><Badge tone={offer.state==='accepted'?'success':offer.state==='acceptance_pending'?'warning':'neutral'}>{label}</Badge></div>
     <Fees quote={offer.quote} seller={!isBuyer}/>
     {countered?<CounterNote offer={offer}/>:<p className="l14-copy">{t.expires}: <bdi>{expiry(offer.expires_at,locale)}</bdi></p>}
     {!isBuyer&&open&&countered&&<p className="bt-text" role="status">{c.counterWaiting}</p>}
     {!isBuyer&&open&&!countered&&<div className="l14-actions"><Button raised disabled={action.isPending} onClick={()=>action.mutate({offer,suffix,scope,kind:'accept'})}>{t.acceptOffer}</Button><Button raised variant="outline" size="sm" disabled={action.isPending} onClick={()=>action.mutate({offer,suffix,scope,kind:'reject'})}>{t.rejectOffer}</Button></div>}
     {!isBuyer&&open&&!countered&&<SellerCounter key={offer.revision} offer={offer} suffix={suffix} onDone={refresh}/>}
     {isBuyer&&open&&countered&&<BuyerCounter key={offer.revision} offer={offer} suffix={suffix} onDone={refresh}/>}
     {isBuyer&&offer.state==='rejected'&&<p className="bt-text">{c.declined}</p>}
     {offer.state==='acceptance_pending'&&<p className="bt-text" role="status">{t.pending}</p>}
     {!isBuyer&&offer.state==='acceptance_pending'&&<div className="l14-actions"><Button raised variant="outline" size="sm" disabled={action.isPending} onClick={()=>action.mutate({offer,suffix,scope,kind:'reconcile'})}>{t.reconcile}</Button></div>}
     {offer.order_id&&<div className="l14-actions"><ButtonLink raised href={orderReviewHref(locale,offer.order_id)}>{t.openOrder}</ButtonLink></div>}
     <div className="l14-actions"><Button raised variant="outline" size="sm" disabled={action.isPending} onClick={()=>action.mutate({offer,suffix,scope,kind:'block'})}>{t.block}</Button><Button raised variant="outline" size="sm" disabled={action.isPending} onClick={()=>action.mutate({offer,suffix,scope,kind:'unblock'})}>{t.unblock}</Button></div>
    </Card></article>;
   })}</div>
  </>}
 </>;
}
export default function OffersPage({initialListing:linked}:{initialListing?:string}){
 // Only a whole watch reference opens the offer form; any other link shows the person's offers.
 const session=useSession(),state=useSessionState(),initialListing=linked&&validReference(linked)?linked:undefined;
 // A guest reads the terms before the sign-in step; a signed-in person keeps their offers first.
 const guest=!session&&state!=='restoring';
 return <QuoteDesk kind="offers">{guest&&<HowOffersWork/>}<QuoteGate purpose="offers" listing={initialListing} next={returnPath('/offers',initialListing?`listing=${encodeURIComponent(initialListing)}`:'')}>{session&&<Offers key={session.access_fingerprint} initialListing={initialListing}/>}</QuoteGate>{session&&<HowOffersWork/>}</QuoteDesk>;}
