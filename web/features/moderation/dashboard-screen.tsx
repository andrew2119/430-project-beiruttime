'use client';
import { useState } from 'react';
import { FollowUpSummary } from './moderation-screen';
import { RefreshCw } from 'lucide-react';
import { BidiReference } from '@beirut-time/ui';
import { AnimatedList, Button, ButtonLink, Card, StatusBadge } from '@beirut-time/ui/foundation';
import { type Queue } from './api';
import { FeatureFrame, LoadState, useCopy, useResource } from './common';

export default function DashboardScreen({token,queueId}:{token:string;queueId?:string}) {
  const {locale,t}=useCopy();
  const [offset,setOffset]=useState(0);
  const result=useResource<{queues:Queue[]}|Queue>(token,'communications',queueId?`operator-workspace/queues/${queueId}?offset=${offset}`:'operator-workspace/queues');
  const queues=result.data?('queues' in result.data?result.data.queues:[result.data]):[];
  return <FeatureFrame title="dashboard" intro="dashboardIntro" actions={[{id:'refresh',label:t('refresh'),icon:RefreshCw,busy:result.loading,onSelect:result.refresh}]}><LoadState loading={result.loading} error={result.error} empty={!result.loading&&!result.error&&queues.length===0} refresh={result.refresh}/><AnimatedList scopeKey={token} items={queues} getKey={queue=>queue.id} grid className="ops-queue-grid">{queue=><Card key={queue.id}><div className="ops-card-heading"><h2>{t(queue.id)}</h2><StatusBadge tone={queue.state==='ready'?'success':queue.state==='awaiting_prerequisite'?'warning':'neutral'}>{t(queue.state)}</StatusBadge></div>{queue.state==='awaiting_prerequisite'&&<><p>{t('prerequisites')}</p><p className="ops-muted">{t('commandsUnavailable')}</p></>}{queue.state==='empty'&&<p>{t('emptyBody')}</p>}{queue.state==='denied'&&<p>{t('deniedBody')}</p>}{queue.state==='unavailable'&&<p>{t('unavailableBody')}</p>}
    <p>{t('total')}: {queue.total==null?t('unavailable'):new Intl.NumberFormat(locale).format(queue.total)}</p><ul className="ops-records">{queue.items.map(item=><li key={item.id}><div><BidiReference>{item.id}</BidiReference><p>{t(item.status)} · {t('revision')} {new Intl.NumberFormat(locale).format(item.revision)}</p><FollowUpSummary row={item}/></div></li>)}</ul>
    {queueId&&<div className="ops-actions">{offset>0&&<Button type="button" variant="outline" onClick={()=>setOffset(Math.max(0,offset-50))}>{t('previousPage')}</Button>}{queue.next_offset!=null&&<Button type="button" variant="outline" onClick={()=>setOffset(queue.next_offset!)}>{t('nextPage')}</Button>}</div>}
    {queue.state!=='denied'&&<ButtonLink variant="outline" href={`/${locale}${queue.route}`}>{t('viewQueue')}</ButtonLink>}</Card>}</AnimatedList></FeatureFrame>;
}
