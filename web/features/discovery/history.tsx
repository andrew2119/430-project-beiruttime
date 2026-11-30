'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import { Button, State } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { discoveryApi } from './api';
import en from './en.json';
import ar from './ar.json';
import bidEn from '../auction-management/en.json';
import bidAr from '../auction-management/ar.json';

export function WatchHistory({watch}:{watch:WatchDetail}) {
  const locale=useLocale(),t=locale==='ar'?ar:en,copy=locale==='ar'?bidAr:bidEn;
  const [cursor,setCursor]=useState('');
  const revision=watch.history_revision;
  const query=useQuery({
    queryKey:['discovery','public','history',watch.id,watch.revision,revision,cursor],
    queryFn:({signal})=>discoveryApi.history(watch.id,cursor,watch.revision,revision!,signal),
    enabled:!!cursor&&revision!=null,retry:false,staleTime:0,
  });
  const history=cursor?query.data?.history:watch.history;
  const next=cursor?query.data?.next_cursor:watch.history_next_cursor;
  const more=!!next&&revision!=null&&!(cursor&&(query.isPending||query.isError));
  // This is the watch's own record, named apart from the bid history an auction shows.
  return <section className="discovery-history" aria-labelledby="discovery-history-title"><h2 id="discovery-history-title" className="discovery-section-title">{copy.recordHistory}</h2>
    {cursor&&query.isPending?<State kind="loading" headingLevel={3} title={copy.recordHistory} body={t.loading}/>
      :cursor&&query.isError?<State kind="error" headingLevel={3} title={t.unavailable} body={t.historyUnavailable}><Button variant="outline" size="sm" raised onClick={()=>void query.refetch()}>{t.retry}</Button></State>
      :history==null?<p className="discovery-help">{copy.recordUnavailable}</p>
      :history.length?<ul className="discovery-history-list">{history.map((item,index)=><li key={index}><time dateTime={item.occurred_at}>{new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'Asia/Beirut'}).format(new Date(item.occurred_at))}</time> · {locale==='ar'?item.summary_ar:item.summary_en}{item.user_note&&<p dir="auto">{item.user_note}</p>}</li>)}</ul>
      :<p className="discovery-help">{t.noHistory}</p>}
    {(cursor||more)&&<nav className="discovery-pagination" aria-label={copy.recordHistory}>
      {cursor&&<Button variant="outline" size="sm" raised onClick={()=>setCursor('')}>{t.first}</Button>}
      {more&&<Button variant="outline" size="sm" raised onClick={()=>setCursor(next!)}>{t.historyNext}</Button>}
    </nav>}
  </section>;
}
