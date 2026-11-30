'use client';
import { useState } from 'react';
import Link from 'next/link';
import { usePageRead } from '@/lib/page-speed/read';
import { Badge, Button, Skeleton, formatDate, formatNumber } from '@beirut-time/ui/foundation';
import type { CompletedSale } from '@contracts/contracts-orders/journal/after-order';
import { useLocale } from '@/shell/locale-context';
import { watchRead } from '@/features/discovery/reads';
import { completedSalesRead } from './read';
import { copy } from './copy';

const STEP = 10;

/** The watch's public name. A sold watch that is no longer public keeps its line without a name or link. */
function Sale({sale}:{sale:CompletedSale}) {
 const locale=useLocale(), t=copy[locale];
 const watch=usePageRead(watchRead(sale.listing_id));
 const name=watch.data?.title;
 return <li className="seller-sale">
  {watch.isPending?<Skeleton size="text"/>:name?<Link className="discovery-text-link" href={`/${locale}/watches/${encodeURIComponent(sale.listing_id)}`}><bdi>{name}</bdi></Link>:<span>{t.saleUnnamed}</span>}
  <time dateTime={sale.released_at}>{formatDate(sale.released_at,locale)}</time>
 </li>;
}

/** A shop's completed sales, read from the orders service: watch and date only, never a buyer or a price. */
export function SellerSales({id}:{id:string}) {
 const locale=useLocale(), t=copy[locale];
 const [shown,setShown]=useState(STEP);
 const sales=usePageRead(completedSalesRead(id));
 if (sales.isPending) return <><Skeleton size="text"/><span className="bt-sr-only" role="status">{t.salesLoading}</span></>;
 if (sales.isError) return <p className="seller-sales-failed">{t.salesFailed} <Button raised onClick={()=>void sales.refetch()}>{t.retry}</Button></p>;
 const items=sales.data.items;
 if (!items.length) return <p>{t.salesNone}</p>;
 return <div className="seller-sales">
  <h3 className="bt-heading">{t.sales} <Badge>{formatNumber(items.length,locale)}{items.length>=100&&'+'}</Badge></h3>
  <ul>{items.slice(0,shown).map(sale=><Sale key={sale.listing_id+sale.released_at} sale={sale}/>)}</ul>
  {items.length>shown&&<Button raised onClick={()=>setShown(shown+STEP)}>{t.salesMore}</Button>}
  <p className="seller-sales-note">{t.salesDemo}</p>
 </div>;
}
