'use client';
import { Badge } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { usePageRead } from '@/lib/page-speed/read';
import { formatMinor } from '@/features/buy-now/money';
import { afterCopy } from './after-copy';
import { AfterLoading, AfterPage, AfterRows, RECORDS, selectedQuery, useBusinessView, WatchRow } from './after-shared';
import { copy } from './copy';
import { ReadFailed, type Session } from './gate';
import { receiptsRead } from './read';

export default function ReceiptsPage() {
  const locale=useLocale(),a=afterCopy[locale];
  return <AfterPage title={a.receipts} lead={a.receiptsLead} next="/receipts">{session=><Receipts session={session}/>}</AfterPage>;
}
function Receipts({session}:{session:Session}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale],view=useBusinessView(session,RECORDS);
  const read=usePageRead(receiptsRead(session.access_fingerprint,view.organization));
  const paid=read.data?.items??[];
  return <>{view.picker}
    {read.error?<ReadFailed error={read.error} retry={()=>void read.refetch()}/>
      :!read.data?<AfterLoading/>
      :<AnswerArrival view="order-receipts"><AfterRows count={paid.length} empty={a.noReceipts} emptyBody={a.noReceiptsBody}>
        {paid.map(item=><WatchRow key={item.order_id} listing={item.listing_id} order={{scope:session.access_fingerprint,organization:view.organization,id:item.order_id}} href={`/${locale}/orders/${encodeURIComponent(item.order_id)}${selectedQuery(view.organization)}`} action={a.openReceipt}>
          <p className="orders-meta"><Badge>{item.buying?t.buying:t.selling}</Badge>{item.total_minor!==null&&<span className="bt-number">{formatMinor(item.total_minor,'USD',locale)}</span>}</p>
        </WatchRow>)}
      </AfterRows></AnswerArrival>}
  </>;
}
