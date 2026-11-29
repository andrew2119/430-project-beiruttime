'use client';
import Link from 'next/link';
import { AnimatedList, Card, formatNumber, StatusBadge } from '@beirut-time/ui/foundation';
import { type Queue } from './api';
import { FeatureFrame, LoadState, Reload, useCopy, useResource } from './common';

/** Work that is finished leaves the desk; only what still needs someone shows. */
const FINISHED=new Set(['decided','closed','completed','approved','rejected','dismissed','resolved','cancelled','revoked']);
const TONE={ready:'success',awaiting_prerequisite:'warning',empty:'neutral',denied:'neutral',unavailable:'error'} as const;

export default function DashboardScreen({token,queueId}:{token:string;queueId?:string}) {
  const {locale,t}=useCopy();
  const result=useResource<{queues:Queue[]}|Queue>(token,'communications',queueId?`operator-workspace/queues/${queueId}`:'operator-workspace/queues');
  const queues=result.data?('queues' in result.data?result.data.queues:[result.data]):[];
  return <FeatureFrame title={queueId?`queue_${queueId}`:'dashboard'} intro={queueId?'queueIntro':'dashboardIntro'} actions={<Reload busy={result.loading} onSelect={result.refresh}/>}><LoadState loading={result.loading} error={result.error} empty={!result.loading&&!result.error&&queues.length===0} refresh={result.refresh}/><AnimatedList scopeKey={queueId??"all"} items={queues} getKey={queue=>queue.id} grid className="ops-queue-grid">{queue=>{
    const open=queue.items.filter(item=>!FINISHED.has(item.status));
    const state=queue.state==='ready'&&open.length===0?'empty':queue.state;
    return <Card key={queue.id}><div className="ops-card-heading"><h2>{t(queue.id)}</h2><StatusBadge tone={TONE[state]}>{t(state==='empty'?'noOpenWork':state)}</StatusBadge></div>
      {state==='awaiting_prerequisite'&&<><p>{t('prerequisites')}</p><p className="ops-muted">{t('commandsUnavailable')}</p></>}
      {state==='empty'&&<p>{t('noOpenWorkBody')}</p>}
      {state==='denied'&&<p>{t(`denied_${queue.id}`)}</p>}
      {state==='unavailable'&&<p>{t('unavailableBody')}</p>}
      {state!=='denied'&&open.length>0&&<ul className="ops-records">{open.map((item,index)=><li key={item.id}><div><p><Link href={`/${locale}${queue.route}`}>{t(`item_${queue.id}`)} {formatNumber(index+1,locale)}</Link></p><p className="ops-muted">{t(item.status)}</p></div></li>)}</ul>}
      {state!=='denied'&&<p><Link href={`/${locale}${queue.route}`}>{t('viewQueue')}</Link></p>}</Card>;
  }}</AnimatedList></FeatureFrame>;
}
