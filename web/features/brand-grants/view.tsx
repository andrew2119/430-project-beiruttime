'use client';
import { useState } from 'react';
import { BadgeCheck } from 'lucide-react';
import { Badge, Button, ButtonLink, Card, CardActions, CardHead, Facts, RowSkeleton, State, formatDateTime, formatMoney, formatNumber } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { OperationsTabs } from '@/shell/foundation/operations-tabs';
import { useLocale } from '@/shell/locale-context';
import { refreshSession, useSession, useSessionState } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { ApiError } from '@/lib/api/client';
import { issueGrant, reviewsRead, type IssuedGrant, type ReviewItem } from './read';
import { copy } from './copy';
import './styles.css';

const refused=(error:unknown)=>error instanceof ApiError&&(error.status===401||error.status===403);
type Problem='notIndependent'|'denied'|'consent'|'changed'|'unconfirmed';

export default function GrantsView() {
  const session=useSession(), state=useSessionState(), locale=useLocale(), t=copy[locale];
  return <PageFrame>
    <PageHeader title={t.title} lead={t.lead} tabs={<OperationsTabs locale={locale} path="/operations/brand-grants"/>}/>
    <PageBody>{session?<Reviews key={session.access_fingerprint} fingerprint={session.access_fingerprint}/>
      : state==='restoring'?<State kind="loading" title={t.loading}><RowSkeleton/></State>
      : state==='unavailable'?<State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>{void refreshSession().catch(()=>undefined);}}>{t.retry}</Button></State>
      : <State kind="error" title={t.denied} body={t.deniedBody}><ButtonLink raised href={`/${locale}/account`}>{t.signIn}</ButtonLink></State>}
    </PageBody>
  </PageFrame>;
}

function Reviews({fingerprint}:{fingerprint:string}) {
  const locale=useLocale(), t=copy[locale];
  const [cursor,setCursor]=useState<string|null>(null), [earlier,setEarlier]=useState<ReviewItem[]>([]);
  const result=usePageRead(reviewsRead(fingerprint,cursor));
  if(!earlier.length&&result.isPending)return <State kind="loading" title={t.loading}><RowSkeleton/></State>;
  if(!earlier.length&&(result.isError||!result.data))return refused(result.error)?<State kind="error" title={t.denied} body={t.deniedBody}/>
    : <State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>{void result.refetch();}}>{t.retry}</Button></State>;
  const items=[...earlier,...(result.data?.items??[]).filter(item=>!earlier.some(seen=>seen.quote_id===item.quote_id))];
  const next=result.data?.next_cursor;
  return <AnswerArrival view="brand-grants"><Card as="section" aria-label={t.listTitle} className="grant-stack">
    <CardHead title={t.listTitle} icon={BadgeCheck} count={formatNumber(items.length,locale)} description={t.listNote}/>
    {items.length?<ul className="grant-list">{items.map(item=><li key={item.quote_id}>
      <Review item={item} fingerprint={fingerprint} busy={result.isFetching} reload={async()=>{await result.refetch();}}/>
    </li>)}</ul>:<State title={t.empty} body={t.emptyBody} headingLevel={3}/>}
    {result.isError&&<p className="bt-text" role="alert">{t.unavailableBody}</p>}
    {next?<div className="grant-more"><Button raised variant="outline" disabled={result.isFetching} onClick={()=>{setEarlier(items);setCursor(next);}}>{t.older}</Button></div>
      :result.isError&&<div className="grant-more"><Button raised variant="outline" disabled={result.isFetching} onClick={()=>{void result.refetch();}}>{t.retry}</Button></div>}
  </Card></AnswerArrival>;
}

/** The review step is open while the quote has no grant, or its grant was replaced or ran out. */
const open=(grant:ReviewItem['grant'])=>!grant||grant.status==='revoked'||grant.status==='expired';

export function Review({item,fingerprint,busy,reload}:{item:ReviewItem;fingerprint:string;busy:boolean;reload:()=>Promise<void>}) {
  const locale=useLocale(), t=copy[locale];
  const [issuing,setIssuing]=useState(false);
  const [problem,setProblem]=useState<Problem|null>(null);
  const [issued,setIssued]=useState<IssuedGrant|null>(null);
  const grant=issued?{status:issued.status,expires_at:issued.expires_at}:item.grant;
  async function issue() {
    setIssuing(true);setProblem(null);setIssued(null);
    try {
      setIssued(await issueGrant(fingerprint,item.quote_id));
      await reload();
    } catch(error) {
      const status=error instanceof ApiError?error.status:0;
      const code=error instanceof ApiError?error.code:'';
      setProblem(code==='reviewer_not_independent'?'notIndependent':status===401||status===403?'denied'
        :status===409&&code==='consent_required'?'consent':status===409?'changed':'unconfirmed');
      if(status===409&&code!=='consent_required')await reload();
    } finally {setIssuing(false);}
  }
  return <div className="grant-row" role="group" aria-label={`${t.request} ${item.request_id}`}>
    <Facts items={[
      {label:t.request,value:<bdi>{item.request_id}</bdi>,key:'request'},
      {label:t.quote,value:<bdi>{item.quote_id}</bdi>,key:'quote'},
      {label:t.total,value:formatMoney(item.total_minor,item.currency,locale),key:'total'},
      {label:t.accepted,value:<time dateTime={item.accepted_at}>{formatDateTime(item.accepted_at,locale)}</time>,key:'accepted'},
      ...(grant?.status==='valid'?[{label:t.expires,value:<time dateTime={grant.expires_at}>{formatDateTime(grant.expires_at,locale)}</time>,key:'expires'}]:[]),
    ]}/>
    <CardActions main={open(grant)
      ?<Button raised busy={issuing} disabled={issuing||busy} onClick={()=>{void issue();}}>{issuing?t.issuing:t.issue}</Button>:undefined}>
      <Badge tone={grant?.status==='valid'?'success':'neutral'}>{grant?t[grant.status]:t.none}</Badge>
    </CardActions>
    {issued?.status==='valid'&&!problem&&<State live icon={BadgeCheck} headingLevel={3} title={t.issued}/>}
    {problem&&<State kind="error" headingLevel={3} title={t[problem]}/>}
  </div>;
}
