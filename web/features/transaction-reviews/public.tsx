'use client';
import './reviews.css';
import { Button, Card, CardHead, State, formatNumber } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import type { ReviewPage } from './api';
import { copy } from './copy';

export function PublicReviews({data,onPage,onReport}:{data:ReviewPage;onPage:(page:number)=>void;onReport?:(reference:string)=>void}) {
  const locale=useLocale(), t=copy[locale==='ar'?'ar':'en'];
  return <section className="transaction-reviews-content" aria-label={t.listLabel}>
    {data.total===0?<Card><State title={t.empty} body={t.emptyBody}/></Card>:<Card>
      <p>{t.total}: {formatNumber(data.total,locale)}</p>
      {data.average!==null&&<p>{t.average}: {formatNumber(data.average,locale,{maximumFractionDigits:1})} {t.of}</p>}
      <ul className="transaction-reviews-spread">{data.distribution.map((amount,index)=><li key={index}><span>{t.stars} {formatNumber(index+1,locale)}</span><span>{formatNumber(amount,locale)}</span></li>).reverse()}</ul>
    </Card>}
    {data.items.map(item=><Card key={item.review_ref}>
      <CardHead title={<>{t.ratingOf} {formatNumber(item.rating,locale)} {t.of}</>}/>
      <p dir="auto">{item.text}</p>
      {item.reply&&<div className="transaction-reviews-reply"><h3>{t.reply}</h3><p dir="auto">{item.reply}</p></div>}
      {onReport&&<Button raised type="button" onClick={()=>onReport(item.review_ref)}>{t.report}</Button>}
    </Card>)}
    {(data.page>1||data.next_page!==null)&&<div className="transaction-reviews-pages">
      <Button raised type="button" disabled={data.page===1} onClick={()=>onPage(data.page-1)}>{t.previous}</Button>
      <Button raised type="button" disabled={data.next_page===null} onClick={()=>{if(data.next_page!==null)onPage(data.next_page);}}>{t.next}</Button>
    </div>}
  </section>;
}
