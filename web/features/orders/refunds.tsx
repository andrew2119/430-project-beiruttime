'use client';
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

export default function RefundsPage() {
  const locale=useLocale(),a=afterCopy[locale];
  return <AfterPage title={a.refunds} lead={a.refundsLead} next="/refunds">{session=><Refunds session={session}/>}</AfterPage>;
}
function Refunds({session}:{session:Session}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale];
  const read=usePageRead(refundsRead(session.access_fingerprint));
  if(read.error)return <ReadFailed error={read.error} retry={()=>void read.refetch()}/>;
  // A held answer may predate a money review, so amounts wait for this visit's own read.
  if(!read.data||!read.isFetchedAfterMount)return <AfterLoading/>;
  return <AnswerArrival view="order-refunds"><AfterRows count={read.data.items.length} empty={a.noRefunds} emptyBody={a.noRefundsBody}>
    {read.data.items.map(item=><WatchRow key={item.refund_id} listing={item.listing_id} order={{scope:session.access_fingerprint,organization:'',id:item.order_id}} href={`/${locale}/orders/${encodeURIComponent(item.order_id)}`} action={a.openOrder}>
      <p className="orders-meta"><Badge>{a[`refund_${item.state}`]}</Badge>
        {item.amount_minor===null?null:<span className="bt-number">{formatMinor(item.amount_minor,'USD',locale)}</span>}</p>
      <p className="bt-caption">{a.recordedAt}: <time dateTime={item.recorded_at}>{formatBeirutDateTime(item.recorded_at,locale,t.zone)}</time></p>
    </WatchRow>)}
    {read.data.items.length>0&&<p className="bt-caption">{a.simulated}</p>}
  </AfterRows></AnswerArrival>;
}
