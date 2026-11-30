'use client';
import { Badge } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { usePageRead } from '@/lib/page-speed/read';
import { afterCopy } from './after-copy';
import { AfterLoading, AfterPage, AfterRows, RECORDS, selectedQuery, useBusinessView, WatchRow } from './after-shared';
import { copy } from './copy';
import { ReadFailed, type Session } from './gate';
import { deliveriesRead } from './read';

/** Staff who record handovers need the list of what to hand over. */
const MOVES=[...RECORDS,'business.stock.write'];
export default function DeliveriesPage() {
  const locale=useLocale(),a=afterCopy[locale];
  return <AfterPage title={a.deliveries} lead={a.deliveriesLead} next="/deliveries">{session=><Deliveries session={session}/>}</AfterPage>;
}
function Deliveries({session}:{session:Session}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale],view=useBusinessView(session,MOVES);
  const read=usePageRead(deliveriesRead(session.access_fingerprint,view.organization));
  return <>{view.picker}
    {read.error?<ReadFailed error={read.error} retry={()=>void read.refetch()}/>
      :!read.data?<AfterLoading/>
      :<AnswerArrival view="order-deliveries"><AfterRows count={read.data.items.length} empty={a.noDeliveries} emptyBody={a.noDeliveriesBody}>
        {read.data.items.map(item=><WatchRow key={item.order_id} listing={item.listing_id} order={{scope:session.access_fingerprint,organization:view.organization,id:item.order_id}} href={`/${locale}/deliveries/${encodeURIComponent(item.order_id)}${selectedQuery(view.organization)}`} action={a.openDelivery}>
          <p className="orders-meta"><Badge>{a[`state_${item.state}`]}</Badge><span className="bt-caption">{item.buying?t.buying:t.selling}</span></p>
        </WatchRow>)}
      </AfterRows></AnswerArrival>}
  </>;
}
