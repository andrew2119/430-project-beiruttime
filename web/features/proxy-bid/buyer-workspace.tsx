'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Gavel, LockKeyhole, ShoppingBag, Trophy } from 'lucide-react';
import { AnimatedList, Button, ButtonLink, Card, CardHead, RowSkeleton, Skeleton, State, StatusChip, formatDateTime, type ChipHue } from '@beirut-time/ui/foundation';
import type { BuyerWorkspace as Workspace } from '@contracts/contracts-comms/buyer-workspace';
import type { AuctionMyBidV1, AuctionMyBidsV1 } from '@contracts/contracts-auction/core/my-bids';
import { ApiError } from '@/lib/api/client';
import { discoveryApi } from '@/features/discovery/api';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { authenticatedRequest,refreshSession,signInHref,useBuyerSession } from './session';
import { formatMinor } from './money';
import en from './en.json';
import ar from './ar.json';

type Copy=typeof en;
type CloseResult={status:string;won:boolean;order_id:string|null};
/** A null result is one that could not be read; the other rows still show. */
type Finished={bid:AuctionMyBidV1;result:CloseResult|null};
const auction='/api/web/v1/auction/v1';
/** The buyer's ended auctions, newest end first, each with what it means for them. */
async function readResults(access:string,signal:AbortSignal):Promise<{items:Finished[];more:boolean}> {
  const ended:AuctionMyBidV1[]=[];
  let cursor:string|null='';
  // Running auctions share this list, so ended ones can start on a later page.
  for(let page=0;cursor!==null&&page<5;page++) {
    const mine:AuctionMyBidsV1=await authenticatedRequest<AuctionMyBidsV1>(`${auction}/my-bids?limit=100${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`,{signal,accessFingerprint:access});
    ended.push(...mine.items.filter(bid=>bid.status==='ended'));
    cursor=mine.next_cursor??null;
  }
  const read=async(bid:AuctionMyBidV1):Promise<Finished>=>{
    try {
      return {bid,result:await authenticatedRequest<CloseResult>(`${auction}/auctions/${encodeURIComponent(bid.auction_id)}/my-fixed-end-result`,{signal,accessFingerprint:access})};
    } catch(error) {
      // A refused account sees nothing; any other failure stays with its own row.
      if(signal.aborted||error instanceof ApiError&&[401,403].includes(error.status)) throw error;
      return {bid,result:null};
    }
  };
  // A few at a time, so a long history does not crowd out its own reads.
  const items:Finished[]=[];
  for(let from=0;from<ended.length;from+=6) items.push(...await Promise.all(ended.slice(from,from+6).map(read)));
  return {items,more:cursor!==null};
}
/** What one ended auction means for this buyer. A win or a loss is only said once the result is settled. */
export function resultState({won,status,order_id}:CloseResult):{text:keyof Copy;hue:ChipHue;order:string|null} {
  if(status==='no_sale') return {text:'resultNoSale',hue:'neutral',order:null};
  if(status!=='closed') return {text:'resultPending',hue:'neutral',order:null};
  if(!won) return {text:'resultLost',hue:'neutral',order:null};
  return {text:order_id?'resultWon':'resultWonPending',hue:'green',order:order_id};
}
/** The watch's public name, linked to its page where the row has no other way there. */
function WatchName({listingId,locale,linked=true}:{listingId:string;locale:'en'|'ar';linked?:boolean}) {
  const t=locale==='ar'?ar:en;
  const watch=useQuery({queryKey:['discovery','public','watch',listingId],queryFn:({signal})=>discoveryApi.detail(listingId,signal),retry:false});
  const name=watch.data?<bdi>{watch.data.title}</bdi>:watch.isError?(linked?t.viewWatch:t.watchUnavailable):<><Skeleton size="title"/><span className="bt-sr-only">{t.watchLoading}</span></>;
  return <h3 className="buyer-watch">{linked?<Link href={`/${locale}/watches/${encodeURIComponent(listingId)}`}>{name}</Link>:name}</h3>;
}
function Waiting({label}:{label:string}) {
  return <div role="status" aria-label={label}><RowSkeleton media="none"/><span className="bt-sr-only">{label}</span></div>;
}

