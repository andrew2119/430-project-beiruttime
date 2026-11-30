'use client';
import { Badge } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { usePageRead } from '@/lib/page-speed/read';
import { afterCopy } from './after-copy';
import { AfterLoading, AfterPage, AfterRows, RECORDS, selectedQuery, useBusinessView, WatchRow } from './after-shared';
import { copy } from './copy';
import { ReadFailed, type Session } from './gate';
import { returnsRead } from './read';

/** Staff who receive watches need the returns on their way in. */
const MOVES=[...RECORDS,'business.stock.write'];
export default function ReturnsPage() {
  const locale=useLocale(),a=afterCopy[locale];
  return <AfterPage title={a.returns} lead={a.returnsLead} next="/returns">{session=><Returns session={session}/>}</AfterPage>;
}
function Returns({session}:{session:Session}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale],view=useBusinessView(session,MOVES);
  const read=usePageRead(returnsRead(session.access_fingerprint,view.organization));
  return <>{view.picker}
    {read.error?<ReadFailed error={read.error} retry={()=>void read.refetch()}/>
      :!read.data?<AfterLoading/>
      :<AnswerArrival view="order-returns"><AfterRows count={read.data.items.length} empty={a.noReturns} emptyBody={a.noReturnsBody}>
        {read.data.items.map(item=><WatchRow key={item.order_id} listing={item.listing_id} href={`/${locale}/returns/${encodeURIComponent(item.order_id)}${selectedQuery(view.organization)}`} action={a.openReturn}>
          <p className="orders-meta"><Badge>{a[`return_${item.state}`]}</Badge>{(item.buying||view.organization)&&<span className="bt-caption">{item.buying?t.buying:t.selling}</span>}</p>
        </WatchRow>)}
      </AfterRows></AnswerArrival>}
  </>;
}
