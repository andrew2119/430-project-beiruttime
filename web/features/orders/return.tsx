'use client';
import { ButtonLink, Card } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { usePageRead } from '@/lib/page-speed/read';
import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';
import { afterCopy } from './after-copy';
import { AfterLoading, selectedQuery, useWatchName } from './after-shared';
import { copy } from './copy';
import { ReadFailed, SignedIn } from './gate';
import { HandoverForm } from './handover-form';
import { returnRead } from './read';
import { ReturnForm } from './return-form';
import './styles.css';

export default function ReturnPage({id,organization}:{id:string;organization:string}) {
  const locale=useLocale(),a=afterCopy[locale],query=selectedQuery(organization);
  return <PageFrame><PageHeader title={a.returnOne} actions={<ButtonLink raised variant="outline" href={`/${locale}/returns${query}`}>{a.returns}</ButtonLink>}/><PageBody>
    <SignedIn next={`/returns/${id}${query}`}>{session=><Return key={session.access_fingerprint} scope={session.access_fingerprint} id={id} organization={organization}/>}</SignedIn>
  </PageBody></PageFrame>;
}
function Return({scope,id,organization}:{scope:string;id:string;organization:string}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale],read=usePageRead(returnRead(scope,id,organization));
  const name=useWatchName(read.data?.listing_id);
  const current=read.isFetchedAfterMount?read.data:undefined;
  // A refusal ends the page, whatever was read before.
  const refused=read.error instanceof ApiError&&[401,403,404].includes(read.error.status);
  // Any other failed refresh keeps the page, so a retried save keeps its own key.
  if(read.error&&(refused||!current))return <ReadFailed error={read.error} retry={()=>void read.refetch()}/>;
  if(!current)return <AfterLoading/>;
  const dates=[[a.askedOn,current.requested_at],[a.returnedOn,current.received_at]] as const;
  const reasons=[[a.buyerReason,current.reason],[a.decisionGiven,current.decision_reason]] as const;
  const refund=current.refund==='review'?a.refundReview:current.refund==='confirmed'?a.refundDone:current.refund==='pending'?a.refundPending
    // Only the buyer and the person deciding are told that nothing was refunded; others may not see refunds.
    :current.state==='received'&&(current.buying||current.reviewing)?a.refundOpen:null;
  const refresh=()=>void read.refetch();
  return <AnswerArrival view="order-return"><div className="orders-stack orders-read">
    <h2 className="bt-heading">{name}</h2>
    <Card className="orders-panel"><h2 className="bt-heading">{a[`return_${current.state}`]}</h2>
      {current.problem&&<p className="bt-text">{a[`problem_${current.problem}`]}</p>}
      {reasons.map(([label,value])=>value===null?null:<p key={label} className="bt-text">{label}: <bdi>{value}</bdi></p>)}
      {dates.map(([label,value])=>value===null?null:<p key={label} className="bt-caption">{label}: <time dateTime={value}>{formatBeirutDateTime(value,locale,t.zone)}</time></p>)}
      {refund&&<p className="bt-text">{refund}</p>}
      {current.hold&&<p className="bt-text" role="status">{a[current.hold]}</p>}
      <ButtonLink raised variant="outline" href={`/${locale}/orders/${encodeURIComponent(id)}${selectedQuery(organization)}`}>{a.openOrder}</ButtonLink>
    </Card>
    {(current.action==='request'||current.action==='decide')&&<ReturnForm key={current.action} scope={scope} organization={organization} current={current} kind={current.action} refresh={refresh}/>}
    {current.action==='receive'&&<HandoverForm key={current.order_revision} scope={scope} organization={organization} current={current} kind="return" listed={current.sent_accessories} refresh={refresh}/>}
  </div></AnswerArrival>;
}
