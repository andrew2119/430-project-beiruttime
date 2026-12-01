'use client';
import { useState } from 'react';
import { WifiOff } from 'lucide-react';
import { usePageRead } from '@/lib/page-speed/read';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import { Button, State, dateFormatter } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { historyRead } from './reads';
import en from './en.json';
import ar from './ar.json';
import bidEn from '../auction-management/en.json';
import bidAr from '../auction-management/ar.json';

export function WatchHistory({watch}:{watch:WatchDetail}) {
  const locale=useLocale(),t=locale==='ar'?ar:en,copy=locale==='ar'?bidAr:bidEn;
  const [cursor,setCursor]=useState('');
  const revision=watch.history_revision;
  const query=usePageRead(cursor&&revision!=null?historyRead(watch.id,watch.revision,revision,cursor):null);
  const history=cursor?query.data?.history:watch.history;
  const next=cursor?query.data?.next_cursor:watch.history_next_cursor;
  // This is the watch's own record, named apart from the bid history an auction shows.
  return <section aria-label={copy.recordHistory}><h2>{copy.recordHistory}</h2>
    {/* A later part that cannot be asked for until the connection returns says so, instead of loading that never ends. */}
    {cursor&&query.isPending&&query.fetchStatus==='paused'?<State icon={WifiOff} headingLevel={3} title={t.historyWaitingConnection}/>:cursor&&query.isPending?<p role="status">{t.loading}</p>:cursor&&query.isError?<State title={t.unavailable} body={t.historyUnavailable}><Button raised size="sm" onClick={()=>void query.refetch()}>{t.retry}</Button></State>:history==null?<p>{copy.recordUnavailable}</p>:history.length?<ul>{history.map((item,index)=><li key={index}><time dateTime={item.occurred_at}>{dateFormatter(locale,{dateStyle:'medium'}).format(new Date(item.occurred_at))}</time> · {locale==='ar'?item.summary_ar:item.summary_en}{item.user_note&&<p dir="auto">{item.user_note}</p>}</li>)}</ul>:<p>{t.noHistory}</p>}
    <nav className="discovery-pagination" aria-label={copy.recordHistory}>
      {cursor&&<Button raised size="sm" variant="outline" onClick={()=>setCursor('')}>{t.first}</Button>}
      {next&&revision!=null&&!(cursor&&(query.isPending||query.isError))&&<Button raised size="sm" variant="outline" onClick={()=>setCursor(next)}>{t.next}</Button>}
    </nav>
  </section>;
}
