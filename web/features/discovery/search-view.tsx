'use client';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown } from 'lucide-react';
import Link from 'next/link';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatedList, Badge, Button, ButtonLink, Card, Checkbox, FoldPanel, formatNumber, Input, Select, Sheet, SheetContent, Skeleton, State, toast, type SelectMessages } from '@beirut-time/ui/foundation';
import type { WatchSummary } from '@contracts/contracts-catalog/discovery';
import type { BuyerWorkspace } from '@contracts/contracts-comms/buyer-workspace';
import { PageHeader, PageLayout } from '@/shell/page-header';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { hasRoute } from '@/registry-loader';
import { authenticatedRequest, useBuyerSession } from '@/features/proxy-bid/session';
import { formatMinor } from '@/features/proxy-bid/money';
import { BusinessNote } from '@/shell/business-name';
import { discoveryApi } from './api';
import { BrowseSections, useBrowse } from './browse';
import { assuranceLine, auctionLine, beirutTime, boundedValue, cleanedSearch, defaults, exactMoney, fill, readSearch, saleModes, saleStateLabel, searchRangeError, sellerLine, sorts, writeSearch, type SearchState } from './url-state';
import { Comparison, toggleComparison } from './compare';
import { PublicPhoto } from './photo';
import en from './en.json';
import ar from './ar.json';

