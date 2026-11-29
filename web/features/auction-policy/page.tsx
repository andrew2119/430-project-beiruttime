'use client';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { AnimatedList, Button, ButtonLink, Card, RowSkeleton, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { readRecentLots, takesBids, type Auction } from '@/features/auction-management/api';
import PrebidSlot, { EarlierPurchases, WatchName } from './prebid-slot';
import en from './en.json';
import ar from './ar.json';

type Copy=typeof en;
type Locale='en'|'ar';
/** Open to bids now: the auction service says it is running and is accepting bids. */
export const isOpen=(lot:Auction)=>lot.status==='live'&&takesBids(lot);

export default function PolicyPage({listingId}:{listingId?:string}={}){const locale=useLocale();const t=locale==='ar'?ar:en;
  // One header action: Help's auction article above the explainer, or the way back from one auction's purchase.
  const action=listingId?{href:`/${locale}/auction-policy`,label:t.back}:{href:`/${locale}/help#help-auction`,label:t.helpLink};
  return <PageFrame><PageHeader title={t.title} count={listingId?t.outcomeDescription:t.description} actions={<ButtonLink raised variant="outline" href={action.href}>{action.label}</ButtonLink>}/>
    <PageBody>{listingId?<PrebidSlot resourceId={listingId} locale={locale} standalone/>:<PolicyList locale={locale} t={t}/>}</PageBody></PageFrame>;
}
/**
 * The most recent auctions, as many as the list serves, for the open list and for the buyer's earlier purchases.
 * They are read again while the page is open, so an auction that ends or is held leaves the open list.
 */
function PolicyList({locale,t}:{locale:Locale;t:Copy}){
  const lots=useQuery({queryKey:['policy-auctions'],queryFn:({signal})=>readRecentLots(signal),retry:false,refetchInterval:10000});
  return <><HowAuctionsWork t={t}/><OpenAuctions lots={lots} locale={locale} t={t}/><EarlierPurchases lots={lots.data?.items??[]} locale={locale}/></>;
}
/** What an auction is, said once for every auction; the header's action opens the full article in Help. */
export function HowAuctionsWork({t}:{t:Copy}){
  return <Card className="auction-policy-panel"><h2 className="bt-card-title">{t.howTitle}</h2>
    <p className="bt-text">{t.howBid}</p><p className="bt-text">{t.howReserve}</p><p className="bt-text">{t.howEnd}</p><p className="bt-text">{t.howWin}</p>
    <p className="bt-description">{t.excluded}</p>
  </Card>;
}
function OpenAuctions({lots,locale,t}:{lots:UseQueryResult<{items:Auction[];full:boolean}>;locale:Locale;t:Copy}){
  const open=lots.data?.items.filter(isOpen)??[];
  // A full page may leave older auctions out, so it never claims that none is open.
  const empty=lots.data?.full?{title:t.emptyNotFound,body:t.emptyPartialBody}:{title:t.empty,body:t.emptyBody};
  return <section className="auction-policy-item" aria-labelledby="open-auctions"><h2 id="open-auctions" className="bt-heading">{t.openTitle}</h2>
    {lots.isPending?<Card><RowSkeleton/><p role="status" className="bt-description">{t.listLoading}</p></Card>
      :lots.isError?<State kind="error" headingLevel={3} title={t.openTitle} body={t.listUnavailable}><Button raised onClick={()=>void lots.refetch()}>{t.retry}</Button></State>
      :!open.length?<State headingLevel={3} title={empty.title} body={empty.body}><ButtonLink raised variant="outline" href={`/${locale}/watches`}>{t.browse}</ButtonLink></State>
      :<AnimatedList scopeKey="open-auctions" grid items={open} getKey={lot=>lot.id}>{lot=><OpenAuction lot={lot} locale={locale} t={t}/>}</AnimatedList>}
  </section>;
}
/** One open auction: the watch, when bidding ends and whether a reserve is set. */
export function OpenAuction({lot,locale,t}:{lot:Auction;locale:Locale;t:Copy}){
  const ends=new Intl.DateTimeFormat(locale,{timeZone:'Asia/Beirut',dateStyle:'medium',timeStyle:'short'}).format(new Date(lot.ends_at));
  return <Card className="auction-policy-panel"><h3 className="bt-card-title"><WatchName listingId={lot.listing_id} t={t}/></h3>
    <dl><div><dt>{t.ends}</dt><dd><time dateTime={lot.ends_at}>{ends}</time></dd></div><div><dt>{t.reserveLabel}</dt><dd>{lot.reserve_set?t.reserveYes:t.reserveNo}</dd></div></dl>
    <div className="auction-policy-actions"><ButtonLink raised variant="outline" href={`/${locale}/watches/${encodeURIComponent(lot.listing_id)}`}>{t.public}</ButtonLink></div>
  </Card>;
}
