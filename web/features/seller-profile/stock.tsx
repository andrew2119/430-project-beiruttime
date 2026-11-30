'use client';
import { useRef } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, Skeleton, State } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { pressLook } from '@/lib/press-look';
import { discoveryApi } from '@/features/discovery/api';
import { PublicPhoto } from '@/features/discovery/photo';
import { AuctionSummary } from '@/features/discovery/search-view';
import { exactMoney, saleStateLabel } from '@/features/discovery/url-state';
import discoveryEn from '@/features/discovery/en.json';
import discoveryAr from '@/features/discovery/ar.json';
import { copy } from './copy';

/** What this seller has on sale, read from the same public search the Watches page uses. */
export function SellerStock({id,cursor,onCursor}:{id:string;cursor:string;onCursor:(next:string)=>void}) {
 const locale=useLocale(), t=copy[locale], d=locale==='ar'?discoveryAr:discoveryEn;
 const stock=useQuery({queryKey:['discovery','public','seller',id,cursor],queryFn:({signal})=>discoveryApi.sellerListings(id,cursor,signal),retry:false,staleTime:0});
 // A remembered answer may name a watch that has since gone: wait for the current one.
 const waiting=stock.isPending||!stock.isError&&!stock.isFetchedAfterMount;
 const items=stock.isError||waiting?undefined:stock.data?.items;
 const heading=useRef<HTMLHeadingElement>(null);
 // The pressed button leaves with its page, so focus moves to the list heading.
 const move=(next:string)=>{onCursor(next);heading.current?.focus();};
 const next=items?.length?stock.data?.next_cursor:null;
 return <section className="seller-section" aria-labelledby="seller-stock">
  <h2 id="seller-stock" className="bt-heading" ref={heading} tabIndex={-1}>{t.stock}</h2>
  {waiting?<><Skeleton size="card"/><span className="bt-sr-only" role="status">{t.loading}</span></>:!items?<State kind="error" title={t.stockFailed} body={t.failedBody}><Button raised onClick={()=>void stock.refetch()}>{t.retry}</Button></State>:!items.length?<Card><p>{t.stockEmpty}</p></Card>:
  <div className="discovery-grid">{items.map(watch=><Card className="discovery-listing" key={watch.id}>
   <Link className="discovery-listing-link" {...pressLook} href={`/${locale}/watches/${encodeURIComponent(watch.id)}`}>
    <div className="discovery-listing-media"><PublicPhoto photo={watch.thumbnail} fallback={d.noPhoto}/></div>
    <div className="discovery-listing-copy">
     <div className="discovery-listing-meta"><span>{watch.brand}</span><Badge>{watch.sale_mode==='auction'?d.auction:watch.sale_mode==='offer'?d.offer:d.fixed} · {saleStateLabel(watch.sale_state,d)}</Badge></div>
     <h3><bdi>{watch.title}</bdi></h3>
     <p><bdi dir="ltr">{watch.model}</bdi> · <bdi>{watch.location}</bdi></p>
     {watch.sale_mode==='auction'?<AuctionSummary id={watch.id}/>:<div><small className="discovery-help">{d.listingPrice}</small><strong className="discovery-listing-price">{watch.price?exactMoney(watch.price.amount,watch.price.currency,locale):d.listingPriceUnstated}</strong></div>}
    </div>
   </Link>
   <p className="discovery-help"><Link className="discovery-text-link" href={`/${locale}/operations/moderation?target_kind=listing&target_id=${encodeURIComponent(watch.id)}`} aria-label={`${locale==='ar'?'أبلغ عن هذا الإعلان':'Report this listing'}: ${watch.title}`}>{locale==='ar'?'أبلغ عن هذا الإعلان':'Report this listing'}</Link></p>
  </Card>)}</div>}
  {(cursor||next)&&<nav className="discovery-pagination" aria-label={t.stock}>{cursor&&<Button raised onClick={()=>move('')}>{t.first}</Button>}{next&&<Button raised onClick={()=>move(next)}>{t.more}</Button>}</nav>}
 </section>;
}
