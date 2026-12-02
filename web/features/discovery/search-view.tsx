'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { WifiOff } from 'lucide-react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { usePageRead } from '@/lib/page-speed/read';
import { optionsFor } from '@/lib/page-speed/definition';
import { usePageReadScope } from '@/lib/page-speed/provider';
import { AnimatedList, Badge, Button, ButtonLink, Card, Checkbox, Fold, Input, ScrollRegion, Select, Sheet, SheetCloseX, SheetHeader, SheetHeading, SheetContent, SheetTitle, Skeleton, State, copyText, toast, type SelectMessages, Figure, Verbatim, formatNumber } from '@beirut-time/ui/foundation';
import type { AuctionRead, WatchSummary } from '@contracts/contracts-catalog/discovery';
import type { BuyerWorkspace } from '@contracts/contracts-comms/buyer-workspace';
import { PageHeader, PageLayout } from '@/shell/page-header';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { hasRoute } from '@/registry-loader';
import { useBuyerSession } from '@/features/proxy-bid/session';
import { formatMinor } from '@/features/proxy-bid/money';
import { BusinessNote } from '@/shell/business-name';
import { pressLook } from '@/lib/press-look';
import { auctionRead, buyerWorkspaceRead, searchRead, watchRead } from './reads';
import { auctionLine, beirutTime, boundedValue, cleanedSearch, defaults, exactMoney, fill, readSearch, saleModes, saleStateLabel, searchRangeError, sellerLine, sorts, writeSearch, type SearchState } from './url-state';
import { Comparison, toggleComparison } from './compare';
import { PublicPhoto } from './photo';
import { useSessionState } from '@/features/identity/session';
import { isCareJob } from '@/features/orders/care-job';
import en from './en.json';
import ar from './ar.json';

type Copy = typeof en;
type Locale = 'en'|'ar';
const formId = 'discovery-search';

/** What a guest needs before the first watch: who sells here, what the site
 * does and does not do, and the four steps of buying, each opening its part of Help. */
const GUEST = {
  en:{title:'Who sells here',body:'Private sellers, dealers and brands sell here. Beirut Time does not sell watches itself.',know:'Each watch shows who sells it, its condition and its terms, so you know them before you commit.',how:'How buying works',sell:'Sell your watch',
    steps:[['Find a watch','buyer'],['Reserve it or make an offer','auction'],['Pay','payments'],['Authentication and handover','authentication']] as const},
  ar:{title:'من يبيع هنا',body:'يبيع هنا بائعون أفراد وتجار وعلامات تجارية. بيروت تايم لا تبيع الساعات بنفسها.',know:'تعرض كل ساعة من يبيعها وحالتها وشروطها، لتعرفها قبل أن تلتزم.',how:'كيف يتم الشراء',sell:'بِع ساعتك',
    steps:[['اعثر على ساعة','buyer'],['احجزها أو قدّم عرضاً','auction'],['ادفع','payments'],['التوثيق والتسليم','authentication']] as const},
} as const;
function GuestIntro({locale}:{locale:'en'|'ar'}) {
  const g=GUEST[locale];
  return <Card className="discovery-guest"><div className="discovery-guest-head"><h2 id="discovery-guest">{g.title}</h2><Link className="discovery-text-link" href={`/${locale}/sell`}>{g.sell}</Link></div><p className="discovery-help">{g.body}</p><p className="discovery-help discovery-desktop-only">{g.know}</p>
    <nav aria-labelledby="discovery-how"><h3 id="discovery-how">{g.how}</h3><ol className="discovery-steps">{g.steps.map(([label,section])=><li key={label}><Link className="discovery-text-link" href={`/${locale}/help#help-${section}`}>{label}</Link></li>)}</ol></nav>
  </Card>;
}

/** One clock for every auction line on the page, moving on the half minute. */
const clock = {listeners:new Set<()=>void>(), timer:undefined as ReturnType<typeof setInterval>|undefined};
function subscribeClock(listener:()=>void) {
  clock.listeners.add(listener);
  clock.timer ??= setInterval(()=>clock.listeners.forEach(run=>run()),30000);
  return ()=>{clock.listeners.delete(listener);if(!clock.listeners.size&&clock.timer){clearInterval(clock.timer);clock.timer=undefined;}};
}
const readClock = ()=>Math.floor(Date.now()/30000)*30000;
const serverClock = ()=>0;
const useClock = ()=>useSyncExternalStore(subscribeClock,readClock,serverClock);

