'use client';
import { useEffect, useRef, useState } from 'react';
import { Card, dateFormatter, formatNumber, GrowingList, NumberFlowStill, StatusChip, StatusWord, Figure, Verbatim } from '@beirut-time/ui/foundation';
import { OwnStanding, useOwnBidderLabel } from '../auction-management/bid-slot';
import { beirutTime, moneyFigure } from '../auction-management/api';
import bidEn from '../auction-management/en.json';
import bidAr from '../auction-management/ar.json';
import { useLocale } from '@/shell/locale-context';
import type { AuctionSnapshot } from '@contracts/contracts-catalog/discovery';
import { auctionRead } from '../discovery/reads';
import { optionsFor } from '@/lib/page-speed/definition';
import { usePageReadScope } from '@/lib/page-speed/provider';
import { exactMoney } from '../discovery/url-state';
import en from '../discovery/en.json';
import ar from '../discovery/ar.json';
import AuctionOutcome from './outcome';
import { countdown, displayedPrice, reconcileSnapshot, secondsRemaining, type ServerClock } from './projection';

type Connection='connecting'|'connected'|'reconnecting'|'offline'|'not_started';
/** The price as plain text until it first changes, then rolling to each new bid; an amount it cannot read stays the exact text. */
function Price({money,locale}:{money:{amount:string;currency:string};locale:'en'|'ar'}) {
  if(!/^\d{1,13}(?:\.\d{1,2})?$/.test(money.amount))return <>{exactMoney(money.amount,money.currency,locale)}</>;
  const [whole,fraction='']=money.amount.split('.');
  const figure=moneyFigure(Number(whole)*100+Number(fraction.padEnd(2,'0')),money.currency);
  return <NumberFlowStill value={figure.value} suffix={figure.suffix} format={figure.format} locale={locale}/>;
}
type Bid=AuctionSnapshot['bids'][number];
/** Says the new price when the top bid changes; the bids already there on arrival are not news. */
function NewBidStatus({top,locale}:{top?:Bid;locale:'en'|'ar'}) {
  const [first]=useState(()=>top?.sequence??0);
  return <p className="sr-only" role="status">{top&&top.sequence>first?(locale==='ar'?bidAr:bidEn).newBidAmount.replace('{amount}',exactMoney(top.amount.amount,top.amount.currency,locale)):''}</p>;
}
/** The auction's one bid history: newest first, Beirut time, with the signed-in buyer's own rows marked.
 * The latest three bids always show; the rest open under them in a fixed-height area with its own
 * scroll, so a busy auction never stretches the card. */