type Copy = typeof en;
type Locale = 'en'|'ar';
const formId = 'discovery-search';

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
export function AuctionSummary({id,className,bidHref}:{id:string;className?:string;bidHref?:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en,tick=useClock();
  const auction=useQuery({queryKey:['discovery','public','auction',id],queryFn:({signal})=>discoveryApi.auction(id,signal),retry:false,staleTime:15000,refetchInterval:30000});
  const read=auction.data;
  const skew=read?.state==='available'?Date.parse(read.snapshot.server_time)-auction.dataUpdatedAt:0;
  // A failed refresh withdraws the last figure rather than letting it stand as current.
  const line=auction.isError?t.auctionLineUnavailable:read&&tick?auctionLine(read,tick+(Number.isFinite(skew)?skew:0),locale,t):null;
  const below=Boolean(bidHref&&line!==null&&!auction.isError&&read?.state==='available'&&read.snapshot.status==='open');
  return <p className={className??'discovery-listing-line'} aria-busy={line===null||undefined}>{below?<a className="discovery-text-link" href={bidHref}>{t.auctionLiveBelow}</a>:line??<span className="sr-only">{t.auctionChecking}</span>}</p>;
}

/** Who is selling, read from the watch's own record until the list carries it. */
/** What a buyer needs before opening the watch: its condition, what was checked, and who sells it. */
function ListingFacts({id,t}:{id:string;t:Copy}) {
  const detail=useQuery({queryKey:['discovery','public','watch',id],queryFn:({signal})=>discoveryApi.detail(id,signal),retry:false,staleTime:60000});
  const watch=detail.data;
  return <div className="discovery-listing-facts" aria-busy={detail.isPending||undefined}>
    {watch&&<p className="discovery-listing-condition">{t.condition} · {watch.condition||t.notStated}</p>}
    {watch&&<p className="discovery-listing-assurance">{assuranceLine(watch.assurance,t)}</p>}
    <p className="discovery-listing-seller">{watch?<>{sellerLine(watch.seller,t)}{watch.seller.kind!=='private'&&<BusinessNote name={watch.seller.display_name}/>}</>:detail.isPending?<span className="sr-only">{t.sellerChecking}</span>:null}</p>
  </div>;
}

type Reservation = BuyerWorkspace['reservations']['items'][number];
/** The signed-in buyer's own holds, from the buyer workspace read. */
function useReservations():Reservation[] {
  const session=useBuyerSession();
  const permitted=Boolean(session.state==='authenticated'&&session.signedIn&&session.fingerprint&&!session.organizationId&&session.roles.includes('buyer'));
  const workspace=useQuery({queryKey:['L06','buyer-workspace',session.fingerprint],enabled:permitted,
    queryFn:({signal})=>authenticatedRequest<BuyerWorkspace>('/api/web/v1/communications/v1/buyer-workspace',{signal,accessFingerprint:session.fingerprint!}),refetchInterval:15000});
  const section=permitted?workspace.data?.reservations:undefined;
  return section?.state==='available'?section.items:[];
}
function ReservedLink({reservation,locale,t}:{reservation:Reservation;locale:Locale;t:Copy}) {
  return <Link className="discovery-text-link" href={`/${locale}/checkout/${encodeURIComponent(reservation.reservation_id)}`}>{fill(t.reservedByYou,{date:beirutTime(reservation.expires_at,locale)})}</Link>;
}

/** A held watch the results do not show, named from its own record. */
function HeldWatch({reservation,locale,t}:{reservation:Reservation;locale:Locale;t:Copy}) {
  const id=reservation.listing_id;
  const detail=useQuery({queryKey:['discovery','public','watch',id],queryFn:({signal})=>discoveryApi.detail(id,signal),retry:false,staleTime:60000});
  return <div className="discovery-held">
    <p>{detail.data?<Link className="discovery-text-link" href={`/${locale}/watches/${encodeURIComponent(id)}`}>{detail.data.title}</Link>:t.heldWatch} · <bdi dir="ltr">{formatMinor(reservation.total_minor,reservation.currency,locale)}</bdi></p>
    <ReservedLink reservation={reservation} locale={locale} t={t}/>
  </div>;
}

export function GridSkeleton({label}:{label:string}) {
  return <div className="discovery-grid" role="status" aria-label={label}>{Array.from({length:8},(_,i)=><Card className="discovery-listing" key={i}><div className="discovery-listing-media"><Skeleton size="card"/></div><div className="discovery-listing-copy"><Skeleton size="title"/><Skeleton size="text"/><Skeleton size="text"/></div></Card>)}<span className="sr-only">{label}</span></div>;
}

type CompareChoice = {compared:boolean;full:boolean;toggle:()=>void};
function WatchCard({watch,eager,locale,t,warm,compare,reservation}:{watch:WatchSummary;eager:boolean;locale:Locale;t:Copy;warm:(id:string)=>void;compare?:CompareChoice;reservation?:Reservation}) {
  const mode=watch.sale_mode==='auction'?t.auction:watch.sale_mode==='offer'?t.offer:t.fixed;
  return <Card className="discovery-listing">
    <Link className="discovery-listing-link" onPointerEnter={()=>warm(watch.id)} onFocus={()=>warm(watch.id)} href={`/${locale}/watches/${encodeURIComponent(watch.id)}`}>
      <div className="discovery-listing-media"><PublicPhoto key={watch.thumbnail?.id??'missing'} photo={watch.thumbnail} fallback={t.noPhoto} eager={eager}/></div>
      <div className="discovery-listing-copy">
        <div className="discovery-listing-meta"><span>{watch.brand}</span><Badge>{mode} · {saleStateLabel(watch.sale_state,t)}</Badge>{watch.demo&&<Badge tone="warning">{t.demo}</Badge>}</div>
        <h3>{watch.title}</h3>
        <p><bdi dir="ltr">{watch.model}</bdi> · {watch.location}</p>
        <ListingFacts id={watch.id} t={t}/>
        {watch.sale_mode==='auction'?<AuctionSummary id={watch.id}/>:<div><small className="discovery-help">{t.listingPrice}</small><strong className="discovery-listing-price">{watch.price?exactMoney(watch.price.amount,watch.price.currency,locale):t.listingPriceUnstated}</strong></div>}
      </div>
    </Link>
    {(reservation||compare)&&<div className="discovery-listing-foot">
      {reservation&&<ReservedLink reservation={reservation} locale={locale} t={t}/>}
      {compare&&<Checkbox label={t.compareChoose} checked={compare.compared} disabled={compare.full&&!compare.compared} onCheckedChange={compare.toggle}/>}
    </div>}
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
  const cache=useQueryClient();
  const warm=(id:string)=>{void cache.prefetchQuery({queryKey:['discovery','public','watch',id],queryFn:({signal})=>discoveryApi.detail(id,signal),staleTime:10000});};
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const params=useSearchParams(),router=useRouter(),pathname=usePathname();
  const state=readSearch(params),key=writeSearch(state),invalid=searchRangeError(state);
  const criteriaKey=writeSearch({...state,cursor:''});
  const [draftState,setDraftState]=useState(()=>({key:criteriaKey,value:state}));
  if(draftState.key!==criteriaKey)setDraftState({key:criteriaKey,value:state});
  const draft=draftState.key===criteriaKey?draftState.value:state;
  const edit=(field:keyof SearchState,value:string)=>setDraftState(current=>({...current,value:{...current.value,[field]:boundedValue(field,value)}}));
  const narrowed=(['brand','model','location','min_price','max_price'] as const).filter(field=>state[field]).length;
  const [more,setMore]=useState(narrowed>0), moreId=useId();
  const [refine,setRefine]=useState(false);
  const refineButton=useRef<HTMLButtonElement>(null);
  const [comparison,setComparison]=useState<string[]>([]);
  const reservations=useReservations();
  // With nothing searched or filtered the page browses; any criterion narrows it into results.
  const browsing=writeSearch(state)==='';
  const browse=useBrowse(browsing);
  const query=useQuery({queryKey:['discovery','public',key],queryFn:({signal})=>discoveryApi.search(state,signal),enabled:!invalid&&!browsing,retry:false,staleTime:0,refetchOnWindowFocus:true,refetchOnReconnect:true});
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
    try{const url=new URL(location.href);url.search=writeSearch(state);url.hash='';await navigator.clipboard.writeText(url.href);toast.success(t.copyDone,{id:'discovery-copy',description:t.copyDoneBody});}
    catch{toast.error(t.copyFailedTitle,{id:'discovery-copy',description:t.copyFailed});}
  }
  const held=new Map(reservations.map(reservation=>[reservation.listing_id,reservation]));
  const results=(browsing?browse.collection.data?.items:query.data?.items)??[];
  // Wait for the results before naming a held watch as missing from them.
  const waiting=browsing?browse.isPending:query.isPending&&!invalid;
  const unlisted=waiting?[]:reservations.filter(reservation=>!results.some(watch=>watch.id===reservation.listing_id));
  const failed=(error:unknown,retry:()=>void)=>{
    const denied=error instanceof ApiError&&error.status===403;
    return <div role="alert"><State kind="error" title={denied?t.denied:t.unavailable} body={denied?t.deniedBody:error instanceof ApiError&&error.code==='invalid_cursor'?t.invalidCursor:t.unavailableBody}><Button onClick={retry}>{t.retry}</Button>{state.cursor&&<Link className="discovery-text-link" href={href({...state,cursor:''})}>{t.first}</Link>}</State></div>;
  };
  const card=(watch:WatchSummary,eager:boolean,compare?:CompareChoice)=><WatchCard watch={watch} eager={eager} locale={locale} t={t} warm={warm} compare={compare} reservation={held.get(watch.id)}/>;
  const notices=<>
    {refused&&<p className="notice" role="status">{t.refused}</p>}
    {unlisted.length>0&&<div className="discovery-reserved">{unlisted.map(reservation=><HeldWatch key={reservation.reservation_id} reservation={reservation} locale={locale} t={t}/>)}</div>}
  </>;
  return <PageLayout className="discovery-page">
    <form id={formId} className="discovery-filter" aria-label={t.searchTitle} onSubmit={event=>{event.preventDefault();setRefine(false);setRefusedKey(null);router.push(href({...draft,cursor:''}));}}>
      <PageHeader title={t.title} count={t.intro} tools={<div className="discovery-filter-content">
        <div className="discovery-search-row"><Input className="discovery-search" label={t.search} name="q" type="search" value={draft.q} onValueChange={value=>edit('q',value)} placeholder={t.searchPlaceholder}/><Button type="submit">{t.apply}</Button></div>
        <div className="discovery-phone-only"><Button ref={refineButton} variant="outline" aria-haspopup="dialog" aria-expanded={refine} onClick={()=>setRefine(true)}>{t.filters}</Button></div>
        <div className="discovery-sort-row discovery-desktop-only"><SaleFields draft={draft} edit={edit} t={t}/>
          <Button id={`${moreId}-trigger`} variant="outline" className="discovery-more-filters" aria-controls={moreId} aria-expanded={more} onClick={()=>setMore(!more)}><span className="discovery-more-filters-label">{t.moreFilters}<ChevronDown aria-hidden="true"/></span></Button>
          {(!browsing||writeSearch(draft)!=='')&&<Link className="discovery-more" href={pathname} onClick={clearDraft}>{t.reset}</Link>}</div>
        <FoldPanel id={moreId} labelledBy={`${moreId}-trigger`} open={more} className="discovery-desktop-only"><FilterFields draft={draft} edit={edit} t={t}/></FoldPanel>
      </div>}/>
    </form>
    <Sheet open={refine} onOpenChange={setRefine}><SheetContent form="bottom" title={t.filters} closeLabel={t.closeFilters} onCloseAutoFocus={event=>{event.preventDefault();refineButton.current?.focus({preventScroll:true});}}>
      <div className="discovery-refine"><SaleFields draft={draft} edit={edit} t={t}/><FilterFields draft={draft} edit={edit} t={t}/>
        <div className="discovery-refine-actions"><Button type="submit" form={formId}>{t.showResults}</Button><Link className="discovery-text-link" href={pathname} onClick={()=>{clearDraft();setRefine(false);}}>{t.reset}</Link></div></div>
    </SheetContent></Sheet>
    {browsing?<>
      {notices}
      {browse.isPending?<GridSkeleton label={t.loading}/>
        :browse.collection.isError?failed(browse.collection.error,()=>void browse.collection.refetch())
        :!results.length?<State title={t.browseEmpty} body={t.browseEmptyBody}/>
        :<BrowseSections featured={browse.featured} rule={browse.rule} items={results} complete={!browse.collection.data?.next_cursor} locale={locale} t={t} href={href} card={card}/>}
    </>:<section aria-labelledby="discovery-results">
      {state.view!=='all'&&<Link className="discovery-browse-back" href={pathname} onClick={clearDraft}><span className="direction-arrow" aria-hidden="true">←</span>{t.backToBrowsing}</Link>}
      <div className="discovery-results-head"><h2 id="discovery-results">{t.results}</h2>
        <p className="discovery-help" role="status">{!invalid&&query.data?.total!=null?`${t.total}: ${formatNumber(query.data.total,locale)}`:null}</p>
        <Button variant="outline" size="sm" onClick={()=>void copySearch()}>{t.copy}</Button>
      </div>
      {notices}
      {invalid||failure?.code==='invalid_range'?<p className="notice" role="alert">{t.rangeError}</p>
        :query.isPending||(cleanKey!==null&&cleanKey!==key)?<GridSkeleton label={t.loading}/>
        :query.isError?failed(query.error,()=>void query.refetch())
        :!results.length?<State title={t.empty} body={t.emptyBody}><Link className="discovery-text-link" href={pathname} onClick={clearDraft}>{t.backToBrowsing}</Link></State>
        :<>
          <AnimatedList scopeKey={key} grid items={results} getKey={watch=>watch.id} className="discovery-grid">{(watch,index)=>card(watch,index<4,{compared:comparison.includes(watch.id),full:comparison.length>=3,toggle:()=>setComparison(ids=>toggleComparison(ids,watch.id))})}</AnimatedList>
          <nav className="discovery-pagination" aria-label={t.results}>{state.cursor&&<Link className="discovery-text-link" href={href({...state,cursor:''})}>{t.first}</Link>}{query.data?.next_cursor&&<ButtonLink href={href({...state,cursor:query.data.next_cursor})} variant="outline" size="sm">{t.next}</ButtonLink>}</nav>
        </>}
    </section>}
    <Comparison ids={comparison} remove={id=>setComparison(ids=>ids.filter(value=>value!==id))} clear={()=>setComparison([])}/>
    {hasRoute('/image-credits')&&<p className="discovery-help"><Link className="discovery-text-link" href={`/${locale}/image-credits`}>{t.imageCredits}</Link></p>}
  </PageLayout>;
}
