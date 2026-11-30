'use client';
import { usePageRead } from '@/lib/page-speed/read';
import { Button, ButtonLink } from '@beirut-time/ui';
import { State } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { searchRead } from './reads';
import { defaults, exactMoney, writeSearch } from './url-state';
import en from './en.json';
import ar from './ar.json';

export function SimilarWatches({id,brand}:{id:string;brand:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en,state={...defaults,brand};
  const query=usePageRead(searchRead(state));
  const items=query.data?.items.filter(item=>item.id!==id&&item.brand.toLocaleLowerCase()===brand.toLocaleLowerCase()).slice(0,3)??[];
  return <section aria-label={t.similar}><h2>{t.similar}</h2><p className="discovery-help">{t.similarBasis}</p>{query.isPending?<p role="status">{t.loading}</p>:query.isError?<State title={t.unavailable} body={t.unavailableBody}><Button onClick={()=>void query.refetch()}>{t.retry}</Button></State>:items.length?<ul>{items.map(item=><li key={item.id}><ButtonLink variant="ghost" href={`/${locale}/watches/${encodeURIComponent(item.id)}`}>{item.title} · {item.price?exactMoney(item.price.amount,item.price.currency,locale):t.listingPriceUnstated}</ButtonLink>{item.demo&&<p className="notice">{t.demo}</p>}</li>)}</ul>:<p>{t.noSimilar}</p>}<ButtonLink variant="outline" href={`/${locale}/watches?${writeSearch(state)}`}>{t.allSimilar}</ButtonLink></section>;
}
