'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import { Button, State } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { discoveryApi } from './api';
import en from './en.json';
import ar from './ar.json';

export function WatchHistory({watch}:{watch:WatchDetail}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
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
  return <section className="discovery-history" aria-labelledby="discovery-history-title"><h2 id="discovery-history-title" className="discovery-section-title">{t.watchHistory}</h2>
    {cursor&&query.isPending?<State kind="loading" headingLevel={3} title={t.watchHistory} body={t.loading}/>
      :cursor&&query.isError?<State kind="error" headingLevel={3} title={t.unavailable} body={t.historyUnavailable}><Button variant="outline" size="sm" onClick={()=>void query.refetch()}>{t.retry}</Button></State>
      :history?.length?<ul className="discovery-history-list">{history.map((item,index)=><li key={index}><time dateTime={item.occurred_at}>{new Intl.DateTimeFormat(locale,{dateStyle:'medium'}).format(new Date(item.occurred_at))}</time> · {locale==='ar'?item.summary_ar:item.summary_en}{item.user_note&&<p dir="auto">{item.user_note}</p>}</li>)}</ul>
      :<p className="discovery-help">{t.noHistory}</p>}
    {(cursor||more)&&<nav className="discovery-pagination" aria-label={t.watchHistory}>
      {cursor&&<Button variant="outline" size="sm" onClick={()=>setCursor('')}>{t.first}</Button>}
      {more&&<Button variant="outline" size="sm" onClick={()=>setCursor(next!)}>{t.historyNext}</Button>}
    </nav>}
  </section>;
}
