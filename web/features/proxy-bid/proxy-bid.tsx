'use client';
import {useEffect,useRef,useState} from 'react';
import {usePageRead} from '@/lib/page-speed/read';
import {useSlotAuction} from './slot-read';
import {PageFrame,PageHeader} from '@/shell/foundation/page';
import {definePageRead} from '@/lib/page-speed/definition';
import {formatNumber,Button,ButtonLink,Card,Input,State,RowSkeleton} from '@beirut-time/ui/foundation';
import type {SlotContext} from '@/registry-types';
import type {BidHistory,AuctionSnapshot} from '@contracts/contracts-auction/core';
import {ApiError,request} from '@/lib/api/client';
import {refreshSession,signInHref,useBuyerSession} from './session';
import {lookupMaximum,readOwnMaximum,type OwnMaximum,MAX_QUOTE_MINOR,previewMaximum,reviewMaximum,sendMaximum,type MaximumIntent,type MaximumQuote} from './maximum-api';
import {formatMinor,parseMaximum} from './money';
import en from './en.json';
import ar from './ar.json';

type FormProps={snapshot?:AuctionSnapshot;lifecycle?:'live'|'scheduled'|'ended'|'unavailable';auctionId:string;revision:number;currency:'USD'|'LBP';locale:'en'|'ar';onRefresh:()=>void;signInNext?:string;getQuote?:(amount:number,signal:AbortSignal)=>Promise<MaximumQuote>};
export function MaximumForm(props:FormProps) {
  const session=useBuyerSession();
  return <MaximumFormForBuyer key={`${session.fingerprint}:${props.auctionId}`} snapshot={props.snapshot} lifecycle={props.lifecycle} auctionId={props.auctionId} revision={props.revision} currency={props.currency} locale={props.locale} onRefresh={props.onRefresh} signInNext={props.signInNext} getQuote={props.getQuote} session={session}/>;
}
function MaximumFormForBuyer({snapshot,lifecycle='live',auctionId,revision,currency,locale,onRefresh,getQuote,signInNext,session}:FormProps&{session:ReturnType<typeof useBuyerSession>}) {
  const t=locale==='ar'?ar:en;
  const [value,setValue]=useState(''),[savedQuote,setQuote]=useState<MaximumQuote|null>(null);
  const quote=savedQuote?.auction_revision===revision?savedQuote:null;
  const [state,setState]=useState<'idle'|'quoting'|'quoted'|'quoteUnavailable'|'quoteExpired'|'sending'|'acknowledged'|'invalidAmount'|'denied'|'stale'|'uncertain'|'offline'>('idle');
  const [operationReference,setOperationReference]=useState<string|null>(null);
  const intent=useRef<MaximumIntent|null>(null),generation=useRef(0),cancellation=useRef<AbortController|null>(null);
  const submitted=useRef(false);
  const review=useRef<{key:string;quote:MaximumQuote;acknowledged:boolean}|null>(null);
  const allowed=Boolean(session.state==='authenticated'&&session.signedIn&&session.subjectId&&session.fingerprint&&!session.organizationId&&session.roles.includes('buyer'));
  useEffect(()=>()=>{generation.current++;cancellation.current?.abort();intent.current=null;review.current=null;},[]);
  const [stored,setStored]=useState<OwnMaximum|null>(null);
  const [readState,setReadState]=useState<'loading'|'available'|'unavailable'|'denied'>('loading');
  const [readAttempt,retryRead]=useState(0),[readRevision,setReadRevision]=useState<number|null>(null);
  const [readDenied,setReadDenied]=useState(false);
  const readReady=readState==='available'&&readRevision===revision;
  function clearDeniedAccess() {
    generation.current++;
    cancellation.current?.abort();cancellation.current=null;
    setStored(null);setQuote(null);setValue('');review.current=null;
    if(!submitted.current) {intent.current=null;setOperationReference(null);}
    setReadRevision(null);setReadState('denied');setReadDenied(true);
    setState('denied');
  }
  useEffect(()=>{
    if(!allowed||!session.subjectId||!session.fingerprint) return;
    const controller=new AbortController(),epoch=generation.current;
    readOwnMaximum(auctionId,{subjectId:session.subjectId,accessFingerprint:session.fingerprint},controller.signal)
      .then(result=>{if(!controller.signal.aborted&&epoch===generation.current){if(result.revision!==revision) throw new ApiError(503,'stale_private_maximum','');setStored(result);setReadRevision(result.revision);setReadDenied(false);setReadState('available');}})
      .catch(error=>{if(!controller.signal.aborted&&epoch===generation.current){
        setStored(null);
        const denied=error instanceof ApiError&&[401,403].includes(error.status);
        setReadState(denied?'denied':'unavailable');
        if(denied) clearDeniedAccess();
      }});
    return ()=>controller.abort();
  },[allowed,auctionId,revision,session.subjectId,session.fingerprint,readAttempt]);
  async function submit() {
    if(lifecycle!=='live'||!allowed||!readReady||(intent.current&&!review.current)||state==='sending'||state==='quoting'||!session.fingerprint||!getQuote) return;
    if(navigator.onLine===false) {setState(intent.current?'uncertain':'offline');return;}
    const amount=parseMaximum(value);
    if(amount===null) {setState('invalidAmount');return;}
    const epoch=generation.current;
    cancellation.current??=new AbortController();
    const signal=cancellation.current.signal;
    if(!quote&&!intent.current) {
      setState('quoting');
      try {
        const preview=await getQuote(amount,signal);
        if(epoch!==generation.current) return;
        if(preview.amount_minor!==amount||preview.auction_revision!==revision||!Number.isSafeInteger(preview.buyer_fee_minor)||preview.buyer_fee_minor<0||
          !Number.isSafeInteger(preview.total_minor)||preview.total_minor<amount||preview.currency!==currency||
          !preview.fee_quote_id||!(Date.parse(preview.expires_at)>Date.now())) throw new Error('invalid_quote');
        setQuote(preview);setState('quoted');
      } catch(error) {
        if(epoch!==generation.current) return;
        if(error instanceof ApiError&&[401,403].includes(error.status)) clearDeniedAccess();
        else setState(error instanceof ApiError&&error.status===422?'invalidAmount':'quoteUnavailable');
      }
      return;
    }
    // An uncertain operation always retries the exact original body/key, even
    // after quote expiry. Only the authoritative runtime can reconcile it.
    if(!intent.current&&quote&&Date.parse(quote.expires_at)<=Date.now()) {setQuote(null);setState('quoteExpired');return;}
    intent.current??={key:crypto.randomUUID(),amount_minor:amount,fee_quote_id:quote!.fee_quote_id,revision,owner:session.fingerprint};
    const pending=intent.current;
    review.current??={key:crypto.randomUUID(),quote:quote!,acknowledged:false};
    const acknowledgement=review.current;
    setState('sending');
    try {
      if(!acknowledgement.acknowledged) {
        await reviewMaximum(acknowledgement.quote,acknowledgement.key,signal);
        acknowledgement.acknowledged=true;
      }
      submitted.current=true;
      setOperationReference(pending.key);
      const result=await sendMaximum(auctionId,pending,signal);
      if(epoch!==generation.current||pending.owner!==session.fingerprint) return;
      if(result.status==='succeeded') {intent.current=null;submitted.current=false;review.current=null;setOperationReference(null);setValue('');setQuote(null);setState('acknowledged');onRefresh();}
      else if(result.status==='denied') {intent.current=null;submitted.current=false;review.current=null;setOperationReference(null);setQuote(null);setState('denied');onRefresh();}
      else setState('uncertain');
    } catch(error) {
      if(epoch!==generation.current) return;
      if(error instanceof ApiError&&[401,403].includes(error.status)) clearDeniedAccess();
      else if(error instanceof ApiError&&[409,412].includes(error.status)) {intent.current=null;submitted.current=false;review.current=null;setOperationReference(null);setQuote(null);setState('stale');}
      else if(error instanceof ApiError&&[400,404,422].includes(error.status)) {intent.current=null;submitted.current=false;review.current=null;setOperationReference(null);setQuote(null);setState('denied');}
      else setState('uncertain');
    }
  }
  async function reconcile() {
    const pending=intent.current;
    if(!allowed||!pending||!session.subjectId||state==='sending') return;
    const epoch=generation.current;
    cancellation.current??=new AbortController();
    setState('sending');
    try {
      const result=await lookupMaximum(auctionId,pending,session.subjectId,cancellation.current.signal);
      if(epoch!==generation.current) return;
      if(result.state==='pending') {setState('uncertain');return;}
      intent.current=null;submitted.current=false;review.current=null;setOperationReference(null);setQuote(null);
      setState(result.state==='accepted'?'acknowledged':result.state==='stale'?'stale':'denied');
      onRefresh();
    } catch(error) {
      if(epoch!==generation.current) return;
      if(error instanceof ApiError&&[401,403].includes(error.status)) {
        clearDeniedAccess();
      } else setState('uncertain');
    }
  }
  const frozen=state==='sending'||state==='uncertain'||state==='quoting';
  const privacyId=`proxy-privacy-${auctionId}`,feedbackId=`proxy-feedback-${auctionId}`,limitId=`proxy-limit-${auctionId}`;
  return <Card className="proxy-panel">{snapshot&&<PublicAuctionFacts auction={snapshot} locale={locale}/>}<h2>{t.privateMaximum}</h2><p id={privacyId}>{t.privacy}</p>
    {session.state==='restoring'?<><State title={t.loading} body={t.privacy} kind="loading"/><RowSkeleton/></>:session.state==='unavailable'?<State body={t.retryBody} title={t.unavailable} kind="error"><Button size="sm" onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State>:!allowed?<State body={t.retryBody} title={session.signedIn?t.accessDenied:t.signIn}>{!session.signedIn&&<ButtonLink href={signInHref(signInNext??'/buyer',locale)}>{t.account}</ButtonLink>}</State>:currency!=='USD'||!getQuote?<State body={t.retryBody} title={t.unavailable} kind="error"/>:<><p>{lifecycle==='unavailable'?t.unavailable:lifecycle==='ended'?t.auctionEnded:lifecycle==='scheduled'?t.auctionScheduled:''}</p>{lifecycle==='unavailable'&&<Button type="button" variant="outline" onClick={onRefresh}>{t.retry}</Button>}{operationReference&&<div role="status"><p>{t.operationReference}: <bdi dir="ltr">{operationReference}</bdi></p><p>{t.uncertain}</p><Button type="button" disabled={state==='sending'} onClick={()=>void reconcile()}>{t.checkOperation}</Button></div>}{lifecycle!=='live'&&!operationReference&&state!=='idle'&&<p role="status">{t[state]}</p>}<div aria-live="polite">{readState==='denied'?t.accessDenied:readState==='unavailable'?t.maximumUnavailable:!readReady?t.loading:
        stored?.amount_minor===null?t.noMaximum:<><p>{t.storedMaximum}: <bdi dir="ltr">{stored&&formatMinor(stored.amount_minor!,'USD',locale)}</bdi></p><p>{stored?.active?t.activeMaximum:t.inactiveMaximum}</p></>}</div>
      {(readState==='unavailable'||readState==='denied')&&<Button type="button" variant="outline" onClick={()=>{setStored(null);setReadState('loading');setReadRevision(null);retryRead(attempt=>attempt+1);}}>{t.retry}</Button>}
      {lifecycle==='live'&&<form onSubmit={event=>{event.preventDefault();void submit();}}>
      {!readDenied&&<div>
      <p id={limitId} className="buyer-note">{t.quoteLimit}: <bdi dir="ltr">{formatMinor(MAX_QUOTE_MINOR,currency,locale)}</bdi></p>
      <Input id={`maximum-${auctionId}`} inputMode="decimal" autoComplete="off" type="text" value={value} label={`${t.maximumLabel} (USD)`} hint={t.privacy}
        disabled={frozen||!readReady} onValueChange={next=>{setValue(next.slice(0,18));setQuote(null);setState('idle');}}/>
      {readReady&&quote&&<div className="proxy-quote"><p>{t.sampleFeePolicy}</p><p>{t.quoteBasis}</p><dl>
        <div><dt>{t.quoteFee}</dt><dd><bdi dir="ltr">{formatMinor(quote.buyer_fee_minor,quote.currency,locale)}</bdi></dd></div>
        <div><dt>{t.quoteTotal}</dt><dd><bdi dir="ltr">{formatMinor(quote.total_minor,quote.currency,locale)}</bdi></dd></div>
      </dl></div>}
      <p id={feedbackId} role="status" aria-live="polite">{state==='quoted'&&savedQuote&&!quote?t.stale:state==='idle'?'':state==='sending'?t.sending:t[state]}</p>
      {state==='uncertain'&&operationReference&&<p>{t.operationReference}: <bdi dir="ltr">{operationReference}</bdi></p>}
      <div className="proxy-actions"><Button size="sm" type="submit" disabled={!readReady||Boolean(operationReference&&!quote)||state==='sending'||state==='quoting'}>{state==='uncertain'?t.retry:state==='sending'?t.sending:quote?t.setMaximum:t.previewMaximum}</Button>
        {state==='stale'&&<Button size="sm" variant="outline" type="button" onClick={onRefresh}>{t.refreshAuction}</Button>}</div>
      </div>}
    </form>}</>}
  </Card>;
}

