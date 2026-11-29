'use client';
import { Button, ButtonLink, Card } from '@beirut-time/ui/foundation';
import type { Offer } from '@contracts/contracts-pricing/offers';
import { buyNowApi, watchSummary } from '@/features/buy-now/api';
import orderAr from '@/features/buy-now/ar.json';
import orderEn from '@/features/buy-now/en.json';
import { authenticatedRequest } from '@/features/identity/session';
import { money } from '@/features/pricing/money';
import { useAccessContext } from '@/shell/access-context';
import { useLocale } from '@/shell/locale-context';
import { formatBeirutDateTime, formatNumber } from '../../../packages/ui/src/foundation/numbers';
import { BusinessLoading } from './components';
import { useBusinessRead } from './reads';
import { shopCopy } from './shop-reservations-copy';

type Section={organization:string;shop:string};
type Stock={
  items:{id:string;status:string;facts:{brand?:string|null;model?:string|null;title?:string|null;currency?:string|null;price_minor?:number|null}}[];
  counts:{draft:number;published:number;publication_pending:number};
};
const OFFERS_SHOWN=20,STOCK_SHOWN=6;
const scoped=(path:string,organization:string)=>`${path}?organization_id=${encodeURIComponent(organization)}`;

/** A watch's public name; a staff row never falls back to a reference. */
export function useWatchName(listing:string|null|undefined){
  const locale=useLocale(),t=shopCopy[locale];
  const watch=useBusinessRead({
    queryKey:['business-v2','shop-watch',listing,locale],
    queryFn:()=>buyNowApi.watch(listing??''),
    enabled:!!listing,
  });
  return watch.data?watchSummary(watch.data,locale).name:!listing||watch.isError?t.watchUnavailable:t.watchLoading;
}

export function Failed({message,retry}:{message:string;retry:()=>void}){
  const locale=useLocale(),t=shopCopy[locale];
  return <><p className="bt-text" role="alert">{message}</p><div><Button raised onClick={retry}>{t.retry}</Button></div></>;
}

export function ShopOffers({organization,shop}:Section){
  const locale=useLocale(),t=shopCopy[locale],access=useAccessContext();
  const offers=useBusinessRead({
    queryKey:['business-v2','shop-offers',access.fingerprint,organization],
    queryFn:()=>authenticatedRequest<{items:Offer[]}>(scoped('/api/web/v1/pricing/v1/offers',organization)),
  });
  const waiting=offers.data?.items.filter(offer=>offer.state==='open')??[];
  return <>
    <h2 className="bt-heading">{t.offersTitle}</h2>
    <p className="bt-text">{t.offersIntro.replace('{shop}',()=>shop)}</p>
    {offers.isPending?<BusinessLoading/>
      :offers.isError?<Failed message={t.offersUnavailable} retry={()=>void offers.refetch()}/>
      :waiting.length===0?<p className="bt-text">{t.offersEmpty}</p>
      :<div className="business-grid">{waiting.slice(0,OFFERS_SHOWN).map(offer=><WaitingOffer key={offer.id} offer={offer}/>)}</div>}
    <div><ButtonLink raised variant="outline" href={scoped(`/${locale}/offers`,organization)}>{t.offersOpen}</ButtonLink></div>
  </>;
}

function WaitingOffer({offer}:{offer:Offer}){
  const locale=useLocale(),t=shopCopy[locale],zone=(locale==='ar'?orderAr:orderEn).zone;
  const name=useWatchName(offer.listing_id);
  const time=formatBeirutDateTime(offer.expires_at,locale,zone);
  return <Card className="business-card">
    <h3 className="bt-heading"><bdi>{name}</bdi></h3>
    <p className="bt-text">{t.offerAmount}: <bdi>{money(offer.quote.price_minor,offer.quote.currency,locale)}</bdi></p>
    <p className="bt-text">{t.answerBy.replace('{time}',()=>time)}</p>
  </Card>;
}

export function ShopStock({organization,shop}:Section){
  const locale=useLocale(),t=shopCopy[locale],access=useAccessContext();
  const stock=useBusinessRead({
    queryKey:['business-v2','shop-stock',access.fingerprint,organization],
    queryFn:()=>authenticatedRequest<Stock>(scoped('/api/web/v1/catalog/v1/seller/listings',organization)),
  });
  const published=stock.data?.items.filter(item=>item.status==='published').slice(0,STOCK_SHOWN)??[];
  const counts=stock.data?.counts;
  const tally:[string,number][]=counts?[[t.published,counts.published],[t.drafts,counts.draft]]:[];
  if(counts?.publication_pending)tally.push([t.publishing,counts.publication_pending]);
  return <>
    <h2 className="bt-heading">{t.stockTitle}</h2>
    <p className="bt-text">{t.stockIntro.replace('{shop}',()=>shop)}</p>
    {stock.isPending?<BusinessLoading/>
      :stock.isError?<Failed message={t.stockUnavailable} retry={()=>void stock.refetch()}/>
      :tally.every(([,count])=>count===0)?<p className="bt-text">{t.stockEmpty}</p>
      :<>
        <p className="bt-text">{tally.map(([label,count])=>`${label}: ${formatNumber(count,locale)}`).join(' · ')}</p>
        {published.length>0&&<div className="business-grid">{published.map(({id,facts})=><Card key={id} className="business-card">
          <h3 className="bt-heading"><bdi>{[facts.brand,facts.model].filter(Boolean).join(' ')||facts.title||t.watchUnavailable}</bdi></h3>
          <p className="bt-text">{facts.currency==='USD'&&typeof facts.price_minor==='number'
            ?<>{t.listedPrice}: <bdi>{money(facts.price_minor,'USD',locale)}</bdi></>:t.noListedPrice}</p>
        </Card>)}</div>}
        {published.length>0&&stock.data.counts.published>published.length&&<p className="bt-text">{t.stockMore}</p>}
      </>}
    <div><ButtonLink raised variant="outline" href={scoped(`/${locale}/seller/listings`,organization)}>{t.stockOpen}</ButtonLink></div>
  </>;
}

export function ShopCareJobs({organization,shop}:Section){
  const locale=useLocale(),t=shopCopy[locale];
  return <>
    <h2 className="bt-heading">{t.jobsTitle}</h2>
    <p className="bt-text">{t.jobsIntro.replace('{shop}',()=>shop)}</p>
    <div><ButtonLink raised variant="outline" href={scoped(`/${locale}/business/work`,organization)}>{t.jobsOpen}</ButtonLink></div>
  </>;
}
