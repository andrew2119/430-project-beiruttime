'use client';
import { labSignal } from '@/features/lab/signal';
import { useEffect, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { WifiOff } from 'lucide-react';
import { Button, ButtonLink, Card, CardHead, Checkbox, Facts, Input, isCommitEnter, NumberFlowLazy, State, StatusChip, Verbatim } from '@beirut-time/ui/foundation';
import type { SlotContext } from '@/registry-types';
import { ApiError } from '@/lib/api/client';
import { authenticatedRequest, useSession, useSessionState, refreshSession, signInHref } from '@/features/identity/session';
import { amountText, auctionBase, beirutTime, bidMoney, bidQuoteRequest, command, errorCopy, minor, moneyFigure, quotePreview, QuotePreview, readLots, takesBids } from './api';
import type { AuctionMyBidV1, AuctionMyBidsV1 } from '@contracts/contracts-auction/core/my-bids';
import en from './en.json';
import ar from './ar.json';
import { useOperationScope } from './operation-scope';
import { heldCopy } from './held';

// Refresh every second only while the watch has an auction that is running or about to start
// and still open to bids or to a pending change; any other watch, including one with no auction
// or whose auction ended, closed or was cancelled, is read once.
const openModes:readonly (string|undefined)[]=[undefined,'bidding','first_bid_pending','listing_edit_pending','prebid_pending','prebid_reserved','cancellation_pending'];
/** The lot's price as a rolling figure, its parts named so the styling stays readable. */
function LotPrice({minor,currency,locale}:{minor:number;currency:string;locale:ComponentProps<typeof NumberFlowLazy>['locale']}) {
  const figure=moneyFigure(minor,currency);
  return <NumberFlowLazy value={figure.value} suffix={figure.suffix} format={figure.format} locale={locale}/>;
}

export const listingAuctionQuery=(resourceId?:string)=>({queryKey:['listing-auction',resourceId],enabled:!!resourceId,queryFn:({signal}:{signal:AbortSignal})=>readLots(resourceId,signal),retry:false as const,
  refetchInterval:(query:{state:{data?:Awaited<ReturnType<typeof readLots>>}})=>{const lot=query.state.data?.items?.[0];return lot&&(lot.status==='live'||lot.status==='scheduled')&&openModes.includes(lot.mode)?1000:false;}});

/** The signed-in individual buyer, the only person with a standing in an auction. */
function bidder(session:ReturnType<typeof useSession>) {
  return session?.principal.roles?.includes('buyer')&&!session.principal.actor.organization_id?{subject:session.principal.actor.subject_id,access:session.access_fingerprint}:undefined;
}
/** The buyer's own entry for one auction in their private bid list, or null when they have not bid in it. */
async function readMyBid(auctionId:string,access:string,signal?:AbortSignal):Promise<AuctionMyBidV1|null> {
  // The list runs from the latest end time, so a running auction is on the first page unless the buyer has very many.
  let cursor:string|null='';
  for(let page=0;cursor!==null&&page<5;page++) {
    const result:AuctionMyBidsV1=await authenticatedRequest<AuctionMyBidsV1>(`${auctionBase}/my-bids?limit=100${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`,{signal,accessFingerprint:access});
    const found=result.items.find(item=>item.auction_id===auctionId);
    if(found) return found;
    cursor=result.next_cursor??null;
  }
  return null;
}
function useMyBid(who:ReturnType<typeof bidder>,auctionId:string|undefined,version:string) {
  return useQuery({queryKey:['L05','my-bid',who?.access,auctionId,version],enabled:!!who&&!!auctionId,retry:false,queryFn:({signal})=>readMyBid(auctionId!,who!.access,signal),
    // The last answer stays on screen while a newer one loads, only for the same buyer and auction.
    placeholderData:(previous:AuctionMyBidV1|null|undefined,query)=>query?.queryKey[2]===who?.access&&query?.queryKey[3]===auctionId?previous:undefined});
}
/** A submission of the buyer's accepted in this visit: the history receipts it wrote, and the price it placed where the buyer named one. */
type SentBid={after:number;through:number;amount_minor?:number};
/** Facts about the buyer's own bids, held in memory for this visit only. */
const remembered=<T,>(queryKey:readonly unknown[])=>({queryKey,enabled:false,staleTime:Infinity,gcTime:Infinity,queryFn:():T|null=>null});
const sentBidsKey=(subject?:string,auctionId?:string)=>['L05','sent-bids',subject,auctionId] as const;
export function rememberSentBid(cache:QueryClient,subject:string,auctionId:string,sent:SentBid) {
  cache.setQueryData<SentBid[]>(sentBidsKey(subject,auctionId),all=>[...all??[],sent]);
}
type HistoryBid={sequence:number;bidder_label:string;amount:{amount:string}};
/** The masked name the public history shows for the signed-in buyer, learned only from the buyer's own bid data. */
export function useOwnBidderLabel(auctionId:string,version:string,bids:readonly HistoryBid[]) {
  const who=bidder(useSession()); const cache=useQueryClient();
  const mine=useMyBid(who,auctionId,version);
  const known=useQuery(remembered<string>(['L05','own-label',who?.subject,auctionId]));
  const sent=useQuery(remembered<SentBid[]>(sentBidsKey(who?.subject,auctionId)));
  const sentLabel=sent.data?.map(own=>{
    // A bid sent from this browser names its buyer only when exactly one history row can be it. A maximum names no
    // price: the auction writes its sender's row first, and no row when the leader raises their own maximum.
    const placed=own.amount_minor;
    const rows=bids.filter(row=>row.sequence>own.after&&row.sequence<=own.through&&(placed===undefined?row.sequence===own.after+1:sameAmount(row.amount.amount,placed)));
    return rows.length===1?rows[0].bidder_label:undefined;
  }).find(Boolean);
  const label=who?(mine.data?.my_status==='leading'?mine.data.leader:null)??sentLabel??known.data??undefined:undefined;
  useEffect(()=>{if(label)cache.setQueryData(['L05','own-label',who?.subject,auctionId],label);},[label,who?.subject,auctionId,cache]);
  return label;
}
function sameAmount(value:string,amountMinor:number) { try{return minor(value)===amountMinor;}catch{return false;} }
/** Dispatched by "Bid again" with the next minimum just read; whichever bid field is on the page fills it in. */
export const BID_AGAIN='bt:bid-again';
export type BidAgain={listingId:string;minimum:number};
/** The signed-in buyer's standing in a running auction, with the way back to the bid form once outbid. */
export function OwnStanding({listingId,auctionId,version,open,locale}:{listingId:string;auctionId:string;version:string;open:boolean;locale:'en'|'ar'}) {
  const t=locale==='ar'?ar:en; const who=bidder(useSession()); const mine=useMyBid(who,auctionId,version);
  const bid=mine.data;
  // The auction's own read says whether it takes bids and what the next one must be; only an outbid buyer needs it.
  const lots=useQuery({...listingAuctionQuery(listingId),enabled:open&&bid?.my_status==='outbid'});
  const lot=lots.data?.items[0];
  if(!who||!open) return null;
  // The standing can be newer than the auction read on screen, so the next minimum is read again on the click.
  async function again() {
    const read=await lots.refetch();const next=read.data?.items[0];
    if(read.isError||!next||next.status!=='live'||!takesBids(next)) return;
    window.dispatchEvent(new CustomEvent<BidAgain>(BID_AGAIN,{detail:{listingId,minimum:next.next_minimum_minor}}));
  }
  const line=bid?bid.my_status==='leading'?t.leading:t.outbidStanding.replace('{amount}',bidMoney(bid.current_price_minor,locale,bid.currency)):mine.isError?t.standingUnavailable:'';
  return <div className="auction-row"><p role="status">{line}</p>
    {bid?.my_status==='outbid'&&!lots.isError&&lot?.status==='live'&&takesBids(lot)&&<Button raised size="sm" onClick={()=>void again()}>{t.bidAgain}</Button>}</div>;
}
export default function BidSlot({resourceId,locale}:SlotContext) {
  const session=useSession(); const sessionState=useSessionState();
  return <BidView key={`${session?.access_fingerprint??'signed-out'}:${resourceId??''}`} resourceId={resourceId} locale={locale} session={session} sessionState={sessionState}/>;
}
function BidView({resourceId,locale,session,sessionState}:Pick<SlotContext,'resourceId'|'locale'>&{session:ReturnType<typeof useSession>;sessionState:ReturnType<typeof useSessionState>}) {
  const owner=session?.access_fingerprint; const t=locale==='ar'?ar:en; const cache=useQueryClient(); const operationScope=useOperationScope();
  const lots=useQuery(listingAuctionQuery(resourceId));
  const lot=lots.data?.items[0]; const held=!!lot?.mode&&lot.mode!=='bidding'; const closed=heldCopy(lot?.mode,t); const [amount,setAmount]=useState(''); const [savedQuote,setQuote]=useState<QuotePreview|null>(null);
  const quote=savedQuote?.auction_revision===lot?.revision?savedQuote:null;
  const [reviewed,setReviewed]=useState(false); const [message,setMessage]=useState(''); const [pending,setPending]=useState(false); const [uncertain,setUncertain]=useState(false);
  const attempt=useRef<{key:string;reviewKey:string;body:{amount_minor:number;fee_quote_id:string;expected_revision:number};after:number;quote:QuotePreview;phase:'review'|'bid'}|null>(null);
  const [amountError,setAmountError]=useState(''); const [refocus,setRefocus]=useState(0); const amountInput=useRef<HTMLInputElement>(null);
  // The buyer's own standing, or a bid seen in the public history, tells which masked name is theirs.
  const known=useQuery(remembered<string>(['L05','own-label',bidder(session)?.subject,lot?.id]));
  const mine=useMyBid(bidder(session),lot?.id,`${lot?.revision}:${lot?.accepted_sequence}`);
  useEffect(()=>{if(refocus) amountInput.current?.focus();},[refocus]);
  // "Bid again" beside the buyer's standing fills in the next minimum here; a bid still being confirmed is left alone.
  useEffect(()=>{
    const fill=(event:Event)=>{
      const {listingId,minimum}=(event as CustomEvent<BidAgain>).detail;
      if(listingId!==resourceId||pending||uncertain||!amountInput.current) return;
      setAmount(amountText(minimum));setQuote(null);setReviewed(false);setAmountError('');setRefocus(count=>count+1);
    };
    window.addEventListener(BID_AGAIN,fill);
    return ()=>window.removeEventListener(BID_AGAIN,fill);
  },[resourceId,pending,uncertain]);
  /** A refusal about the amount sits under the field, any other below the form; focus returns to the field either way. */
  function refuse(code:string|undefined,text:string) {
    const aboutAmount=code==='bid_too_low'||code==='bid_amount_limit';
    setAmountError(aboutAmount?text:'');setMessage(aboutAmount?'':text);setRefocus(count=>count+1);
  }
  async function preview() {
    if(!lot||lot.currency!=='USD'||!session||!owner||pending||uncertain) return;
    let amount_minor:number;
    try { amount_minor=minor(amount); } catch { setAmountError(t.amountInvalid);setMessage('');setRefocus(count=>count+1);return; }
    const scope=operationScope(); setPending(true); setQuote(null);setReviewed(false);setAmountError('');
    try {
      const result=await authenticatedRequest<unknown>('/api/web/v1/pricing/v1/quotes',{method:'POST',signal:scope.controller.signal,accessFingerprint:owner,headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(bidQuoteRequest(lot.id,lot.revision,amount_minor))});
      if(!scope.active) return;
      setQuote(quotePreview(result,amount_minor,lot.revision,lot.id,session.principal.actor.subject_id,lot.currency));setMessage('');
    } catch(error) {if(scope.active) refuse(error instanceof ApiError?error.code:undefined,errorCopy(error,t));}
    finally {if(scope.active) setPending(false);}
  }
  async function submit(event:React.FormEvent) {
    event.preventDefault(); if(!lot||!owner||pending||(!uncertain&&(!quote||!reviewed))) return;
    const scope=operationScope(); setPending(true);setMessage(t.pending);setAmountError('');
    try {
      if(!attempt.current) { if(!quote) throw new ApiError(409,'fee_preview_required',''); attempt.current={key:crypto.randomUUID(),reviewKey:crypto.randomUUID(),body:{amount_minor:minor(amount),fee_quote_id:quote.id,expected_revision:lot.revision},after:lot.accepted_sequence,quote,phase:'review'}; }
      const current=attempt.current;
      if(current.phase==='review') {
        await authenticatedRequest(`/api/web/v1/pricing/v1/quotes/${current.quote.id}/review`,{method:'POST',signal:scope.controller.signal,accessFingerprint:owner,headers:{'Content-Type':'application/json','Idempotency-Key':current.reviewKey},body:JSON.stringify({...current.quote.request,quote_revision:current.quote.quote_revision,payable_minor:current.quote.total_minor})});
        if(!scope.active) return;
        current.phase='bid';
      }
      const result=await command(`/auctions/${lot.id}/bids`,current.body,current.key,scope.controller.signal,owner);
      if(!scope.active) return;
      let said='';
      if(result.status==='succeeded') {
        labSignal('bid-placed');
        const placed=current.body.amount_minor;
        if(session&&result.accepted_sequence!==undefined) rememberSentBid(cache,session.principal.actor.subject_id,lot.id,{amount_minor:placed,after:current.after,through:result.accepted_sequence});
        // Another buyer's maximum answers a bid it beats at once, with a higher price.
        said=(result.current_minor??0)>placed?t.outbidAtOnce.replace('{amount}',bidMoney(placed,locale)):t.accepted;
      }
      setUncertain(false);
      if(said) setMessage(said); else refuse(result.code,(t as Record<string,string>)[result.code]??t.notConfirmed);
      attempt.current=null;setQuote(null);setReviewed(false);
      void cache.invalidateQueries({queryKey:['listing-auction',resourceId]});void cache.invalidateQueries({queryKey:['L05','my-bid']});
    } catch(error) {
      if(!scope.active) return;
      const unknown=!(error instanceof ApiError)||error.status>=500;setUncertain(unknown);
      if(!unknown) attempt.current=null;
      if(unknown) setMessage(errorCopy(error,t)); else refuse((error as ApiError).code,errorCopy(error,t));
    } finally {if(scope.active) setPending(false);}
  }
  if(!resourceId) return null;
  // A bid still waiting for its answer keeps its retry while the auction cannot be read.
  if(lots.isError&&!(uncertain&&lot)) return <Card className="auction-feature"><State kind="error" title={t.bid} body={errorCopy(lots.error,t)}><Button raised size="sm" onClick={()=>void lots.refetch()}>{t.retry}</Button></State></Card>;
  // An auction that cannot be asked for until the connection returns says so, instead of a check that never ends.
  if(!lot) return lots.isPending?<Card className="auction-feature">{lots.fetchStatus==='paused'?<State icon={WifiOff} title={t.auctionWaitingConnection}/>:<State kind="loading" title={t.loadingAuction}/>}</Card>:null;
  const money=(value:number)=>bidMoney(value,locale,lot.currency);
  const timing=(lot.status==='scheduled'?t.starting:lot.status==='ended'?t.finished:t.started).replace('{start}',beirutTime(lot.starts_at,locale)).replace('{end}',beirutTime(lot.ends_at,locale));
  const facts=[
    {label:t.highestBidder,value:!lot.leader?t.noBidder:lot.leader===known.data||mine.data?.my_status==='leading'&&lot.leader===mine.data.leader?t.you:<Verbatim>{lot.leader}</Verbatim>},
    ...(lot.status==='scheduled'?[{label:t.startsFact,value:beirutTime(lot.starts_at,locale)}]:[]),
    {label:lot.status==='ended'?t.endedFact:t.endsFact,value:beirutTime(lot.ends_at,locale)},
    {label:t.reserveFact,value:lot.reserve_set?t.reserveMustMeet:t.reserveOpen},
  ];
  // A bid that got no answer keeps its form and retry, even once the sale is held or the auction has ended.
  const open=uncertain||!held&&lot.status!=='ended';
  const form=<form onSubmit={submit} className="auction-bid-form">
    <Input ref={amountInput} label={t.amount} value={amount} inputMode="decimal" autoComplete="off" required disabled={pending||uncertain} error={amountError||undefined}
      onValueChange={value=>{setAmount(value);setQuote(null);setReviewed(false);setAmountError('');}}
      onKeyDown={e=>{if(!isCommitEnter(e)||quote||uncertain) return; e.preventDefault(); if(lot.status==='live') void preview();}} />
    <Button raised variant="outline" disabled={pending||uncertain||!amount||lot.status!=='live'} onClick={preview}>{t.fees}</Button>
    {quote&&<div className="auction-fee-preview"><p className="muted">{t.samplePolicy}</p>
      <Facts items={[{label:t.buyerFee,value:money(quote.buyer_fee_minor)},{label:t.shipping,value:money(quote.shipping_minor)},{label:t.tax,value:money(quote.tax_minor)},{label:t.total,value:money(quote.total_minor)}]}/>
      <Checkbox label={t.confirmFees} checked={reviewed} onCheckedChange={setReviewed}/></div>}
    <Button raised type="submit" disabled={pending||(!uncertain&&(!reviewed||!quote||lot.status!=='live'))}>{uncertain?t.retry:t.bid}</Button></form>;
  return <Card className="auction-feature auction-bid-panel"><CardHead title={t.bid} actions={<StatusChip hue={held?closed.hue:lot.status==='live'?'green':lot.status==='scheduled'?'blue':'neutral'}>{held?closed.status:t[lot.status]}</StatusChip>}/>
    <div className="auction-price"><span>{t.current}</span><strong><LotPrice minor={lot.current_minor||lot.opening_minor} currency={lot.currency} locale={locale}/></strong><small>{t.next}: {money(lot.next_minimum_minor)}</small></div>
    <Facts items={facts}/>
    <details><summary>{t.rules}</summary><p>{timing}</p><p>{lot.reserve_set?t.reserveSet:t.reserveNone} · {t.extension}</p><p>{t.highValue} {money(lot.high_value_minor)}</p>
      <dl>{lot.increment_bands.map(b=><div key={b.from_minor}><dt>{t.bidStep}</dt><dd>{t.bidStepRule.replace('{amount}',money(b.from_minor)).replace('{step}',money(b.step_minor))}</dd></div>)}</dl></details>
    {held&&<p role="status">{closed.body}</p>}
    {session?open&&form:lot.status!=='ended'&&(sessionState==='restoring'?<State kind="loading" headingLevel={3} title={t.loadingAuction}/>
      :sessionState==='unavailable'?<State kind="error" headingLevel={3} title={t.unavailable}><Button raised size="sm" onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State>
      :<div className="auction-signin"><p>{t.signinBuyer}</p><ButtonLink raised href={signInHref(`/watches/${resourceId}`,locale)}>{t.signin}</ButtonLink></div>)}
    <p role="status" aria-live="polite">{message}</p>
  </Card>;
}
