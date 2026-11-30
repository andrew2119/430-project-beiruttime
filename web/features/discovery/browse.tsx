'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AnimatedList, Card, formatNumber } from '@beirut-time/ui/foundation';
import type { WatchSummary } from '@contracts/contracts-catalog/discovery';
import { discoveryApi } from './api';
import { browseSections } from './browse-sections';
import { defaults, fill, type SearchState } from './url-state';
import { PublicPhoto } from './photo';
import type en from './en.json';

type Copy = typeof en;
type Locale = 'en'|'ar';

/** What browsing reads: the newest watches, and the auctions closing soonest or, with none open, the highest listed prices. */
export function useBrowse(enabled:boolean) {
  const read=(search:string,on:boolean)=>({queryKey:['discovery','public','browse',search],queryFn:({signal}:{signal:AbortSignal})=>discoveryApi.browse(search,signal),enabled:on,retry:false,staleTime:0,refetchOnWindowFocus:true,refetchOnReconnect:true});
  const collection=useQuery(read('limit=24',enabled));
  const closing=useQuery(read('sale_mode=auction&sort=ending_soon&limit=3',enabled));
  // The section says these are auctions, so nothing else is shown under it.
  const auctions=closing.data?.items.filter(watch=>watch.sale_mode==='auction');
  const noneClosing=closing.isError||auctions?.length===0;
  const priciest=useQuery(read('sort=price_desc&limit=3',enabled&&noneClosing));
  return {
    collection,
    rule:noneClosing?'price' as const:'closing' as const,
    featured:(noneClosing?priciest.data?.items:auctions)??[],
    isPending:collection.isPending||closing.isPending||(noneClosing&&priciest.isPending),
  };
}

function Section({id,title,help,action,children}:{id:string;title:string;help?:string;action?:ReactNode;children:ReactNode}) {
  return <section className="discovery-section" aria-labelledby={id}>
    <div className="discovery-section-head"><div><h2 id={id}>{title}</h2>{help&&<p className="discovery-help">{help}</p>}</div>{action}</div>
    {children}
  </section>;
}

/** One way into the results: a photo, a name and, when the whole collection is read, how many watches it holds. */
function Tile({href,name,count,cover,locale,t}:{href:string;name:string;count:number|null;cover:WatchSummary;locale:Locale;t:Copy}) {
  return <Card className="discovery-tile">
    <Link className="discovery-tile-link" href={href}>
      <div className="discovery-listing-media"><PublicPhoto key={cover.thumbnail?.id??'missing'} photo={cover.thumbnail} fallback={t.noPhoto}/></div>
      <strong><bdi>{name}</bdi></strong>
      {count!==null&&<span className="discovery-help">{fill(t.tileCount,{count:formatNumber(count,locale)})}</span>}
    </Link>
  </Card>;
}

export function BrowseSections({featured,rule,items,complete,locale,t,href,card}:{featured:WatchSummary[];rule:'closing'|'price';items:WatchSummary[];complete:boolean;locale:Locale;t:Copy;href:(state:SearchState)=>string;card:(watch:WatchSummary,eager:boolean)=>ReactNode}) {
  const {lead,newest,brands,categories}=browseSections(featured,items);
  const categoryNames={auction:t.categoryAuction,fixed:t.categoryFixed,offer:t.categoryOffer};
  return <div className="discovery-browse">
    {complete&&<p className="discovery-help discovery-browse-count" role="status">{fill(t.publishedCount,{count:formatNumber(items.length,locale)})}</p>}
    {lead.length>0&&<Section id="discovery-featured" title={t.featured} help={rule==='closing'?t.featuredClosing:t.featuredPrice}>
      <AnimatedList scopeKey="featured" grid items={lead} getKey={watch=>watch.id} className="discovery-grid discovery-featured">{(watch,index)=>card(watch,index<4)}</AnimatedList>
    </Section>}
    {newest.length>0&&<Section id="discovery-newest" title={t.browseNewest} help={t.browseNewestHelp} action={<Link className="discovery-more" href={href({...defaults,view:'all'})}>{t.seeAll}</Link>}>
      <AnimatedList scopeKey="newest" grid items={newest} getKey={watch=>watch.id} className="discovery-grid">{(watch,index)=>card(watch,lead.length+index<4)}</AnimatedList>
    </Section>}
    {brands.length>0&&<Section id="discovery-brands" title={t.byBrand} action={newest.length?undefined:<Link className="discovery-more" href={href({...defaults,view:'all'})}>{t.seeAll}</Link>}>
      <div className="discovery-tiles">{brands.map(brand=><Tile key={brand.value} href={href({...defaults,brand:brand.value})} name={brand.value} count={complete?brand.count:null} cover={brand.cover} locale={locale} t={t}/>)}</div>
    </Section>}
    {categories.length>0&&<Section id="discovery-categories" title={t.byCategory} help={t.byCategoryHelp}>
      <div className="discovery-tiles">{categories.map(category=><Tile key={category.value} href={href({...defaults,sale_mode:category.value})} name={categoryNames[category.value]} count={complete?category.count:null} cover={category.cover} locale={locale} t={t}/>)}</div>
    </Section>}
  </div>;
}
