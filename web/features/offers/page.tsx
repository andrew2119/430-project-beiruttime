'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import { request } from '@/lib/api/client';
import { Badge, Button, ButtonLink, Card, Input, State, formatUsd } from '@beirut-time/ui/foundation';
import type { Quote, QuoteInput } from '@contracts/contracts-pricing/quotes';
import type { Offer, OfferOutcome } from '@contracts/contracts-pricing/offers';
import { money, parseMinor, validReference } from '@/features/pricing/money';
import { unconfirmedWrite } from '@/features/pricing/quote-commands';
import { orderReviewHref } from './order-link';
import { offerRoute } from './admission';
import { QuoteDesk, QuoteGate, QuoteLoading, QuoteRefresh, QuoteScope, QuoteFailure, SamplePolicy, fill, returnPath, useQuoteCopy, useQuoteScope, quoteBase, post, expiry } from '@/features/pricing/quote-shared';

type Listing={id:string;revision:number;status:string;facts:{brand:string;model:string;currency:'USD'|'LBP';price_minor:number|null;sale_mode:string};is_demo:boolean};
type Availability={listing_id:string;status:string;sale_mode:string};
/** The buyer sees the price, the buyer fee and the total; only the seller side sees commission and net. */
function Fees({quote,seller=false}:{quote:Quote;seller?:boolean}){
 const {locale,t}=useQuoteCopy();
 const rows=([['price_minor',t.price],['buyer_fee_minor',t.buyerFee],['payable_minor',t.total],['seller_commission_minor',t.commission],['seller_net_minor',t.net]] as const).filter(([field])=>seller||(field!=='seller_commission_minor'&&field!=='seller_net_minor'));
 return <dl className="l14-fees">{rows.map(([field,label])=><div key={field} className={field==='payable_minor'?'l14-total':undefined}><dt>{label}</dt><dd><bdi dir="ltr">{money(quote[field],quote.currency,locale)}</bdi></dd></div>)}</dl>;
}
function useOfferListing(listingId:string){
 return useQuery({queryKey:['l14','offer-source',listingId],queryFn:({signal})=>request<Listing>(`/api/web/v1/catalog/v1/listings/${listingId}`,{signal})});
}
/** Names the watch an offer is for. Until that is known, the card keeps its link to the watch alone. */
function WatchName({listingId}:{listingId:string}){
 const facts=useOfferListing(listingId).data?.facts;
 return facts?<h2 className="bt-heading">{facts.brand} · {facts.model}</h2>:null;
}
function Make({listingId,onSaved}:{listingId:string;onSaved:()=>void}){
 const {locale,t}=useQuoteCopy(),[amount,setAmount]=useState(''),[amountError,setAmountError]=useState(''),[preview,setPreview]=useState<Quote|null>(null),keys=useRef(new Map<string,string>()),field=useRef<HTMLInputElement>(null);
 const stable=(name:string)=>{if(!keys.current.has(name))keys.current.set(name,crypto.randomUUID());return keys.current.get(name)!;};
 const source=useOfferListing(listingId);
 const availability=useQuery({queryKey:['l14','offer-availability',listingId],queryFn:({signal})=>request<Availability>(`/api/web/v1/orders/v1/listings/${listingId}/availability`,{signal})});
 const build=useMutation({mutationFn:async(price_minor:number)=>{
  const listing=source.data!;const body:QuoteInput={subject_id:listing.id,subject_revision:listing.revision,purpose:'offer',currency:listing.facts.currency,price_minor,schedule_id:'usd-v2',source:'sample'};
  const token='preview:'+JSON.stringify(body);let quote=await authenticatedRequest<Quote>(`${quoteBase}/quotes`,post(body,stable(token)));
  if(Date.parse(quote.expires_at)<=Date.now()){keys.current.set(token,crypto.randomUUID());quote=await authenticatedRequest<Quote>(`${quoteBase}/quotes`,post(body,stable(token)));}
  return quote;
 },onSuccess:setPreview});
 const send=useMutation({mutationFn:async(q:Quote)=>{
  const review={subject_id:q.subject_id,subject_revision:q.subject_revision,purpose:q.purpose,currency:q.currency,price_minor:q.price_minor,schedule_id:q.schedule_id,source:q.source??'sample',quote_revision:q.revision,payable_minor:q.payable_minor};
  await authenticatedRequest(`${quoteBase}/quotes/${q.id}/review`,post(review,stable('review:'+q.id)));
  return authenticatedRequest<OfferOutcome>(`${quoteBase}/offers`,post({listing_id:q.subject_id,listing_revision:q.subject_revision,amount_minor:q.price_minor,currency:q.currency,schedule_id:q.schedule_id,fee_quote_id:q.id},stable('offer:'+q.id)));
 },onSuccess:()=>{setPreview(null);setAmount('');keys.current.clear();onSaved();field.current?.focus();}});
 const listing=source.data,open=!!listing&&listing.status==='published'&&listing.facts.currency==='USD'&&availability.data?.listing_id===listingId&&availability.data.status==='available'&&offerRoute(listing.facts.sale_mode,availability.data.sale_mode);
 // The amount stays still while a request is out, so a late preview can never differ from the field.
 const waiting=build.isPending||send.isPending;
 const review=()=>{
  if(!listing||waiting)return;
  let minor:number;
  try {minor=parseMinor(amount,listing.facts.currency);} catch {setAmountError(t.requiredFields);field.current?.focus();return;}
  setAmountError('');setPreview(null);build.mutate(minor);
 };
 // A new amount drops what belonged to the old one; a send whose answer was lost stays on screen.
 const retype=(value:string)=>{setAmount(value);setAmountError('');setPreview(null);build.reset();if(!unconfirmedWrite(send.error))send.reset();};
 const askingMinor=listing?.facts.price_minor,asking=askingMinor!=null?fill(t.askingPrice,{price:formatUsd(askingMinor,locale)}):undefined;
 const failure=source.error||availability.error;
 return <div data-offer-compose><Card className="l14-stack"><h2 className="bt-heading">{t.newOffer}</h2>
  {source.isPending||availability.isPending?<QuoteLoading/>:failure?<QuoteFailure error={failure} retry={()=>{void source.refetch();void availability.refetch();}}/>:open?<>
   <p className="bt-text">{listing.facts.brand} · {listing.facts.model}</p>
   {listing.is_demo&&<div className="l14-row"><Badge>{t.sampleListing}</Badge></div>}
   <form className="l14-form" noValidate onSubmit={event=>{event.preventDefault();review();}}>
    <Input ref={field} name="offer-amount" label={t.amount} hint={asking} error={amountError||undefined} inputMode="decimal" autoComplete="off" required readOnly={waiting} value={amount} onValueChange={retype}/>
    <div className="l14-actions"><Button type="submit" variant="outline" busy={build.isPending} disabled={send.isPending}>{t.preview}</Button></div>
   </form>
   <QuoteFailure write error={build.error} retry={review}/>
   {preview&&<>
    <Fees quote={preview}/>
    <p className="bt-text">{fill(t.previewExpires,{time:expiry(preview.expires_at,locale)})}</p>
    <p className="l14-copy">{t.offerValidity}</p>
    <div className="l14-actions"><Button busy={send.isPending} onClick={()=>send.mutate(preview)}>{send.isPending?t.working:t.sendOffer}</Button></div>
   </>}
   {send.isSuccess&&<p className="bt-text" role="status">{t.offerSent}</p>}
  </>:<State title={t.offerUnavailable} body={t.offerUnavailableBody} headingLevel={3}/>}
  {/* Outside the form: a failed re-read or a new amount must not hide what happened to a sent offer. */}
  <QuoteFailure write error={send.error} retry={()=>send.mutate(send.variables!)}/>
 </Card></div>;
}
function Offers({initialListing}:{initialListing?:string}){
 const {session,scope,organization,setOrganization,suffix}=useQuoteScope(),{locale,t}=useQuoteCopy(),cache=useQueryClient(),keys=useRef(new Map<string,string>());
 const rows=useQuery({queryKey:['l14',scope,'offers'],queryFn:({signal})=>authenticatedRequest<{items:Offer[]}>(`${quoteBase}/offers${suffix}`,{signal})});
 const refresh=()=>{void cache.invalidateQueries({queryKey:['l14',scope,'offers']});if(initialListing){void cache.invalidateQueries({queryKey:['l14','offer-source',initialListing]});void cache.invalidateQueries({queryKey:['l14','offer-availability',initialListing]});}};
 const action=useMutation({mutationFn:async({offer,kind}:{offer:Offer;kind:'accept'|'reject'|'reconcile'|'block'|'unblock'})=>{
  const token=`${offer.id}:${kind}:${offer.revision}`;if(!keys.current.has(token))keys.current.set(token,crypto.randomUUID());
  return authenticatedRequest<OfferOutcome>(`${quoteBase}/offers/${offer.id}/${kind==='accept'||kind==='reject'?'answer':kind}${suffix}`,post(kind==='accept'||kind==='reject'?{expected_revision:offer.revision,action:kind}:{},keys.current.get(token)!));
 },onSuccess:refresh,onError:refresh});
 const items=rows.data?.items??[];
 return <>
  <QuoteScope value={organization} onChange={setOrganization}/>
  <SamplePolicy/>
  {initialListing&&!organization&&<Make key={`${scope}:${initialListing}`} listingId={initialListing} onSaved={refresh}/>}
  {/* What happened to a sent answer comes first: a failed re-read must not say nothing changed. */}
  <QuoteFailure write error={action.error} retry={()=>{if(action.variables&&unconfirmedWrite(action.error))action.mutate(action.variables);else refresh();}}/>
  <QuoteFailure error={action.error?null:rows.error} retry={refresh}/>
  {rows.isPending?<QuoteLoading/>:rows.isError?null:items.length===0?<State title={t.empty} body={t.emptyBody}><ButtonLink href={`/${locale}/watches`}>{t.emptyOffersAction}</ButtonLink></State>:<>
   <div className="l14-actions"><Link className="l14-more" href={`/${locale}/watches`}>{t.browse}</Link><QuoteRefresh busy={rows.isFetching} onRefresh={()=>void cache.invalidateQueries({queryKey:['l14']})}/></div>
   <div className="l14-grid">{items.map(offer=>{
    const isBuyer=offer.buyer_id===session!.principal.actor.subject_id&&!organization;
    return <article key={offer.id} data-offer-id={offer.id} className="l14-stack"><Card className="l14-stack">
     <p className="l14-copy">{isBuyer?t.yourOffer:t.receivedOffer}</p>
     <WatchName listingId={offer.listing_id}/>
     <div className="l14-row"><ButtonLink variant="ghost" href={`/${locale}/watches/${offer.listing_id}`}>{t.watchContext}</ButtonLink><Badge tone={offer.state==='accepted'?'success':offer.state==='acceptance_pending'?'warning':'neutral'}>{t[offer.state]}</Badge></div>
     <Fees quote={offer.quote} seller={!isBuyer}/>
     <p className="l14-copy">{t.expires}: <bdi dir="ltr">{expiry(offer.expires_at,locale)}</bdi></p>
     {!isBuyer&&offer.state==='open'&&<div className="l14-actions"><Button disabled={action.isPending} onClick={()=>action.mutate({offer,kind:'accept'})}>{t.acceptOffer}</Button><Button variant="outline" disabled={action.isPending} onClick={()=>action.mutate({offer,kind:'reject'})}>{t.rejectOffer}</Button></div>}
     {offer.state==='acceptance_pending'&&<p className="bt-text" role="status">{t.pending}</p>}
     {!isBuyer&&offer.state==='acceptance_pending'&&<div className="l14-actions"><Button variant="outline" disabled={action.isPending} onClick={()=>action.mutate({offer,kind:'reconcile'})}>{t.reconcile}</Button></div>}
     {offer.order_id&&<div className="l14-actions"><ButtonLink href={orderReviewHref(locale,offer.order_id)}>{t.openOrder}</ButtonLink></div>}
     <div className="l14-actions"><Button variant="ghost" disabled={action.isPending} onClick={()=>action.mutate({offer,kind:'block'})}>{t.block}</Button><Button variant="ghost" disabled={action.isPending} onClick={()=>action.mutate({offer,kind:'unblock'})}>{t.unblock}</Button></div>
    </Card></article>;
   })}</div>
  </>}
 </>;
}
export default function OffersPage({initialListing:linked}:{initialListing?:string}){
 // Only a whole watch reference opens the offer form; any other link shows the person's offers.
 const session=useSession(),initialListing=linked&&validReference(linked)?linked:undefined;return <QuoteDesk kind="offers"><QuoteGate purpose="offers" listing={initialListing} next={returnPath('/offers',initialListing?`listing=${encodeURIComponent(initialListing)}`:'')}>{session&&<Offers key={session.access_fingerprint} initialListing={initialListing}/>}</QuoteGate></QuoteDesk>;}