export default function BuyerWorkspace() {
  const locale=useLocale(), t=locale==='ar'?ar:en;
  const session=useBuyerSession();
  const permitted=Boolean(session.state==='authenticated'&&session.signedIn&&session.fingerprint&&!session.organizationId&&session.roles.includes('buyer'));
  const query=useQuery({queryKey:['L06','buyer-workspace',session.fingerprint], enabled:permitted,
    queryFn:({signal})=>authenticatedRequest<Workspace>('/api/web/v1/communications/v1/buyer-workspace',{signal,accessFingerprint:session.fingerprint!}),refetchInterval:15000});
  const results=useQuery({queryKey:['L06','buyer-results',session.fingerprint],enabled:permitted,retry:false,
    queryFn:({signal})=>readResults(session.fingerprint!,signal),refetchInterval:30000});
  const date=(instant:string)=><time dateTime={instant}>{formatDateTime(instant,locale)}</time>;
  const money=(minor:number,currency:'USD'|'LBP')=><bdi dir="ltr">{formatMinor(minor,currency,locale)}</bdi>;
  // Read only the current access partition; no prior-owner placeholderData.
  const data=permitted?query.data:undefined;
  const finished=permitted?results.data:undefined;
  const failed=(retry:()=>unknown)=><State headingLevel={3} title={t.unavailable} kind="error"><Button raised onClick={()=>void retry()}>{t.retry}</Button></State>;
  return <PageFrame><PageHeader title={t.workspace} count={t.intro}
      actions={permitted?<Button raised variant="outline" busy={query.isFetching} onClick={()=>{void query.refetch();void results.refetch();}}>{t.refresh}</Button>:undefined}/><PageBody>
    <div className="buyer-workspace">
    {session.state==='restoring'?<Card><Waiting label={t.loading}/></Card>:session.state==='unavailable'?<State title={t.unavailable} kind="error"><Button raised onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State>:!permitted?<State title={session.signedIn?t.accessDenied:t.signIn} body={t.signInBody} kind="locked" icon={LockKeyhole}>{!session.signedIn&&<ButtonLink raised href={signInHref('/buyer',locale)}>{t.account}</ButtonLink>}</State>:
      <div className="buyer-columns">
        {query.isPending?<Card className="buyer-wide"><Waiting label={t.loading}/></Card>:
        query.isError||!data?<Card className="buyer-wide">{failed(()=>query.refetch())}</Card>:<>
        <Card as="section" aria-label={t.activeBids}><CardHead title={t.activeBids} icon={Gavel}/>
          {data.bids.state==='unavailable'?failed(()=>query.refetch()):
            <AnimatedList scopeKey={session.fingerprint!} className="buyer-activity" items={data.bids.items} getKey={bid=>bid.auction_id} empty={<State headingLevel={3} title={t.emptyBids} icon={Gavel}/>}>
              {bid=><article className="buyer-activity-row">
                <div className="buyer-item-head"><StatusChip hue={bid.status==='leading'?'green':bid.status==='outbid'?'orange':'neutral'}>{t[bid.status]}</StatusChip>{bid.is_demo&&<StatusChip>{t.demo}</StatusChip>}</div>
                <WatchName listingId={bid.listing_id} locale={locale} linked={false}/>
                <dl><div><dt>{t.currentPrice}</dt><dd>{money(bid.current_price_minor,bid.currency)}</dd></div>
                  <div><dt>{t.ends}</dt><dd>{date(bid.ends_at)}</dd></div></dl>
                <div className="proxy-actions"><ButtonLink raised href={`/${locale}/watches/${encodeURIComponent(bid.listing_id)}`}>{t.viewAuction}</ButtonLink>
                  <ButtonLink raised variant="outline" href={`/${locale}/buyer/auctions/${encodeURIComponent(bid.listing_id)}`}>{t.privateMaximum}</ButtonLink></div>
              </article>}
            </AnimatedList>}
          {data.bids.next_cursor&&<p className="buyer-note">{t.more}</p>}
        </Card>
        <Card as="section" aria-label={t.reservations}><CardHead title={t.reservations} icon={ShoppingBag}/>
          {data.reservations.state==='unavailable'?failed(()=>query.refetch()):
            <AnimatedList scopeKey={session.fingerprint!} className="buyer-activity" items={data.reservations.items} getKey={reservation=>reservation.reservation_id} empty={<State headingLevel={3} title={t.emptyReservations} icon={ShoppingBag}/>}>
              {reservation=><article className="buyer-activity-row">
                <div className="buyer-item-head"><StatusChip hue="orange">{t[reservation.state]}</StatusChip>{reservation.is_demo&&<StatusChip>{t.demo}</StatusChip>}</div>
                <WatchName listingId={reservation.listing_id} locale={locale}/>
                <p>{reservation.total_minor===null?t.unknownTotal:money(reservation.total_minor,reservation.currency)}</p>
                <p className="buyer-note">{reservation.expires_at?<>{t.expires} {date(reservation.expires_at)}</>:t.unknownExpiry}</p>
                <div className="proxy-actions"><ButtonLink raised variant="outline" href={`/${locale}/checkout/${encodeURIComponent(reservation.reservation_id)}`}>{t.reviewReservation}</ButtonLink></div>
                <p className="buyer-note">{t.paymentUnavailable}</p>
              </article>}
            </AnimatedList>}
          {data.reservations.next_cursor&&<p className="buyer-note">{t.more}</p>}
          <p className="buyer-note">{t.pendingNotice}</p>
          <div className="proxy-actions proxy-actions-after-note"><ButtonLink raised variant="outline" href={`/${locale}/checkout`}>{t.reviewRequests}</ButtonLink></div>
        </Card></>}
        <Card as="section" className="buyer-wide" aria-label={t.results}><CardHead title={t.results} icon={Trophy}/>
          {results.isError?failed(()=>results.refetch()):!finished?<Waiting label={t.loadingResults}/>:
            <AnimatedList scopeKey={session.fingerprint!} className="buyer-activity" items={finished.items} getKey={item=>item.bid.auction_id} empty={<State headingLevel={3} title={t.emptyResults} icon={Trophy}/>}>
              {({bid,result})=>{const state=result?resultState(result):{text:'resultUnread' as const,hue:'neutral' as const,order:null};return <article className="buyer-activity-row">
                <div className="buyer-item-head"><StatusChip hue={state.hue}>{t[state.text]}</StatusChip></div>
                <WatchName listingId={bid.listing_id} locale={locale}/>
                <dl><div><dt>{t.finalPrice}</dt><dd>{money(bid.current_price_minor,bid.currency)}</dd></div>
                  <div><dt>{t.ended}</dt><dd>{date(bid.ends_at)}</dd></div></dl>
                {!result&&<div className="proxy-actions"><Button raised variant="outline" onClick={()=>void results.refetch()}>{t.retry}</Button></div>}
                {state.order&&<div className="proxy-actions"><ButtonLink raised href={`/${locale}/checkout/${encodeURIComponent(state.order)}`}>{t.payWon}</ButtonLink></div>}
              </article>;}}
            </AnimatedList>}
          {finished?.more&&<p className="buyer-note">{t.more}</p>}
        </Card>
      </div>}
      <div className="proxy-actions"><ButtonLink raised variant="outline" href={`/${locale}/watches`}>{t.browse}</ButtonLink></div>
    </div>
  </PageBody></PageFrame>;
}
