'use client';
import { Badge } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { usePageRead } from '@/lib/page-speed/read';
import { formatMinor } from '@/features/buy-now/money';
import type { Payout } from '@contracts/contracts-orders/journal/after-order';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { afterCopy } from './after-copy';
import { AfterLoading, AfterPage, AfterRows, RECORDS, selectedQuery, useBusinessView, WatchRow } from './after-shared';
import { copy } from './copy';
import { ReadFailed, type Session } from './gate';
import { payoutsRead } from './read';

export default function PayoutsPage() {
  const locale=useLocale(),a=afterCopy[locale];
  return <AfterPage title={a.payouts} lead={a.payoutsLead} next="/seller/payouts">{session=><Payouts session={session}/>}</AfterPage>;
}
function Payouts({session}:{session:Session}) {
  const locale=useLocale(),a=afterCopy[locale],view=useBusinessView(session,RECORDS);
  const read=usePageRead(payoutsRead(session.access_fingerprint,view.organization));
  return <>{view.picker}
    {read.error?<ReadFailed error={read.error} retry={()=>void read.refetch()}/>
      // A held answer may predate a money review, so amounts wait for this visit's own read.
      :!read.data||!read.isFetchedAfterMount?<AfterLoading/>
      :<AnswerArrival view="order-payouts"><AfterRows count={read.data.items.length} empty={a.noPayouts} emptyBody={a.noPayoutsBody}>
        {read.data.items.map(item=><WatchRow key={item.order_id} listing={item.listing_id} href={`/${locale}/orders/${encodeURIComponent(item.order_id)}${selectedQuery(view.organization)}`} action={a.openOrder}>
          <Position item={item}/>
        </WatchRow>)}
        {read.data.items.length>0&&<p className="bt-caption">{a.simulated}</p>}
      </AfterRows></AnswerArrival>}
  </>;
}
function Position({item}:{item:Payout}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale];
  const money=[[a.price,item.price_minor],[a.fee,item.fee_minor],[a.paidOut,item.payout_minor]] as const;
  const dates=[[a.paidAt,item.paid_at],[a.closesAt,item.closes_at]] as const;
  return <>
    <p className="orders-meta"><Badge>{a[`payout_${item.state}`]}</Badge></p>
    <dl className="orders-lines">
      {money.map(([label,value])=>value===null?null:<div key={label} className="orders-line"><dt className="bt-caption">{label}</dt><dd className="bt-number">{formatMinor(value,'USD',locale)}</dd></div>)}
      {dates.map(([label,value])=>value===null?null:<div key={label} className="orders-line"><dt className="bt-caption">{label}</dt><dd className="bt-text"><time dateTime={value}>{formatBeirutDateTime(value,locale,t.zone)}</time></dd></div>)}
    </dl>
  </>;
}