export const listingAuctionRead=definePageRead({
  key:(listingId:string)=>['listing-auction',listingId],warm:'safe',fresh:1000,
  ask:(signal,listingId:string)=>request<{items:AuctionSnapshot[]}>(
    `/api/web/v1/auction/v1/auctions?listing_id=${encodeURIComponent(listingId)}`,{signal}),
});

/** L04 supplies the listing id; Auction owns its canonical lot and revision. */
export default function ProxyBidSlot({locale,resourceId}:SlotContext) {
  const session=useBuyerSession();
  return <AuctionMaximumSlot key={`${session.fingerprint}:${session.state}:${resourceId}`} locale={locale} resourceId={resourceId}/>;
}
function AuctionMaximumSlot(props:SlotContext) {
  const {resourceId}=props;
  const query=useSlotAuction(resourceId);
  return <AuctionMaximumContent locale={props.locale} resourceId={props.resourceId} query={query}/>;
}
function BuyerAuctionSlot(props:SlotContext) {
  const session=useBuyerSession();
  const query=usePageRead(props.resourceId?listingAuctionRead(props.resourceId):null);
  const {refetch}=query;
  useEffect(()=>{const timer=setInterval(()=>void refetch(),1000);return ()=>clearInterval(timer);},[refetch]);
  return <AuctionMaximumContent showFacts key={`${session.fingerprint}:${session.state}:${props.resourceId}`} locale={props.locale} resourceId={props.resourceId} query={query}/>;
}
function AuctionMaximumContent({locale,resourceId,query,showFacts=false}:SlotContext&{showFacts?:boolean;query:Pick<ReturnType<typeof usePageRead<{items:AuctionSnapshot[]}>>,'data'|'isPending'|'isError'|'isSuccess'> & {refetch:()=>unknown}}) {
  const t=locale==='ar'?ar:en,session=useBuyerSession();
  const [retained,setRetained]=useState<AuctionSnapshot|null>(null);
  // SlotContext.resourceId is the listing id, as on the published manual bid slot.
  // Share its canonical query so two bid controls do not double the poll budget.

  const validPage=Array.isArray(query.data?.items)&&query.data.items.length<=100;
  const auction=validPage?query.data!.items[0]:undefined;
  const canonical=auction&&typeof auction.id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(auction.id)&&
    auction.listing_id===resourceId&&auction.currency==='USD'&&Number.isSafeInteger(auction.revision)&&auction.revision>0&&
    ['live','scheduled','ended'].includes(auction.status);
  if(canonical&&auction!==retained) setRetained(auction);
  const context=canonical?auction:retained;
  if(context) {
    return <MaximumForm snapshot={showFacts?context:undefined} lifecycle={canonical&&!query.isError?context.status:'unavailable'} auctionId={context.id} revision={context.revision} currency={context.currency} locale={locale}
      signInNext={`/buyer/auctions/${resourceId}`} getQuote={(amount,signal)=>previewMaximum(context,amount,{subjectId:session.subjectId!,accessFingerprint:session.fingerprint!},signal)}
      onRefresh={()=>{void query.refetch();}}/>;
  }
  if(!resourceId||(!showFacts&&!auction&&query.isSuccess&&validPage)) return null;
  const message=query.isPending?t.loading:t.unavailable;
  return <Card className="proxy-panel"><h2>{t.privateMaximum}</h2><p>{t.privacy}</p>{query.isPending?<><State title={message} body={t.privacy} kind="loading"/><RowSkeleton/></>:<State body={t.retryBody} title={message} kind={query.isError?'error':'empty'}>{(query.isError||showFacts)&&<Button size="sm" onClick={()=>void query.refetch()}>{t.retry}</Button>}</State>}</Card>;
}

