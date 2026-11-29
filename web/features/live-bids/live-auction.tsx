'use client';
import { useEffect, useRef, useState } from 'react';
import { AnimatedList, Badge, Card } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import type { AuctionSnapshot } from '@contracts/contracts-catalog/discovery';
import { discoveryApi } from '../discovery/api';
import { exactMoney } from '../discovery/url-state';
import en from '../discovery/en.json';
import ar from '../discovery/ar.json';
import AuctionOutcome from './outcome';
import { countdown, displayedPrice, reconcileSnapshot, secondsRemaining, type ServerClock } from './projection';

type Connection='connecting'|'connected'|'reconnecting'|'offline'|'not_started';
export default function LiveAuction({listingId}:{listingId:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const [snapshot,setSnapshot]=useState<AuctionSnapshot|null>(null),[connection,setConnection]=useState<Connection>('connecting'),[clock,setClock]=useState<ServerClock|null>(null),[now,setNow]=useState(0);
  const latest=useRef<AuctionSnapshot|null>(null);
  useEffect(()=>{
    let disposed=false, generation=0, failures=0, timer:ReturnType<typeof setTimeout>|undefined, controller:AbortController|undefined;
    latest.current=null;
    async function poll(){
      if(disposed)return;
      if(!navigator.onLine){setConnection('offline');return;}
      if(document.hidden){setConnection('reconnecting');return;}
      const mine=++generation,started=performance.now();controller=new AbortController();
      try{
        const result=await discoveryApi.auction(listingId,controller.signal);
        if(disposed||mine!==generation)return;
        if(result.state==='not_started'){latest.current=null;setSnapshot(null);setClock(null);setConnection('not_started');failures=0;}
        else if(result.state!=='available'||!result.snapshot)throw new Error('unavailable');
        else {
          const next=reconcileSnapshot(latest.current,result.snapshot);
          if(!next||next.listing_id!==listingId)throw new Error('resync');
          const receivedAt=performance.now();latest.current=next;
          setSnapshot(next);setClock({serverMs:Date.parse(next.server_time),receivedAt,roundTripMs:receivedAt-started});setNow(receivedAt);setConnection('connected');failures=0;
        }
      }catch{
        if(disposed||mine!==generation)return;
        failures++;setConnection(navigator.onLine?'reconnecting':'offline');
      }finally{
        if(!disposed&&mine===generation)timer=setTimeout(()=>void poll(),failures?Math.min(8000,1000*2**Math.min(failures-1,3)):Math.max(50,1000-(performance.now()-started)));
      }
    }
    function resume(){generation++;clearTimeout(timer);controller?.abort();if(!disposed){setConnection(navigator.onLine?'connecting':'offline');void poll();}}
    const ticker=setInterval(()=>setNow(performance.now()),1000);
    window.addEventListener('online',resume);window.addEventListener('offline',resume);document.addEventListener('visibilitychange',resume);void poll();
    return ()=>{disposed=true;generation++;clearTimeout(timer);clearInterval(ticker);controller?.abort();window.removeEventListener('online',resume);window.removeEventListener('offline',resume);document.removeEventListener('visibilitychange',resume);};
  },[listingId]);
  const fresh=connection==='connected',remaining=snapshot&&clock?secondsRemaining(snapshot.ends_at,clock,now):null,price=snapshot?displayedPrice(snapshot):null;
  const closed=snapshot?.status==='ended'||snapshot?.status==='cancelled';
  const status=connection==='connected'?closed?t[snapshot!.status]:t.liveNow:connection==='connecting'?t.connecting:connection==='offline'?t.offline:connection==='not_started'?t.notStarted:t.reconnecting;
  return <section className="live-auction-section" aria-labelledby="live-auction-title" data-connection={connection}><Card className="live-auction">
    <div className="live-auction-heading"><h2 id="live-auction-title" className="discovery-section-title">{closed?t.auctionTitle:t.live}</h2><p role="status" className="discovery-help">{status}</p></div>
    {!fresh&&connection!=='not_started'&&<p className="notice">{t.auctionUnavailable}</p>}
    {snapshot&&<>
      {snapshot.status==='ended'&&<AuctionOutcome key={snapshot.auction_id} auctionId={snapshot.auction_id}/>}
      <div className="live-auction-stats"><div><p>{price?.opening?t.openingPrice:snapshot.status==='ended'?t.finalPrice:t.currentPrice}{!fresh?' · —':''}</p><strong>{fresh&&price?exactMoney(price.money.amount,price.money.currency,locale):'—'}</strong></div><div><p>{t.remaining}</p><strong><bdi>{fresh&&remaining!==null?countdown(remaining):'—'}</bdi></strong></div><Badge tone={snapshot.status==='open'?'success':'neutral'}>{t[snapshot.status]}</Badge></div>
      {fresh&&<p className="discovery-help">{t.endsAt}: <time dateTime={snapshot.ends_at}>{new Intl.DateTimeFormat(locale,{timeZone:'Asia/Beirut',dateStyle:'medium',timeStyle:'short'}).format(new Date(snapshot.ends_at))}</time></p>}
      {fresh&&snapshot.status==='scheduled'&&snapshot.starts_at&&<p className="discovery-help">{t.startsAt}: <time dateTime={snapshot.starts_at}>{new Intl.DateTimeFormat(locale,{timeZone:'Asia/Beirut',dateStyle:'medium',timeStyle:'short'}).format(new Date(snapshot.starts_at))}</time></p>}
      {fresh&&remaining===0&&snapshot.status==='open'&&<p role="status">{t.elapsed}</p>}
      <p className="sr-only" role="status" key={snapshot.last_sequence}>{t.newBid} {snapshot.last_sequence}</p>
      <div className="live-auction-history"><h3>{t.history}</h3><p className="discovery-help">{t.masked}</p>{!snapshot.bids.length?<p>{snapshot.history_truncated?t.emptyHistoryWindow:t.noBids}</p>:<AnimatedList scopeKey={listingId} className="live-auction-history-list" items={[...snapshot.bids].sort((a,b)=>b.sequence-a.sequence)} getKey={bid=>bid.sequence} enters={(_bid,shownBefore)=>!shownBefore}>{bid=><div className="live-auction-history-row"><span><bdi>#{bid.sequence} · {bid.bidder_label}</bdi></span><strong>{exactMoney(bid.amount.amount,bid.amount.currency,locale)}</strong><time dateTime={bid.accepted_at}>{new Intl.DateTimeFormat(locale==='ar'?'ar-LB':'en-GB',{timeZone:'Asia/Beirut',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date(bid.accepted_at))}</time></div>}</AnimatedList>}{snapshot.history_truncated&&<p className="discovery-help">{t.latestHistory}</p>}</div>
    </>}
  </Card></section>;
}