function BidHistory({snapshot,version,locale}:{snapshot:AuctionSnapshot;version:string;locale:'en'|'ar'}) {
  const t=locale==='ar'?ar:en,copy=locale==='ar'?bidAr:bidEn;
  const own=useOwnBidderLabel(snapshot.auction_id,version,snapshot.bids);
  const bids=[...snapshot.bids].sort((a,b)=>b.sequence-a.sequence);
  return <div className="live-auction-history"><h3>{copy.bidHistory}</h3><p className="discovery-help">{copy.historyOrder} {copy.historyNames}</p>
    {!bids.length?<p>{snapshot.history_truncated?copy.historyNone:t.noBids}</p>:<GrowingList label={copy.earlierBids} showAll={copy.showAllBids.replace('{count}',formatNumber(bids.length,locale))} showLatest={copy.showLatestBids}
      entries={bids.map(bid=>({key:String(bid.sequence),content:<div className="live-auction-history-row" data-sequence={bid.sequence}><span><Verbatim>{bid.bidder_label}</Verbatim>{bid.bidder_label===own&&<> <StatusChip hue="blue">{copy.you}</StatusChip></>}</span><strong>{exactMoney(bid.amount.amount,bid.amount.currency,locale)}</strong><time dateTime={bid.accepted_at}>{beirutTime(bid.accepted_at,locale,true)}</time></div>}))}/>}
    {snapshot.history_truncated&&<p className="discovery-help">{copy.historyLatest}</p>}</div>;
}
export default function LiveAuction({listingId}:{listingId:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en,copy=locale==='ar'?bidAr:bidEn;
  const [snapshot,setSnapshot]=useState<AuctionSnapshot|null>(null),[connection,setConnection]=useState<Connection>('connecting'),[clock,setClock]=useState<ServerClock|null>(null),[now,setNow]=useState(0);
  const latest=useRef<AuctionSnapshot|null>(null),scope=usePageReadScope();
  useEffect(()=>{
    // over: the last snapshot said the auction ended or was cancelled, so nothing on it can change and no read follows.
    let disposed=false, over=false, generation=0, failures=0, timer:ReturnType<typeof setTimeout>|undefined;
    // Each read goes through the page's shared auction answer, so the summary line asking the same auction at the same moment shares one request.
    const shared={...optionsFor(scope,auctionRead(listingId)),staleTime:0};
    latest.current=null;
    async function poll(){
      if(disposed)return;
      if(!navigator.onLine){setConnection('offline');return;}
      if(document.hidden){setConnection('reconnecting');return;}
      const mine=++generation,started=performance.now();
      try{
        const result=await scope.client.fetchQuery(shared);
        if(disposed||mine!==generation)return;
        if(result.state==='not_started'){latest.current=null;setSnapshot(null);setClock(null);setConnection('not_started');failures=0;}
        else if(result.state!=='available'||!result.snapshot)throw new Error('unavailable');
        else {
          const next=reconcileSnapshot(latest.current,result.snapshot);
          if(!next||next.listing_id!==listingId)throw new Error('resync');
          const receivedAt=performance.now();latest.current=next;
          setSnapshot(next);setClock({serverMs:Date.parse(next.server_time),receivedAt,roundTripMs:receivedAt-started});setNow(receivedAt);setConnection('connected');failures=0;
          over=next.status==='ended'||next.status==='cancelled';
        }
      }catch{
        if(disposed||mine!==generation)return;
        failures++;setConnection(navigator.onLine?'reconnecting':'offline');
      }finally{
        if(!disposed&&!over&&mine===generation)timer=setTimeout(()=>void poll(),failures?Math.min(8000,1000*2**Math.min(failures-1,3)):Math.max(50,1000-(performance.now()-started)));
      }
    }
    function resume(){if(over)return;generation++;clearTimeout(timer);if(!disposed){setConnection(navigator.onLine?'connecting':'offline');void poll();}}
    const ticker=setInterval(()=>setNow(performance.now()),1000);
    window.addEventListener('online',resume);window.addEventListener('offline',resume);document.addEventListener('visibilitychange',resume);void poll();
    return ()=>{disposed=true;generation++;clearTimeout(timer);clearInterval(ticker);window.removeEventListener('online',resume);window.removeEventListener('offline',resume);document.removeEventListener('visibilitychange',resume);};
  },[listingId,scope]);
  const fresh=connection==='connected',remaining=snapshot&&clock?secondsRemaining(snapshot.ends_at,clock,now):null,price=snapshot?displayedPrice(snapshot):null;
  const closed=snapshot?.status==='ended'||snapshot?.status==='cancelled';
  const status=connection==='connected'?closed?t[snapshot!.status]:copy.liveStatus:connection==='connecting'?t.connecting:connection==='offline'?t.offline:connection==='not_started'?t.notStarted:t.reconnecting;
  return <Card as="section" className="live-auction" aria-labelledby="live-auction-title">
    <div className="live-auction-heading"><h2 id="live-auction-title">{closed?t.auctionTitle:t.live}</h2><p role="status" className="discovery-help">{status}</p></div>
    {!fresh&&connection!=='not_started'&&<p className="notice">{t.auctionUnavailable}</p>}
    {snapshot&&<>
      {snapshot.status==='ended'&&<AuctionOutcome key={snapshot.auction_id} auctionId={snapshot.auction_id}/>}
      <div className="live-auction-stats"><div><p>{price?.opening?t.openingPrice:snapshot.status==='ended'?t.finalPrice:t.currentPrice}{!fresh?' · —':''}</p><strong>{fresh&&price?<Price money={price.money} locale={locale}/>:'—'}</strong></div><div><p>{t.remaining}</p><strong><Figure>{fresh&&remaining!==null?countdown(remaining,locale):'—'}</Figure></strong></div><StatusWord hue={snapshot.status==='open'?'green':snapshot.status==='scheduled'?'blue':'neutral'}>{t[snapshot.status]}</StatusWord></div>
      {fresh&&<p className="discovery-help">{t.endsAt}: <time dateTime={snapshot.ends_at}>{dateFormatter(locale,{dateStyle:'medium',timeStyle:'short'}).format(new Date(snapshot.ends_at))}</time></p>}
      {fresh&&snapshot.status==='scheduled'&&snapshot.starts_at&&<p className="discovery-help">{t.startsAt}: <time dateTime={snapshot.starts_at}>{dateFormatter(locale,{dateStyle:'medium',timeStyle:'short'}).format(new Date(snapshot.starts_at))}</time></p>}
      {fresh&&remaining===0&&snapshot.status==='open'&&<p role="status">{copy.endPassed}</p>}
      <OwnStanding listingId={listingId} auctionId={snapshot.auction_id} version={`${snapshot.revision}:${snapshot.last_sequence}`} open={fresh&&snapshot.status==='open'&&remaining!==0} locale={locale}/>
      <NewBidStatus top={snapshot.bids.reduce<Bid|undefined>((top,bid)=>top&&top.sequence>bid.sequence?top:bid,undefined)} locale={locale}/>
      <BidHistory snapshot={snapshot} version={`${snapshot.revision}:${snapshot.last_sequence}`} locale={locale}/>
    </>}
  </Card>;
}
