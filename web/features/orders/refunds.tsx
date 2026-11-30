'use client';
import { useState } from 'react';
import { Badge } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { usePageRead } from '@/lib/page-speed/read';
import { formatMinor } from '@/features/buy-now/money';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { afterCopy } from './after-copy';
import { AfterLoading, AfterPage, AfterRows, WatchRow } from './after-shared';
import { copy } from './copy';
import { ReadFailed, type Session } from './gate';
import { refundsRead } from './read';
import { DueRefund, type RefundNotice } from './refund-due';

export default function RefundsPage() {
  const locale=useLocale(),a=afterCopy[locale];
  return <AfterPage title={a.refunds} lead={a.refundsLead} next="/refunds">{session=><Refunds session={session}/>}</AfterPage>;
}
function Refunds({session}:{session:Session}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale];
  const read=usePageRead(refundsRead(session.access_fingerprint));
  const [notice,setNotice]=useState<RefundNotice|null>(null);
  if(read.error)return <ReadFailed error={read.error} retry={()=>void read.refetch()}/>;
  // A held answer may predate a money review, so amounts wait for this visit's own read.
  if(!read.data||!read.isFetchedAfterMount)return <AfterLoading/>;
  const items=read.data.items,due=read.data.due??[];
  // The assigned team member's work comes first; their own refunds follow only when there are some.
  const working=due.length>0||notice!==null;
  const settled=(next:RefundNotice)=>{setNotice(next);void read.refetch();};
  return <AnswerArrival view="order-refunds"><div className="orders-stack">
    {working&&<section className="orders-stack" aria-labelledby="refunds-due">
      <h2 className="bt-heading" id="refunds-due">{a.refundsDue}</h2>
      {notice&&<p className="bt-text" role="status">{a[notice]}</p>}
      {due.map(item=><DueRefund key={`${item.order_id}:${item.order_revision}`} scope={session.access_fingerprint} item={item} settled={settled}/>)}
      {due.length>0&&<p className="bt-caption">{a.simulated}</p>}
    </section>}
    {(!working||items.length>0)&&<AfterRows count={items.length} empty={a.noRefunds} emptyBody={a.noRefundsBody}>
    {working&&<h2 className="bt-heading">{a.yourRefunds}</h2>}
    {items.map(item=><WatchRow key={item.refund_id} listing={item.listing_id} order={{scope:session.access_fingerprint,organization:'',id:item.order_id}} href={`/${locale}/orders/${encodeURIComponent(item.order_id)}`} action={a.openOrder}>
      <p className="orders-meta"><Badge>{a[`refund_${item.state}`]}</Badge>
        {item.amount_minor===null?null:<span className="bt-number">{formatMinor(item.amount_minor,'USD',locale)}</span>}</p>
      <p className="bt-caption">{a.recordedAt}: <time dateTime={item.recorded_at}>{formatBeirutDateTime(item.recorded_at,locale,t.zone)}</time></p>
    </WatchRow>)}
    {items.length>0&&<p className="bt-caption">{a.simulated}</p>}
    </AfterRows>}
  </div></AnswerArrival>;
}
