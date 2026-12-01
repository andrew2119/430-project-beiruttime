'use client';
import { labSignal } from '@/features/lab/signal';
import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { authenticatedRequest } from '@/features/identity/session';
import { Button, Facts, Input, Figure } from '@beirut-time/ui/foundation';
import type { Quote } from '@contracts/contracts-pricing/quotes';
import type { Offer, OfferOutcome } from '@contracts/contracts-pricing/offers';
import { money, parseMinor } from '@/features/pricing/money';
import { unconfirmedWrite } from '@/features/pricing/quote-commands';
import { QuoteFailure, expiry, fill, post, quoteBase, useQuoteCopy } from '@/features/pricing/quote-shared';
import { useOfferCopy } from './copy';
import { Fees, offerPreview, reviewPreview, useStableKeys } from './shared';

type Props={offer:Offer;suffix:string;onDone:()=>void};
/** The counter price both sides see, with the time left to answer it. */
export function CounterNote({offer}:{offer:Offer}){
 const {locale}=useQuoteCopy(),c=useOfferCopy(locale);
 if(offer.counter_minor==null)return null;
 const items=[{label:c.counter,value:<Figure>{money(offer.counter_minor,offer.quote.currency,locale)}</Figure>}];
 if(offer.state==='open'&&offer.counter_expires_at)items.push({label:c.counterBy,value:<bdi>{expiry(offer.counter_expires_at,locale)}</bdi>});
 return <Facts aria-label={c.counter} items={items}/>;
}
/** The seller may answer an open offer with one higher price. */
export function SellerCounter({offer,suffix,onDone}:Props){
 const {locale}=useQuoteCopy(),c=useOfferCopy(locale),keys=useStableKeys(),field=useRef<HTMLInputElement>(null);
 const [open,setOpen]=useState(false),[amount,setAmount]=useState(''),[problem,setProblem]=useState('');
 const send=useMutation({mutationFn:(amount_minor:number)=>authenticatedRequest<OfferOutcome>(`${quoteBase}/offers/${offer.id}/counter${suffix}`,post({expected_revision:offer.revision,amount_minor},keys.stable(`${offer.revision}:${amount_minor}`))),onSuccess:result=>{if(result.status!=='denied')labSignal('offer-answered');setOpen(false);onDone();},onError:onDone});
 const asked=money(offer.quote.price_minor,offer.quote.currency,locale);
 const submit=()=>{
  if(send.isPending)return;
  let minor:number|null=null;
  try {minor=parseMinor(amount,offer.quote.currency);} catch {minor=null;}
  if(minor===null||minor<=offer.quote.price_minor){setProblem(fill(c.counterTooLow,{price:asked}));field.current?.focus();return;}
  setProblem('');send.mutate(minor);
 };
 if(!open)return <div className="l14-actions"><Button raised variant="outline" size="sm" onClick={()=>setOpen(true)}>{c.counterStart}</Button></div>;
 return <form className="l14-form" noValidate onSubmit={event=>{event.preventDefault();submit();}}>
  <Input ref={field} name="counter-amount" label={c.counterAmount} hint={fill(c.counterHint,{price:asked})} error={problem||undefined} inputMode="decimal" autoComplete="off" required readOnly={send.isPending} value={amount} onValueChange={value=>{setAmount(value);setProblem('');}}/>
  <div className="l14-actions"><Button type="submit" raised busy={send.isPending}>{c.counterSend}</Button><Button raised variant="outline" size="sm" disabled={send.isPending} onClick={()=>setOpen(false)}>{c.cancel}</Button></div>
  <QuoteFailure write error={send.error} retry={unconfirmedWrite(send.error)?()=>send.mutate(send.variables!):undefined}/>
 </form>;
}
/** The buyer sees the exact fees on the counter price before accepting it, or declines it. */
export function BuyerCounter({offer,suffix,onDone}:Props){
 const {locale,t}=useQuoteCopy(),c=useOfferCopy(locale),keys=useStableKeys();
 const [preview,setPreview]=useState<Quote|null>(null);
 const build=useMutation({mutationFn:()=>offerPreview(offer.listing_id,offer.listing_revision,offer.quote.currency,offer.counter_minor!,keys),onSuccess:setPreview});
 const answer=useMutation({mutationFn:async(quote:Quote|null)=>{
  if(quote)await reviewPreview(quote,keys);
  const kind=quote?'accept':'decline',body={expected_revision:offer.revision,...(quote?{fee_quote_id:quote.id}:{})};
  return authenticatedRequest<OfferOutcome>(`${quoteBase}/offers/${offer.id}/counter/${kind}${suffix}`,post(body,keys.stable(`${kind}:${offer.revision}:${quote?.id??''}`)));
 },onSuccess:result=>{
  // A refused or denied answer is final: the old fee preview and its keys go, so the fees can be reviewed again.
  // A lost answer keeps both, so Try again repeats the same operation.
  if(result.status==='denied'){setPreview(null);keys.clear();}
  onDone();
 },onError:error=>{
  if(!unconfirmedWrite(error)){setPreview(null);keys.clear();}
  onDone();
 }});
 const busy=build.isPending||answer.isPending;
 return <div className="l14-stack">
  <p className="bt-text">{c.counterReceived}</p>
  {preview&&<><Fees quote={preview}/><p className="bt-text">{fill(t.previewExpires,{time:expiry(preview.expires_at,locale)})}</p></>}
  <div className="l14-actions">
   {preview?<Button raised busy={answer.isPending&&!!answer.variables} disabled={busy} onClick={()=>answer.mutate(preview)}>{c.counterAccept}</Button>
    :<Button raised busy={build.isPending} disabled={busy} onClick={()=>build.mutate()}>{c.counterFees}</Button>}
   <Button raised variant="outline" size="sm" disabled={busy} onClick={()=>answer.mutate(null)}>{c.counterDecline}</Button>
  </div>
  <QuoteFailure write error={build.error} retry={()=>build.mutate()}/>
  <QuoteFailure write error={answer.error} retry={unconfirmedWrite(answer.error)?()=>answer.mutate(answer.variables!):undefined}/>
 </div>;
}
