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
import { deliveryRead } from './read';
import './styles.css';

export default function DeliveryPage({id,organization}:{id:string;organization:string}) {
  const locale=useLocale(),a=afterCopy[locale],query=selectedQuery(organization);
  return <PageFrame><PageHeader title={a.delivery} actions={<ButtonLink raised variant="outline" href={`/${locale}/deliveries`}>{a.deliveries}</ButtonLink>}/><PageBody>
    <SignedIn next={`/deliveries/${id}${query}`}>{session=><Delivery key={session.access_fingerprint} scope={session.access_fingerprint} id={id} organization={organization}/>}</SignedIn>
  </PageBody></PageFrame>;
}
function Delivery({scope,id,organization}:{scope:string;id:string;organization:string}) {
  const locale=useLocale(),t=copy[locale],a=afterCopy[locale],read=usePageRead(deliveryRead(scope,id,organization));
  const name=useWatchName(read.data?.listing_id,{scope,organization,id});
  const current=read.isFetchedAfterMount?read.data:undefined;
  // A refusal ends the page, whatever was read before.
  const refused=read.error instanceof ApiError&&[401,403,404].includes(read.error.status);
  // Any other failed refresh keeps the page, so a retried save keeps its own key.
  if(read.error&&(refused||!current))return <ReadFailed error={read.error} retry={()=>void read.refetch()}/>;
  if(!current)return <AfterLoading/>;
  const dates=[[a.receivedAt,current.received_at],[a.closesAt,current.closes_at]] as const;
  return <AnswerArrival view="order-delivery"><div className="orders-stack orders-read">
    <h2 className="bt-heading">{name}</h2>
    <Card className="orders-panel"><h2 className="bt-heading">{current.paid?a[`state_${current.state}`]:a.unpaid}</h2>
      {current.problem&&<p className="bt-text">{a[`problem_${current.problem}`]}</p>}
      {dates.map(([label,value])=>value===null?null:<p key={label} className="bt-caption">{label}: <time dateTime={value}>{formatBeirutDateTime(value,locale,t.zone)}</time></p>)}
      {current.paid&&current.private&&['awaiting_handover','handed_to_expert','with_expert'].includes(current.state)&&<p className="bt-text">{a.expertFirst}</p>}
      {current.paid&&current.hold&&<p className="bt-text" role="status">{a[current.hold]}</p>}
      <ButtonLink raised variant="outline" href={`/${locale}/orders/${encodeURIComponent(id)}${selectedQuery(organization)}`}>{a.openOrder}</ButtonLink>
      {current.paid&&!current.private&&['handed_to_buyer','received','held','returned'].includes(current.state)
        &&<ButtonLink raised variant="outline" href={`/${locale}/returns/${encodeURIComponent(id)}${selectedQuery(organization)}`}>{a.openReturn}</ButtonLink>}
    </Card>
    {current.action&&<HandoverForm key={current.action} scope={scope} organization={organization} current={current} kind={current.action} refresh={()=>void read.refetch()}/>}
  </div></AnswerArrival>;
}
