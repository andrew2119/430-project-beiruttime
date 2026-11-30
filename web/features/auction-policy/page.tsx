'use client';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { AnimatedList, Button, ButtonLink, Card, CardHead, RowSkeleton, State, StatusBadge } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { readRecentLots, takesBids, type Auction } from '@/features/auction-management/api';
import PrebidSlot, { useEarlierPurchases, WatchName } from './prebid-slot';
import en from './en.json';
import ar from './ar.json';

type Copy=typeof en;
type Locale='en'|'ar';
type Lots=UseQueryResult<{items:Auction[];full:boolean}>;
type Purchases=ReturnType<typeof useEarlierPurchases>;
/** Open to bids now: the auction service says it is running and is accepting bids. */
export const isOpen=(lot:Auction)=>lot.status==='live'&&takesBids(lot);

export default function PolicyPage({listingId}:{listingId?:string}={}){const locale=useLocale();const t=locale==='ar'?ar:en;
  // One header action: Help's auction article above the explainer, or the way back from one auction's purchase.
  const action=listingId?{href:`/${locale}/auction-policy`,label:t.back}:{href:`/${locale}/help#help-auction`,label:t.helpLink};
  return <PageFrame><PageHeader title={t.title} count={listingId?t.outcomeDescription:t.description} actions={<ButtonLink raised variant="outline" href={action.href}>{action.label}</ButtonLink>}/>
    <PageBody>{listingId?<PrebidSlot resourceId={listingId} locale={locale} standalone/>:<PolicyList locale={locale} t={t}/>}</PageBody></PageFrame>;
}
/**
 * The shared rules once, then the most recent auctions, as many as the list serves.
 * They are read again while the page is open, so an auction that ends or is held leaves the open list.
 */
function PolicyList({locale,t}:{locale:Locale;t:Copy}){
  const lots=useQuery({queryKey:['policy-auctions'],queryFn:({signal})=>readRecentLots(signal),retry:false,refetchInterval:10000});
  const purchases=useEarlierPurchases(lots.data?.items??[]);
  return <><HowAuctionsWork t={t}/><OpenAuctions lots={lots} purchases={purchases} locale={locale} t={t}/><EarlierAuctions lots={lots.data?.items??[]} purchases={purchases} locale={locale} t={t}/></>;
}
/** What holds for every auction, said once; the header's action opens the full article in Help. */
export function HowAuctionsWork({t}:{t:Copy}){
  const rules=[[t.howBidTitle,t.howBid],[t.howReserveTitle,t.howReserve],[t.howEndTitle,t.howEnd],[t.howWinTitle,t.howWin]];
  return <Card className="auction-policy-panel auction-policy-how"><h2 className="bt-heading">{t.howTitle}</h2>
    <dl className="bt-row-grid">{rules.map(([title,body])=><div key={title}><dt className="bt-card-title">{title}</dt><dd className="bt-text">{body}</dd></div>)}</dl>
    <p className="bt-description">{t.excluded}</p>
  </Card>;
}
function OpenAuctions({lots,purchases,locale,t}:{lots:Lots;purchases:Purchases;locale:Locale;t:Copy}){
  const open=lots.data?.items.filter(isOpen)??[];
  // A full page may leave older auctions out, so it never claims that none is open.
  const empty=lots.data?.full?{title:t.emptyNotFound,body:t.emptyPartialBody}:{title:t.empty,body:t.emptyBody};
  return <section className="auction-policy-item" aria-labelledby="open-auctions"><h2 id="open-auctions" className="bt-heading">{t.openTitle}</h2>
    {lots.isPending?<Card><RowSkeleton/><p role="status" className="bt-description">{t.listLoading}</p></Card>
      :lots.isError?<State kind="error" headingLevel={3} title={t.openTitle} body={t.listUnavailable}><Button raised onClick={()=>void lots.refetch()}>{t.retry}</Button></State>
      :!open.length?<State headingLevel={3} title={empty.title} body={empty.body}><ButtonLink raised variant="outline" href={`/${locale}/watches`}>{t.browse}</ButtonLink></State>
      :<AnimatedList scopeKey="open-auctions" grid items={open} getKey={lot=>lot.id}>{lot=><AuctionCard lot={lot} bought={purchases.bought.has(lot.id)} locale={locale} t={t}/>}</AnimatedList>}
  </section>;
}
/**
 * The buyer's earlier purchases on auctions that are no longer open, each in its auction's own card.
 * A failed check says so and retries, and the purchases already found stay listed.
 * Nothing shows when every check answered none.
 */
function EarlierAuctions({lots,purchases,locale,t}:{lots:readonly Auction[];purchases:Purchases;locale:Locale;t:Copy}){
  const shut=lots.filter(lot=>!isOpen(lot)&&purchases.bought.has(lot.id));
  if(!purchases.failed&&!shut.length)return null;
  if(!purchases.bought.size)return <State kind="error" title={t.earlierTitle} body={t.earlierUnavailable}><Button raised onClick={purchases.retry}>{t.retry}</Button></State>;
  return <section className="auction-policy-item" aria-labelledby="earlier-auctions"><h2 id="earlier-auctions" className="bt-heading">{t.earlierTitle}</h2><p className="bt-description">{t.earlierBody}</p>
    {shut.length>0&&<AnimatedList scopeKey={purchases.owner??''} grid items={shut} getKey={lot=>lot.id}>{lot=><AuctionCard lot={lot} bought locale={locale} t={t}/>}</AnimatedList>}
    {purchases.failed&&<div className="auction-policy-actions"><p role="status" className="bt-description">{t.earlierPartial}</p><Button raised variant="outline" size="sm" onClick={purchases.retry}>{t.retry}</Button></div>}
  </section>;
}
/** One auction: only what differs from the shared rules, with its own ways on. */
export function AuctionCard({lot,bought,locale,t}:{lot:Auction;bought:boolean;locale:Locale;t:Copy}){
  const ends=new Intl.DateTimeFormat(locale,{timeZone:'Asia/Beirut',dateStyle:'medium',timeStyle:'short'}).format(new Date(lot.ends_at));
  // The auction service fixes an auction's rules at its first bid, or once it stops taking bids.
  const fixed=lot.accepted_sequence>0||!takesBids(lot);
  return <Card className="auction-policy-panel auction-policy-card"><CardHead headingLevel={3} title={<WatchName listingId={lot.listing_id} t={t}/>}/>
    {fixed&&<p><StatusBadge>{t.frozen}</StatusBadge></p>}
    <dl><div><dt>{lot.status==='ended'?t.endedAt:t.ends}</dt><dd><time dateTime={lot.ends_at}>{ends}</time></dd></div><div><dt>{t.reserveLabel}</dt><dd>{lot.reserve_set?t.reserveYes:t.reserveNo}</dd></div></dl>
    <div className="auction-policy-actions"><ButtonLink raised href={`/${locale}/watches/${encodeURIComponent(lot.listing_id)}`}>{t.public}</ButtonLink>
      {bought&&<ButtonLink raised variant="outline" href={`/${locale}/auction-policy?listing_id=${encodeURIComponent(lot.listing_id)}`}>{t.purchaseStatus}</ButtonLink>}</div>
  </Card>;
}
