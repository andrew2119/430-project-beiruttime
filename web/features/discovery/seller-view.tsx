'use client';
import { useState } from 'react';
import { usePageRead } from '@/lib/page-speed/read';
import Link from 'next/link';
import { WifiOff } from 'lucide-react';
import { Button, ButtonLink, Card, Skeleton, State, dateFormatter, formatNumber } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { BusinessName } from '@/shell/business-name';
import { sellerListingsRead, watchRead } from './reads';
import { useWatchSellerPage } from './seller-page';
import { exactMoney } from './url-state';
import en from './en.json';
import ar from './ar.json';

export default function SellerView({id}:{id:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const [cursor,setCursor]=useState('');
  const detail=usePageRead(watchRead(id));
  const seller=detail.data?.seller;
  const profile=useWatchSellerPage(seller,!detail.isError);
  const listings=usePageRead(seller?.id&&!detail.isError?sellerListingsRead(seller.id,cursor):null);
  // Other watches from the same seller; the watch being viewed is left out, and the section is hidden when there are none to show.
  const others=listings.data?.items.filter(watch=>watch.id!==id);
  const noOthers=!seller?.id||(!cursor&&listings.isSuccess&&!others?.length&&!listings.data.next_cursor);
  if(detail.isPending)return <section aria-label={t.seller}><div role="status" aria-label={t.loading}><Skeleton size="title"/><Skeleton/><Skeleton size="card"/></div></section>;
  if(detail.isError||!seller)return <section aria-label={t.seller}><State title={t.seller} body={t.sellerUnavailable}><Button raised onClick={()=>void detail.refetch()}>{t.retry}</Button></State></section>;
  return <section aria-label={t.seller}><h2>{t.seller}</h2><BusinessName as="h3" name={seller.kind==='private'?t.private:seller.display_name}/>{detail.data?.demo&&<p className="notice">{t.demo}</p>}<Card as="section" className="discovery-detail-section">{seller.kind!=='private'&&<p>{seller.kind==='dealer'?t.dealer:t.brandSeller}</p>}<p>{t.city}: {seller.city??t.notStated}</p>{seller.joined_at&&<p>{t.joined} {dateFormatter(locale,{dateStyle:'medium'}).format(new Date(seller.joined_at))}</p>}{seller.completed_sales!=null&&<p>{t.sales}: {formatNumber(seller.completed_sales,locale)}</p>}{seller.review_distribution&&<><h2>{t.reviews}</h2><ul>{seller.review_distribution.map((count,index)=><li key={index}>{formatNumber(index+1,locale)} / {formatNumber(5,locale)} · {formatNumber(count,locale)}</li>)}</ul></>}{profile&&<ButtonLink raised variant="outline" href={`/${locale}/sellers/${encodeURIComponent(profile)}`}>{t.seeSeller}</ButtonLink>}</Card>{!noOthers&&<section><h2>{t.sellerListings}</h2>{listings.isPending&&listings.fetchStatus==='paused'?<State icon={WifiOff} headingLevel={3} title={t.sellerListingsWaitingConnection}/>:listings.isPending?<div role="status" aria-label={t.loading}><Skeleton size="title"/><Skeleton/><Skeleton size="card"/></div>:listings.isError?<State title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>void listings.refetch()}>{t.retry}</Button></State>:!others?.length?<State title={t.empty} body={t.emptyBody}/>:<><div className="discovery-grid">{others.map(watch=><Card key={watch.id}><Link className="discovery-text-link" href={`/${locale}/watches/${encodeURIComponent(watch.id)}`}>{watch.title}</Link>{watch.demo&&<p className="notice">{t.demo}</p>}<p>{watch.price?exactMoney(watch.price.amount,watch.price.currency,locale):t.listingPriceUnstated}</p></Card>)}</div></>}{(cursor||(!listings.isPending&&!listings.isError&&!!listings.data?.items.length&&listings.data.next_cursor))&&<nav className="discovery-pagination" aria-label={t.results}>{cursor&&<Button raised onClick={()=>setCursor('')}>{t.first}</Button>}{!listings.isPending&&!listings.isError&&!!listings.data?.items.length&&listings.data.next_cursor&&<Button raised onClick={()=>setCursor(listings.data!.next_cursor!)}>{t.next}</Button>}</nav>}</section>}</section>;
}