export function BuyerAuctionView({locale,listingId}:{locale:'en'|'ar';listingId:string}) {
  const t=locale==='ar'?ar:en;
  return <PageFrame>
    <PageHeader title={t.auctionBidding} lead={t.privacy}
      actions={<ButtonLink size="sm" variant="ghost" href={`/${locale}/buyer`}>{t.backToBuying}</ButtonLink>}/>
    <BuyerAuctionSlot locale={locale} resourceId={listingId}/>
  </PageFrame>;
}

const historyRead=definePageRead({
  key:(auctionId:string,revision:number,after:number)=>['auction-public-history',auctionId,revision,after],
  fresh:1000,warm:'safe',
  ask:(signal,auctionId:string,_revision:number,after:number)=>request<BidHistory>(
    `/api/web/v1/auction/v1/auctions/${encodeURIComponent(auctionId)}/history?limit=50&after_sequence=${after}`,{signal}),
});

export function PublicAuctionFacts({auction,locale}:{auction:AuctionSnapshot;locale:'en'|'ar'}) {
  const t=locale==='ar'?ar:en;
  const [after,setAfter]=useState(0);
  const history=usePageRead(historyRead(auction.id,auction.revision,after));
  const remaining=Math.max(0,Math.ceil((Date.parse(auction.status==='scheduled'?auction.starts_at:auction.ends_at)-Date.parse(auction.server_time))/1000));
  const rows=history.data?.snapshot.id===auction.id&&history.data.snapshot.revision===auction.revision?history.data:undefined;
  return <section aria-label={t.auctionBidding}>
    <p>{t[auction.status]}</p>
    <dl><div><dt>{t.currentPrice}</dt><dd><bdi>{formatMinor(auction.current_minor,'USD',locale)}</bdi></dd></div>
      <div><dt>{t.nextMinimum}</dt><dd><bdi>{formatMinor(auction.next_minimum_minor,'USD',locale)}</bdi></dd></div>
      <div><dt>{t.countdown}</dt><dd>{Number.isFinite(remaining)?`${formatNumber(remaining,locale)} ${t.seconds}`:t.missingDate}</dd></div></dl>
    <h3>{t.history}</h3>
    {history.isPending?<State kind="loading" title={t.loading} body={t.history}/>:
      history.isError||!rows?<State kind="error" title={t.historyUnavailable} body={t.retryBody}><Button onClick={()=>void history.refetch()}>{t.retry}</Button></State>:
      <><ol>{rows.items.map(row=><li key={row.sequence}><bdi>{row.bidder}</bdi> · <bdi>{formatMinor(row.amount_minor,'USD',locale)}</bdi></li>)}</ol>
        {!rows.items.length&&<p>{t.noBids}</p>}
        {after>0&&<Button variant="outline" onClick={()=>setAfter(0)}>{t.firstPage}</Button>}
        {rows.has_more&&<Button onClick={()=>setAfter(rows.next_sequence)}>{t.moreHistory}</Button>}</>}
  </section>;
}
