'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Badge, Button, ButtonLink, Card, State, placeName as placeInLocale } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { BusinessNote } from '@/shell/business-name';
import { discoveryApi } from './api';
import { exactMoney } from './url-state';
import { placeName } from './similar';
import en from './en.json';
import ar from './ar.json';

/**
 * Who sells the watch: the box is headed "Sold by" with the seller's kind. A
 * private seller is named only by kind; a dealer or brand by name and kind.
 * Facts the seller has not stated are left out rather than shown as missing.
 */
export default function SellerView({id}:{id:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const [cursor,setCursor]=useState('');
  const detail=useQuery({queryKey:['discovery','public','watch',id],queryFn:({signal})=>discoveryApi.detail(id,signal),retry:false,staleTime:0});
  const seller=detail.data?.seller;
  // A shop's page is addressed by the business, never by the person who listed the watch.
  const profile=seller?.profile_id??(seller?.kind==='private'?seller.id:null);
  const listings=useQuery({queryKey:['discovery','public','seller',seller?.id,cursor],queryFn:({signal})=>discoveryApi.sellerListings(seller!.id!,cursor,signal),enabled:!!seller?.id&&!detail.isError,retry:false,staleTime:0});
  // Other watches from the same seller; the watch being viewed is left out, and the section is hidden when there are none to show.
  const others=listings.data?.items.filter(watch=>watch.id!==id);
  const noOthers=!seller?.id||(!cursor&&listings.isSuccess&&!others?.length&&!listings.data.next_cursor);
  const heading=<h2 id="discovery-seller-title" className="discovery-section-title">{t.seller}</h2>;
  if(detail.isPending)return <section className="discovery-seller" aria-labelledby="discovery-seller-title">{heading}<State kind="loading" headingLevel={3} title={t.seller} body={t.loading}/></section>;
  if(detail.isError||!seller)return <section className="discovery-seller" aria-labelledby="discovery-seller-title">{heading}<State kind="error" headingLevel={3} title={t.unavailable} body={t.sellerUnavailable}><Button variant="outline" size="sm" onClick={()=>void detail.refetch()}>{t.retry}</Button></State></section>;
  const city=placeInLocale(placeName(seller.city),locale,'');
  const more=!listings.isPending&&!listings.isError&&!!listings.data?.items.length&&!!listings.data.next_cursor;
  return <section className="discovery-seller" aria-labelledby="discovery-seller-title">{heading}
    <Card className="discovery-seller-card">
      <h3 className="discovery-seller-name">{seller.kind==='private'?<strong>{t.private}</strong>:<><strong dir="auto">{seller.display_name}</strong> <Badge>{seller.kind==='dealer'?t.dealer:t.brandSeller}</Badge></>}</h3>
      {seller.kind!=='private'&&<BusinessNote name={seller.display_name}/>}
      {(city||seller.joined_at||seller.completed_sales!=null)&&<dl className="discovery-facts">
        {city&&<div><dt>{t.city}</dt><dd><bdi>{city}</bdi></dd></div>}
        {seller.joined_at&&<div><dt>{t.joined}</dt><dd>{new Intl.DateTimeFormat(locale,{dateStyle:'medium'}).format(new Date(seller.joined_at))}</dd></div>}
        {seller.completed_sales!=null&&<div><dt>{t.sales}</dt><dd>{new Intl.NumberFormat(locale).format(seller.completed_sales)}</dd></div>}
      </dl>}
      {seller.review_distribution&&<><h3 className="discovery-subtitle">{t.reviews}</h3><ul className="discovery-reviews">{seller.review_distribution.map((count,index)=><li key={index}>{new Intl.NumberFormat(locale).format(index+1)} / 5 · {new Intl.NumberFormat(locale).format(count)}</li>)}</ul></>}
      {profile&&<ButtonLink raised variant="outline" size="sm" href={`/${locale}/sellers/${encodeURIComponent(profile)}`}>{t.seeSeller}</ButtonLink>}
    </Card>
    {!noOthers&&<section className="discovery-seller-listings" aria-labelledby="discovery-seller-listings-title"><h3 id="discovery-seller-listings-title" className="discovery-subtitle">{t.sellerListings}</h3>
      {listings.isPending?<State kind="loading" headingLevel={3} title={t.sellerListings} body={t.loading}/>
        :listings.isError?<State kind="error" headingLevel={3} title={t.unavailable} body={t.unavailableBody}><Button variant="outline" size="sm" onClick={()=>void listings.refetch()}>{t.retry}</Button></State>
        :!others?.length?<State headingLevel={3} title={t.empty} body={t.emptyBody}/>
        :<ul className="discovery-similar-list">{others.map(watch=><li key={watch.id}><Card className="discovery-similar-item">
          <Link className="discovery-similar-link discovery-link-target" href={`/${locale}/watches/${encodeURIComponent(watch.id)}`}>{watch.title}</Link>
          <p className="discovery-similar-price">{watch.price?exactMoney(watch.price.amount,watch.price.currency,locale):t.listingPriceUnstated}</p>
          {watch.demo&&<Badge>{t.demo}</Badge>}
        </Card></li>)}</ul>}
      {(cursor||more)&&<nav className="discovery-pagination" aria-label={t.sellerListings}>
        {cursor&&<Button variant="outline" size="sm" onClick={()=>setCursor('')}>{t.first}</Button>}
        {more&&<Button variant="outline" size="sm" onClick={()=>setCursor(listings.data!.next_cursor!)}>{t.next}</Button>}
      </nav>}
    </section>}
  </section>;
}
