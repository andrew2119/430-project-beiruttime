'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, State, Skeleton } from '@beirut-time/ui';
import Link from 'next/link';
import { Button, ButtonLink } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { BusinessName } from '@/shell/business-name';
import { discoveryApi } from './api';
import { useWatchSellerPage } from './seller-page';
import { exactMoney } from './url-state';
import en from './en.json';
import ar from './ar.json';

export default function SellerView({id}:{id:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const [cursor,setCursor]=useState('');
  const detail=useQuery({queryKey:['discovery','public','watch',id],queryFn:({signal})=>discoveryApi.detail(id,signal),retry:false,staleTime:0});
  const seller=detail.data?.seller;
  const profile=useWatchSellerPage(seller,!detail.isError);
  const listings=useQuery({queryKey:['discovery','public','seller',seller?.id,cursor],queryFn:({signal})=>discoveryApi.sellerListings(seller!.id!,cursor,signal),enabled:!!seller?.id&&!detail.isError,retry:false,staleTime:0});
  // Other watches from the same seller; the watch being viewed is left out, and the section is hidden when there are none to show.
  const others=listings.data?.items.filter(watch=>watch.id!==id);
  const noOthers=!seller?.id||(!cursor&&listings.isSuccess&&!others?.length&&!listings.data.next_cursor);
  if(detail.isPending)return <section aria-label={t.seller}><Skeleton label={t.loading}/></section>;
  if(detail.isError||!seller)return <section aria-label={t.seller}><State title={t.seller} body={t.sellerUnavailable}><Button raised onClick={()=>void detail.refetch()}>{t.retry}</Button></State></section>;
  return <section aria-label={t.seller}><h2>{t.seller}</h2><BusinessName as="h3" name={seller.kind==='private'?t.private:seller.display_name}/>{detail.data?.demo&&<p className="notice">{t.demo}</p>}<Card className="discovery-detail-section">{seller.kind!=='private'&&<p>{seller.kind==='dealer'?t.dealer:t.brandSeller}</p>}<p>{t.city}: {seller.city??t.notStated}</p>{seller.joined_at&&<p>{t.joined} {new Intl.DateTimeFormat(locale,{dateStyle:'medium'}).format(new Date(seller.joined_at))}</p>}{seller.completed_sales!=null&&<p>{t.sales}: {new Intl.NumberFormat(locale).format(seller.completed_sales)}</p>}{seller.review_distribution&&<><h2>{t.reviews}</h2><ul>{seller.review_distribution.map((count,index)=><li key={index}>{new Intl.NumberFormat(locale).format(index+1)} / 5 · {new Intl.NumberFormat(locale).format(count)}</li>)}</ul></>}{profile&&<ButtonLink raised variant="outline" href={`/${locale}/sellers/${encodeURIComponent(profile)}`}>{t.seeSeller}</ButtonLink>}</Card>{!noOthers&&<section><h2>{t.sellerListings}</h2>{listings.isPending?<Skeleton label={t.loading}/>:listings.isError?<State title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>void listings.refetch()}>{t.retry}</Button></State>:!others?.length?<State title={t.empty} body={t.emptyBody}/>:<><div className="discovery-grid">{others.map(watch=><Card key={watch.id}><Link className="discovery-text-link" href={`/${locale}/watches/${encodeURIComponent(watch.id)}`}>{watch.title}</Link>{watch.demo&&<p className="notice">{t.demo}</p>}<p>{watch.price?exactMoney(watch.price.amount,watch.price.currency,locale):t.listingPriceUnstated}</p></Card>)}</div></>}{(cursor||(!listings.isPending&&!listings.isError&&!!listings.data?.items.length&&listings.data.next_cursor))&&<nav className="discovery-pagination" aria-label={t.results}>{cursor&&<Button raised onClick={()=>setCursor('')}>{t.first}</Button>}{!listings.isPending&&!listings.isError&&!!listings.data?.items.length&&listings.data.next_cursor&&<Button raised onClick={()=>setCursor(listings.data!.next_cursor!)}>{t.next}</Button>}</nav>}</section>}</section>;
}
