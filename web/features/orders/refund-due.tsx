'use client';
import { useRef, useState } from 'react';
import { Badge, Button, Card } from '@beirut-time/ui/foundation';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { formatMinor } from '@/features/buy-now/money';
import { watchSummary } from '@/features/buy-now/api';
import { usePageRead } from '@/lib/page-speed/read';
import type { RefundDue } from '@contracts/contracts-orders/journal/after-order';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { afterCopy } from './after-copy';
import { copy } from './copy';
import { carryOutRefund, orderWatchRead } from './read';

export type RefundNotice='refundCarried'|'refundChanged';
/** Server refusals that mean the list is behind the record. */
const BEHIND=['stale_revision','refund_not_due','payment_required'];

/** One refund the signed-in team member carries out, after a second confirming press. */
export function DueRefund({scope,item,settled}:{scope:string;item:RefundDue;settled:(notice:RefundNotice)=>void}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale];
  const watch=usePageRead(item.listing_id?orderWatchRead(item.listing_id):null);
  // Money moves only against a named watch, so the button waits for the name.
  const named=watch.data?watchSummary(watch.data,locale).name:null,name=named??t.watch;
  const unnamed=!named&&(watch.isError||!item.listing_id);
  const [asking,setAsking]=useState(false),[saving,setSaving]=useState(false),[message,setMessage]=useState('');
  const sent=useRef({body:'',key:''});
  async function save() {
    if(saving)return;
    const body=JSON.stringify({expected_revision:item.order_revision});
    // The same record keeps its key, so a retry after a lost answer is made once.
    if(sent.current.body!==body)sent.current={body,key:crypto.randomUUID()};
    setSaving(true);setMessage('');
    try {
      await carryOutRefund(scope,item.order_id,body,sent.current.key);
      // The button stays busy until the new list replaces this card.
      settled('refundCarried');
    } catch(error) {
      setSaving(false);
      // The page says what changed, because a reloaded list replaces this card.
      if(BEHIND.includes(error instanceof ApiError?error.code:'')){setAsking(false);settled('refundChanged');}
      else setMessage(a.refundFailed);
    }
  }
  return <Card className="orders-row">
    <div className="orders-copy"><h3 className="bt-heading">{name}</h3>
      <p className="orders-meta"><Badge tone="warning">{a[`due_${item.reason}`]}</Badge>
        <span className="bt-number">{formatMinor(item.amount_minor,'USD',locale)}</span></p>
      {item.since&&<p className="bt-caption">{a[`since_${item.reason}`]}: <time dateTime={item.since}>{formatBeirutDateTime(item.since,locale,t.zone)}</time></p>}
      {!named&&<p className="bt-text" role="status">{unnamed?a.nameFailed:a.nameLoading}</p>}
      {asking&&<p className="bt-text" role="status">{a.refundAsk}</p>}
      {message&&<p className="bt-text" role="alert">{message}</p>}
    </div>
    <div className="orders-links">
      {asking?<>
        <Button raised type="button" disabled={saving} onClick={()=>void save()}>{saving?a.saving:a.confirmRefund}</Button>
        <Button raised type="button" variant="outline" disabled={saving} onClick={()=>{setAsking(false);setMessage('');}}>{a.keepRefund}</Button>
      </>:<>
        {unnamed&&item.listing_id&&<Button raised type="button" variant="outline" disabled={watch.isFetching} onClick={()=>void watch.refetch()}>{t.retry}</Button>}
        <Button raised type="button" disabled={!named} aria-label={`${a.refundBuyer}: ${name}`} onClick={()=>setAsking(true)}>{a.refundBuyer}</Button>
      </>}
    </div>
  </Card>;
}
