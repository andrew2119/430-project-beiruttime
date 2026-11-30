'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type { WatchSummary } from '@contracts/contracts-catalog/discovery';
import { Badge, Button, Card, State, parseUsdInput, placeName as placeInLocale } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { discoveryApi } from './api';
import { defaults, exactMoney, writeSearch } from './url-state';
import en from './en.json';
import ar from './ar.json';

type Copy=typeof en;
/** What a similar listing is compared against: the watch being viewed. */
export type SimilarBasis=Pick<WatchSummary,'model'|'location'|'sale_mode'|'price'>;

/** The city alone; a listing's location can carry a note after " - ", which is never shown. */
export function placeName(location:string|null|undefined):string {
  return (location??'').split(' - ')[0]!.trim();
}
const same=(left:string,right:string)=>left.trim().toLocaleLowerCase()===right.trim().toLocaleLowerCase();
/** Exact cents for a listed price, or the text itself when it is not a plain dollar amount. */
const priceKey=(price:WatchSummary['price'])=>{
  if(!price)return null;
  const parsed=parseUsdInput(price.amount);
  return parsed.state==='valid'?`${price.currency}:${parsed.minor}`:`${price.currency}:${price.amount}`;
};
/**
 * The line under a listing of the same model: what differs from the watch being
 * viewed (city, sale type, price), or that it is another listing of this model.
 * A listing of another model gets no line.
 */
export function similarDifference(item:WatchSummary,current:SimilarBasis|undefined,t:Copy,locale:'en'|'ar'):string|null {
  if(!current||!same(item.model,current.model))return null;
  const parts:string[]=[];
  const city=placeName(item.location);
  if(city&&!same(city,placeName(current.location)))parts.push(t.differsCity.replace('{city}',placeInLocale(city,locale,'')));
  if(item.sale_mode!==current.sale_mode)parts.push(t.differsMode.replace('{mode}',t[item.sale_mode]));
  if(priceKey(item.price)!==priceKey(current.price))parts.push(t.differsPrice.replace('{price}',item.price?exactMoney(item.price.amount,item.price.currency,locale):t.listingPriceUnstated));
  return parts.length?t.sameModelDiffers.replace('{differences}',new Intl.ListFormat(locale,{type:'conjunction'}).format(parts)):t.sameModel;
}

export function SimilarWatches({id,brand,current}:{id:string;brand:string;current?:SimilarBasis}) {
  const locale=useLocale(),t=locale==='ar'?ar:en,state={...defaults,brand};
  const query=useQuery({queryKey:['discovery','public',writeSearch(state)],queryFn:({signal})=>discoveryApi.search(state,signal),retry:false,staleTime:0});
  // The watch being viewed is never its own similar watch.
  const items=query.data?.items.filter(item=>item.id!==id&&same(item.brand,brand)).slice(0,3)??[];
  return <section className="discovery-similar" aria-labelledby="discovery-similar-title">
    <h2 id="discovery-similar-title" className="discovery-section-title">{t.similar}</h2>
    <p className="discovery-help">{t.similarBasis}</p>
    {query.isPending?<State kind="loading" headingLevel={3} title={t.similar} body={t.loading}/>
      :query.isError?<State kind="error" headingLevel={3} title={t.unavailable} body={t.unavailableBody}><Button variant="outline" size="sm" raised onClick={()=>void query.refetch()}>{t.retry}</Button></State>
      :items.length?<ul className="discovery-similar-list">{items.map(item=>{
        const difference=similarDifference(item,current,t,locale);
        return <li key={item.id}><Card className="discovery-similar-item">
          <Link className="discovery-similar-link discovery-link-target" href={`/${locale}/watches/${encodeURIComponent(item.id)}`}>{item.title}</Link>
          <p className="discovery-similar-price">{item.price?exactMoney(item.price.amount,item.price.currency,locale):t.listingPriceUnstated}</p>
          {difference&&<p className="discovery-help">{difference}</p>}
          {item.demo&&<Badge>{t.demo}</Badge>}
        </Card></li>;
      })}</ul>
      :<p className="discovery-help">{t.noSimilar}</p>}
    <p><Link className="discovery-text-link discovery-link-target" href={`/${locale}/watches?${writeSearch(state)}`}>{t.allSimilar}</Link></p>
  </section>;
}