export function selectMessages(t:Copy):SelectMessages {
  return {placeholder:t.selectChoose,filter:t.selectFilter,emptyTitle:t.selectEmpty,emptyBody:t.selectEmptyBody,close:t.selectClose,loading:t.loading,errorTitle:t.selectError,errorBody:t.selectErrorBody,retry:t.retry};
}

/** The auction's own line: the live bid and the time left, when it starts, or how it ended.
    Where the live bidding sits on the same page (`bidHref`), an open auction points there instead of quoting a second price and clock. */
export function AuctionSummary({id,onSalePanel=false,bidHref}:{id:string;onSalePanel?:boolean;bidHref?:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en,tick=useClock(),scope=usePageReadScope();
  // An auction that ended or was cancelled cannot change, so its line stops asking again once the held answer says so.
  const held=scope.client.getQueryData<AuctionRead>(optionsFor(scope,auctionRead(id)).queryKey);
  const over=held?.state==='available'&&(held.snapshot.status==='ended'||held.snapshot.status==='cancelled');
  const auction=usePageRead(auctionRead(id),{follow:over?false:'steady'});
  const read=auction.data;
  const skew=read?.state==='available'?Date.parse(read.snapshot.server_time)-auction.dataUpdatedAt:0;
  // A failed refresh withdraws the last figure rather than letting it stand as current.
  // An auction that cannot be asked for until the connection returns says so, instead of a check that never ends.
  const line=auction.isError?t.auctionLineUnavailable:auction.isPending&&auction.fetchStatus==='paused'?t.auctionWaitingConnection:read&&tick?auctionLine(read,tick+(Number.isFinite(skew)?skew:0),locale,t):null;
  const below=Boolean(bidHref&&line!==null&&!auction.isError&&read?.state==='available'&&read.snapshot.status==='open');
  return <p className={onSalePanel?'discovery-sale-line':'discovery-listing-line'} aria-busy={line===null||undefined}>{below?<a className="discovery-text-link" href={bidHref}>{t.auctionLiveBelow}</a>:line??<span className="sr-only">{t.auctionChecking}</span>}</p>;
}

/** Who is selling, read from the watch's own record until the list carries it. */
function SellerSummary({id,t}:{id:string;t:Copy}) {
  const detail=usePageRead(watchRead(id));
  // A seller that cannot be asked for until the connection returns says so, instead of a check that never ends.
  const waiting=detail.isPending&&detail.fetchStatus==='paused';
  return <p className="discovery-listing-seller" aria-busy={(detail.isPending&&!waiting)||undefined}>{detail.data?<>{sellerLine(detail.data.seller,t)}{detail.data.seller.kind!=='private'&&<BusinessNote name={detail.data.seller.display_name}/>}</>:waiting?t.sellerWaitingConnection:detail.isPending?<span className="sr-only">{t.sellerChecking}</span>:null}</p>;
}

type Reservation = BuyerWorkspace['reservations']['items'][number];
/** The signed-in buyer's own holds, from the buyer workspace read. */
function useReservations():Reservation[] {
  const session=useBuyerSession();
  const permitted=Boolean(session.state==='authenticated'&&session.signedIn&&session.fingerprint&&!session.organizationId&&session.roles.includes('buyer'));
  const workspace=usePageRead(permitted&&session.fingerprint?buyerWorkspaceRead(session.fingerprint):null,{follow:'live'});
  const section=permitted?workspace.data?.reservations:undefined;
  // A care job is work on the buyer's own watch, not a watch held for sale, so it is never shown here.
  return section?.state==='available'?section.items.filter(item=>!isCareJob(item.order_kind)):[];
}
function ReservedLink({reservation,locale,t}:{reservation:Reservation;locale:Locale;t:Copy}) {
  return <Link className="discovery-text-link" href={`/${locale}/checkout/${encodeURIComponent(reservation.reservation_id)}`}>{fill(t.reservedByYou,{date:beirutTime(reservation.expires_at,locale)})}</Link>;
}

/** A held watch the results do not show, named from its own record. */
function HeldWatch({reservation,locale,t}:{reservation:Reservation;locale:Locale;t:Copy}) {
  const id=reservation.listing_id;
  const detail=usePageRead(watchRead(id));
  return <div className="discovery-held">
    <p>{detail.data?<Link className="discovery-text-link" href={`/${locale}/watches/${encodeURIComponent(id)}`}>{detail.data.title}</Link>:t.heldWatch} · <Figure>{formatMinor(reservation.total_minor,reservation.currency,locale)}</Figure></p>
    <ReservedLink reservation={reservation} locale={locale} t={t}/>
  </div>;
}

export function GridSkeleton({label}:{label:string}) {
  return <div className="discovery-grid" role="status" aria-label={label}>{Array.from({length:8},(_,i)=><Card className="discovery-listing" key={i}><div className="discovery-listing-media"><Skeleton size="card"/></div><div className="discovery-listing-copy"><Skeleton size="title"/><Skeleton size="text"/><Skeleton size="text"/></div></Card>)}<span className="sr-only">{label}</span></div>;
}

function WatchCard({watch,eager,locale,t,compared,full,toggle,reservation}:{watch:WatchSummary;eager:boolean;locale:Locale;t:Copy;compared:boolean;full:boolean;toggle:()=>void;reservation?:Reservation}) {
  const mode=watch.sale_mode==='auction'?t.auction:watch.sale_mode==='offer'?t.offer:t.fixed;
  return <Card className="discovery-listing">
    <Link className="discovery-listing-link" onPointerDown={pressLook.onPointerDown} onPointerUp={pressLook.onPointerUp} onPointerCancel={pressLook.onPointerCancel} onClickCapture={pressLook.onClickCapture} href={`/${locale}/watches/${encodeURIComponent(watch.id)}`}>
      <div className="discovery-listing-media"><PublicPhoto key={watch.thumbnail?.id??'missing'} photo={watch.thumbnail} fallback={t.noPhoto} eager={eager}/></div>
      <div className="discovery-listing-copy">
        <div className="discovery-listing-meta"><span>{watch.brand}</span><Badge>{mode} · {saleStateLabel(watch.sale_state,t)}</Badge>{watch.demo&&<Badge tone="warning">{t.demo}</Badge>}</div>
        <h3>{watch.title}</h3>
        <p><Verbatim>{watch.model}</Verbatim> · {watch.location}</p>
        <SellerSummary id={watch.id} t={t}/>
        {watch.sale_mode==='auction'?<AuctionSummary id={watch.id}/>:<div><small className="discovery-help">{t.listingPrice}</small><strong className="discovery-listing-price">{watch.price?exactMoney(watch.price.amount,watch.price.currency,locale):t.listingPriceUnstated}</strong></div>}
      </div>
    </Link>
    <div className="discovery-listing-foot">
      {reservation&&<ReservedLink reservation={reservation} locale={locale} t={t}/>}
      <Checkbox label={`${t.compareChoose} · ${watch.title}`} checked={compared} disabled={full&&!compared} onCheckedChange={toggle}/>
    </div>
  </Card>;
}

function FilterFields({draft,edit,t}:{draft:SearchState;edit:(field:keyof SearchState,value:string)=>void;t:Copy}) {
  return <div className="discovery-filter-grid">
    {(['brand','model','location'] as const).map(field=><Input key={field} label={t[field]} name={field} value={draft[field]} onValueChange={value=>edit(field,value)}/>)}
    <Select label={t.currency} value={draft.currency} onValueChange={value=>edit('currency',value)} options={[{value:'USD',label:'USD'}]} messages={selectMessages(t)} searchable={false}/>
    {(['min_price','max_price'] as const).map(field=><Input key={field} label={field==='min_price'?t.min:t.max} name={field} inputMode="decimal" value={draft[field]} onValueChange={value=>edit(field,value)}/>)}
    <p className="discovery-help discovery-full-row">{t.moneyHelp}</p>
  </div>;
}
function SaleFields({draft,edit,t}:{draft:SearchState;edit:(field:keyof SearchState,value:string)=>void;t:Copy}) {
  const modeLabels:Record<typeof saleModes[number],string>={'':t.anyMode,fixed:t.fixed,auction:t.auction,offer:t.offerOnly};
  return <>
    <Select label={t.mode} value={draft.sale_mode} onValueChange={value=>edit('sale_mode',value)} options={saleModes.map(value=>({value,label:modeLabels[value]}))} messages={selectMessages(t)} searchable={false}/>
    <Select label={t.sort} value={draft.sort} onValueChange={value=>edit('sort',value)} options={sorts.map(sort=>({value:sort,label:t[sort]}))} messages={selectMessages(t)} searchable={false}/>
  </>;
}

export default function SearchView() {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const guest=useSessionState()==='signed-out';
  const params=useSearchParams(),router=useRouter(),pathname=usePathname();
  const state=readSearch(params),key=writeSearch(state),invalid=searchRangeError(state);
  const criteriaKey=writeSearch({...state,cursor:''});
  const [draftState,setDraftState]=useState(()=>({key:criteriaKey,value:state}));
  if(draftState.key!==criteriaKey)setDraftState({key:criteriaKey,value:state});
  const draft=draftState.key===criteriaKey?draftState.value:state;
  const edit=(field:keyof SearchState,value:string)=>setDraftState(current=>({...current,value:{...current.value,[field]:boundedValue(field,value)}}));
  const narrowed=(['brand','model','location','min_price','max_price'] as const).filter(field=>state[field]).length;
  const [more,setMore]=useState(narrowed>0);
  const [refine,setRefine]=useState(false);
  const refineButton=useRef<HTMLButtonElement>(null);
  const [comparison,setComparison]=useState<string[]>([]);
  const reservations=useReservations();
  const query=usePageRead(invalid?null:searchRead(state),{back:true});
  const href=(next:SearchState)=>{const search=writeSearch(next);return search?`${pathname}?${search}`:pathname;};
  // A filter the list cannot use is dropped from the address and named once, instead of failing the page.
  const failure=query.error instanceof ApiError?query.error:null;
  const cleanKey=cleanedSearch(params,state,failure?.status===422?failure:null);
  // The notice stays with the search it cleaned, and leaves with the next search.
  const [refusedKey,setRefusedKey]=useState<string|null>(null);
  if(cleanKey!==null&&refusedKey!==cleanKey)setRefusedKey(cleanKey);
  const refused=cleanKey!==null||refusedKey===key;
  const cleanHref=cleanKey===null?'':cleanKey?`${pathname}?${cleanKey}`:pathname;
  useEffect(()=>{if(cleanHref)router.replace(cleanHref,{scroll:false});},[cleanHref,router]);
  // Clearing also drops what was typed but never sent, even when the address does not change.
  const clearDraft=()=>{setDraftState({key:criteriaKey,value:defaults});setRefusedKey(null);};
  async function copySearch(){
    const url=new URL(location.href);url.search=writeSearch(state);url.hash='';
    if(await copyText(url.href))toast.success(t.copyDone,{id:'discovery-copy',description:t.copyDoneBody});
    else toast.error(t.copyFailedTitle,{id:'discovery-copy',description:t.copyFailed});
  }
  const held=new Map(reservations.map(reservation=>[reservation.listing_id,reservation]));
  const results=query.data?.items??[];
  // Wait for the results before naming a held watch as missing from them.
  const unlisted=query.isPending&&!invalid?[]:reservations.filter(reservation=>!results.some(watch=>watch.id===reservation.listing_id));
  return <PageLayout className="discovery-page">
    <form id={formId} role="search" className="discovery-filter" aria-label={t.searchTitle} onSubmit={event=>{event.preventDefault();setRefine(false);setRefusedKey(null);router.push(href({...draft,cursor:''}));}}>
      <PageHeader title={t.title} count={t.intro} lead={<span className="discovery-help">{t.eyebrow}</span>} tools={<div className="discovery-filter-content">
        <div className="discovery-search-row"><Input className="discovery-search" label={t.search} name="q" enterKeyHint="search" value={draft.q} onValueChange={value=>edit('q',value)} placeholder={t.searchPlaceholder}/><Button raised type="submit">{t.apply}</Button></div>
        <div className="discovery-phone-only"><Button raised ref={refineButton} variant="outline" aria-haspopup="dialog" aria-expanded={refine} onClick={()=>setRefine(true)}>{t.filters}</Button></div>
        <div className="discovery-desktop-only"><Fold label={t.moreFilters} open={more} onOpenChange={setMore}><FilterFields draft={draft} edit={edit} t={t}/></Fold></div>
        <div className="discovery-sort-row discovery-desktop-only"><SaleFields draft={draft} edit={edit} t={t}/><Link className="discovery-text-link" href={pathname} onClick={clearDraft}>{t.reset}</Link></div>
      </div>}/>
    </form>
    <Sheet open={refine} onOpenChange={setRefine}><SheetContent form="bottom" onCloseAutoFocus={event=>{event.preventDefault();refineButton.current?.focus({preventScroll:true});}}>
      <SheetHeader><SheetHeading><SheetTitle>{t.filters}</SheetTitle></SheetHeading><SheetCloseX label={t.closeFilters}/></SheetHeader>
      <ScrollRegion label={t.filters} className="bt-surface-body">
      <div className="discovery-refine"><SaleFields draft={draft} edit={edit} t={t}/><FilterFields draft={draft} edit={edit} t={t}/>
        <div className="discovery-refine-actions"><Button raised type="submit" form={formId}>{t.showResults}</Button><Link className="discovery-text-link" href={pathname} onClick={()=>{clearDraft();setRefine(false);}}>{t.reset}</Link></div></div>
      </ScrollRegion>
    </SheetContent></Sheet>
    {guest&&<GuestIntro locale={locale}/>}
    <section aria-labelledby="discovery-results" data-bt-glance="first">
      <div className="discovery-results-head"><h2 id="discovery-results">{t.results}</h2>
        <p className="discovery-help" role="status">{!invalid&&query.data?.total!=null?`${t.total}: ${formatNumber(query.data.total,locale)}`:null}</p>
        <Button raised variant="outline" size="sm" onClick={()=>void copySearch()}>{t.copy}</Button>
      </div>
      {refused&&<p className="notice" role="status">{t.refused}</p>}
      {unlisted.length>0&&<div className="discovery-reserved">{unlisted.map(reservation=><HeldWatch key={reservation.reservation_id} reservation={reservation} locale={locale} t={t}/>)}</div>}
      {invalid||failure?.code==='invalid_range'?<p className="notice" role="alert">{t.rangeError}</p>
        // A list that cannot be asked for until the connection returns says so once, instead of a loading grid that never fills.
        :query.isPending&&query.fetchStatus==='paused'?<State icon={WifiOff} headingLevel={3} title={t.waitingConnection}/>
        :query.isPending||(cleanKey!==null&&cleanKey!==key)?<GridSkeleton label={t.loading}/>
        :query.isError?<div role="alert"><State kind="error" title={query.error instanceof ApiError&&query.error.status===403?t.denied:t.unavailable} body={query.error instanceof ApiError&&query.error.status===403?t.deniedBody:query.error instanceof ApiError&&query.error.code==='invalid_cursor'?t.invalidCursor:t.unavailableBody}><Button raised onClick={()=>void query.refetch()}>{t.retry}</Button>{state.cursor&&<Link className="discovery-text-link" href={href({...state,cursor:''})}>{t.first}</Link>}</State></div>
        :!results.length?<State title={t.empty} body={t.emptyBody}><Link className="discovery-text-link" href={pathname} onClick={clearDraft}>{t.reset}</Link></State>
        :<>
          <AnimatedList scopeKey={key} grid items={results} getKey={watch=>watch.id} className="discovery-grid">{(watch,index)=><WatchCard eager={index<4} watch={watch} locale={locale} t={t} compared={comparison.includes(watch.id)} full={comparison.length>=3} toggle={()=>setComparison(ids=>toggleComparison(ids,watch.id))} reservation={held.get(watch.id)}/>}</AnimatedList>
          <nav className="discovery-pagination" aria-label={t.results}>{state.cursor&&<Link className="discovery-text-link" href={href({...state,cursor:''})}>{t.first}</Link>}{query.data?.next_cursor&&<ButtonLink raised href={href({...state,cursor:query.data.next_cursor})} variant="outline" size="sm">{t.next}</ButtonLink>}</nav>
        </>}
    </section>
    <Comparison ids={comparison} remove={id=>setComparison(ids=>ids.filter(value=>value!==id))} clear={()=>setComparison([])}/>
    {hasRoute('/image-credits')&&<p className="discovery-help"><Link className="discovery-text-link" href={`/${locale}/image-credits`}>{t.imageCredits}</Link></p>}
  </PageLayout>;
}
