'use client';
import { useRef, useState } from 'react';
import { Badge, Button, ButtonLink, Card, CardActions, CardHead, Facts, RowSkeleton, State, formatDateTime, formatMoney } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { OperationsTabs } from '@/shell/foundation/operations-tabs';
import { useLocale } from '@/shell/locale-context';
import { refreshSession, useSession, useSessionState } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { ApiError } from '@/lib/api/client';
import { payoutStatus, payoutsRead, reasons, releasePayout, windowState, type Payout, type ReleaseResult } from './read';
import { copy } from './copy';
import './styles.css';

const refused=(error:unknown)=>error instanceof ApiError&&(error.status===401||error.status===403);
const TONE={ready:'success',blocked:'warning',done:'neutral'} as const;

export default function PayoutsView() {
  const session=useSession(), state=useSessionState(), locale=useLocale(), t=copy[locale];
  return <PageFrame>
    <PageHeader title={t.title} lead={t.lead} tabs={<OperationsTabs locale={locale} path="/operations/payouts"/>}/>
    <PageBody>{session?<Payouts key={session.access_fingerprint} fingerprint={session.access_fingerprint} actor={session.principal.actor.subject_id}/>
      : state==='restoring'?<State kind="loading" title={t.loading}><RowSkeleton/></State>
      : state==='unavailable'?<State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>{void refreshSession().catch(()=>undefined);}}>{t.retry}</Button></State>
      : <State kind="error" title={t.denied} body={t.deniedBody}><ButtonLink raised href={`/${locale}/account`}>{t.signIn}</ButtonLink></State>}
    </PageBody>
  </PageFrame>;
}

/** The received shop sales this operator is the money operator for. */
function Payouts({fingerprint,actor}:{fingerprint:string;actor:string}) {
  const t=copy[useLocale()];
  const result=usePageRead(payoutsRead(fingerprint));
  if(result.isPending)return <State kind="loading" title={t.loading}><RowSkeleton/></State>;
  if(result.isError||!result.data)return refused(result.error)?<State kind="error" title={t.denied} body={t.deniedBody}/>
    : <State kind="error" title={t.unavailable} body={t.unavailableBody}><Button raised onClick={()=>{void result.refetch();}}>{t.retry}</Button></State>;
  const items=result.data.items;
  return <AnswerArrival view="shop-payouts">{items.length?<ul className="payouts-list">
    {items.map(item=><li key={item.order_id}><PayoutRow item={item} fingerprint={fingerprint} actor={actor}/></li>)}
  </ul>:<State title={t.empty} body={t.emptyBody}/>}</AnswerArrival>;
}

type Problem='notAssigned'|'unconfirmed';

function PayoutRow({item,fingerprint,actor}:{item:Payout;fingerprint:string;actor:string}) {
  const [running,setRunning]=useState(false);
  const [outcome,setOutcome]=useState<ReleaseResult|null>(null);
  const [problem,setProblem]=useState<Problem|null>(null);
  // The window is placed against the time this list was opened, not each redraw.
  const [now]=useState(()=>Date.now());
  // One operation id per preview, so pressing again after a lost answer is the same release.
  const attempt=useRef<{operation:string;record:string}|null>(null);
  async function release() {
    const preview=item.preview;
    if(!preview)return;
    const record=JSON.stringify(preview.snapshot);
    if(attempt.current?.record!==record)attempt.current={operation:crypto.randomUUID(),record};
    setRunning(true);setProblem(null);
    try {
      setOutcome(await releasePayout(fingerprint,preview,actor,attempt.current.operation));
    } catch(error) {
      setProblem(refused(error)?'notAssigned':'unconfirmed');
    } finally {setRunning(false);}
  }
  return <PayoutCard item={item} outcome={outcome} problem={problem} running={running} now={now} onRelease={()=>{void release();}}/>;
}

/** One payout as the page draws it; every refusal is said in plain words on its card. */
export function PayoutCard({item,outcome,problem,running,now,onRelease}:{item:Payout;outcome:ReleaseResult|null;problem:Problem|null;running:boolean;now:number;onRelease:()=>void}) {
  const locale=useLocale(), t=copy[locale];
  const heading=`payout-${item.order_id}`;
  const shop=item.shop_name??t.shopUnnamed;
  const sale={label:t.sale,value:<bdi>{item.order_id}</bdi>};
  if(!item.preview)return <Card as="article" className="payouts-card" aria-labelledby={heading}>
    <CardHead id={heading} title={shop} status={<Badge tone="error">{t.readFailed}</Badge>}/>
    <Facts items={[sale]}/>
    <p className="payouts-note" role="status">{t.unread}</p>
  </Card>;
  const {snapshot,closes_at}=item.preview;
  // A release just carried out or refused speaks for itself; until then the preview does.
  const missing=outcome?outcome.missing:item.preview.missing;
  const status=outcome?.state==='paid_out'?'done':payoutStatus(missing);
  const why=outcome?.state==='paid_out'||outcome?.state==='pending'?[]:reasons(missing);
  const closing=windowState(closes_at,now);
  const when=closes_at?formatDateTime(closes_at,locale):'';
  const money=(minor:number|null)=>formatMoney(minor,snapshot.currency,locale);
  return <Card as="article" className="payouts-card" aria-labelledby={heading}>
    <CardHead id={heading} title={shop} status={<Badge tone={TONE[status]}>{t[status]}</Badge>}/>
    <Facts items={[
      sale,
      {label:t.amount,value:money(snapshot.principal_minor)},
      {label:t.net,value:money(snapshot.principal_minor-snapshot.business_fee_minor)},
      {label:t.window,value:closing==='none'?t.windowNone:(closing==='open'?t.windowOpen:t.windowClosed).replace('{date}',when)},
    ]}/>
    {outcome?.state==='paid_out'&&<p className="payouts-note" role="status">{t.released.replace('{amount}',money(outcome.net_minor))}</p>}
    {outcome?.state==='pending'&&<p className="payouts-note" role="status">{t.pending}</p>}
    {outcome?.state==='unavailable'&&<p className="payouts-note" role="status">{t.unconfirmed}</p>}
    {status==='done'&&!outcome&&<p className="payouts-note">{t.alreadyReleased}</p>}
    {why.length>0&&<div className="payouts-why" role={outcome?'alert':undefined}>
      <h3>{outcome?t.refusedTitle:t.whyTitle}</h3>
      <ul>{why.map(reason=><li key={reason}>{t.why[reason]}</li>)}</ul>
    </div>}
    {problem&&<State kind="error" headingLevel={3} title={t.refusedTitle} body={t[problem]}/>}
    {status==='ready'&&problem!=='notAssigned'&&<CardActions main={<Button raised busy={running} disabled={running} onClick={onRelease}>{running?t.releasing:t.release}</Button>}/>}
  </Card>;
}
