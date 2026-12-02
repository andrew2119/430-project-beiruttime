'use client';
import { Button, ButtonLink, Card, RowSkeleton, State, formatBeirutDateTime, Verbatim } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import OrderChanges from '@/features/job-changes/changes';
import { usePageRead } from '@/lib/page-speed/read';
import { formatMinor } from '@/features/buy-now/money';
import type { OrderRecord } from '@contracts/contracts-orders/journal/record';
import { useWatchName } from './after-shared';
import { copy } from './copy';
import { ReadFailed, SignedIn } from './gate';
import { isCareJob } from './care-job';
import { orderRead, recordRead } from './read';
import './styles.css';

export default function OrderPage({id,organization}:{id:string;organization:string}) {
  const locale=useLocale(),t=copy[locale],query=organization?`?organization_id=${encodeURIComponent(organization)}`:'';
  return <PageFrame><PageHeader title={t.orderTitle} actions={<ButtonLink raised variant="outline" href={`/${locale}/orders`}>{t.all}</ButtonLink>}/><PageBody>
    <SignedIn next={`/orders/${id}${query}`}>{session=><Detail key={session.access_fingerprint} scope={session.access_fingerprint} id={id} organization={organization}/>}</SignedIn>
  </PageBody></PageFrame>;
}
function Detail({scope,id,organization}:{scope:string;id:string;organization:string}) {
  const locale=useLocale(),t=copy[locale],read=usePageRead(recordRead(scope,id,organization));
  // The record carries no hold; the order's own read does, for a care job only.
  const one=usePageRead(orderRead(scope,id,organization));
  const consentHeld=isCareJob(one.data?.order.order_kind)&&one.data?.order.hold_kind==='consent_withdrawn';
  const name=useWatchName(read.data?.listing_id,{scope,organization,id});
  if(read.error)return <ReadFailed error={read.error} retry={()=>void read.refetch()}/>;
  // A held answer may predate a money review, so amounts wait for this visit's own read.
  if(!read.data||!read.isFetchedAfterMount)return <div role="status" aria-label={t.loading}><RowSkeleton/><RowSkeleton/></div>;
  const record=read.data;
  return <AnswerArrival view="order-record"><div className="orders-stack orders-read">
    <h2 className="bt-heading">{name}</h2>
    <Card className="orders-panel"><h2 className="bt-heading">{t.next}</h2>
      {consentHeld&&<p className="bt-text"><strong>{t.holdConsent}</strong></p>}
      <p className="bt-text">{t[record.next_step]}</p>
      {(record.waiting_on!==null||record.next_step==='ended'||record.next_step==='payout_recorded')&&<p className="bt-caption">{t.waiting}: {record.waiting_on===null?t.noOne:record.waiting_on===record.role?t.you:t[record.waiting_on]}</p>}
      {record.role==='buyer'&&record.next_step==='pay'&&<ButtonLink raised href={`/${locale}/checkout/${encodeURIComponent(id)}`}>{t.payment}</ButtonLink>}
    </Card>
    <Card className="orders-panel"><h2 className="bt-heading">{t.progress}</h2>
      <ol className="orders-lines">{record.milestones.map((item,index)=><li key={`${item.kind}-${item.at}-${index}`} className="orders-line"><span className="bt-text">{t[item.kind]}</span><time className="bt-caption" dateTime={item.at}>{formatBeirutDateTime(item.at,locale,t.zone)}</time></li>)}</ol>
    </Card>
    {(record.role==='buyer'||organization)&&<OrderChanges scope={scope} order={id} organization={organization}/>}
    <Receipt record={record}/>
  </div></AnswerArrival>;
}
function Receipt({record}:{record:OrderRecord}) {
  const locale=useLocale(),t=copy[locale],receipt=record.receipt;
  if(!receipt) {
    const paid=record.milestones.some(item=>item.kind==='paid');
    const [title,body]=record.money_status==='reconciliation'?[t.reviewReceipt,t.reviewReceiptBody]:paid?[t.missingReceipt,t.missingReceiptBody]:[t.noReceipt,t.noReceiptBody];
    return <Card><State title={title} body={body}/></Card>;
  }
  const lines:[string,number|null][]=record.role==='buyer'&&record.receipt
    ?[[t.price,receipt.price_minor],[t.buyerFee,record.receipt.buyer_fee_minor],[t.shipping,record.receipt.shipping_minor],[t.tax,record.receipt.tax_minor],[t.total,record.receipt.total_minor],[t.refundsConfirmed,record.receipt.refunded_minor],[t.buyerNet,record.receipt.net_minor]]
    :record.role==='seller'&&record.receipt
      ?[[t.price,receipt.price_minor],[t.commission,record.receipt.commission_minor],[t.sellerNet,record.receipt.net_minor]]:[];
  return <Card className="orders-panel orders-receipt"><h2 className="bt-heading">{t.receipt}</h2><p className="bt-caption">{t.simulated}</p>
    <dl className="orders-lines">
      <div className="orders-line"><dt className="bt-text">{t.paidAt}</dt><dd className="bt-caption"><time dateTime={receipt.paid_at}>{formatBeirutDateTime(receipt.paid_at,locale,t.zone)}</time></dd></div>
      {lines.map(([label,value])=><div className="orders-line" key={label}><dt className="bt-text">{label}</dt><dd className={value===null?'bt-caption':'bt-number'}>{value===null?t.notYet:formatMinor(value,'USD',locale)}</dd></div>)}
      <div className="orders-line"><dt className="bt-text">{t.reference}</dt><dd className="bt-caption"><Verbatim>{record.order_id}</Verbatim></dd></div>
    </dl>
    <div className="orders-print"><Button raised variant="outline" onClick={()=>window.print()}>{t.print}</Button></div>
  </Card>;
}
