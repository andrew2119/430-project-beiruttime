'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Badge, Button, ButtonLink, Card, State, formatNumber, placeName as placeInLocale } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { useOpenCases } from '@/features/seller-profile/read';
import { discoveryApi } from './api';
import { assuranceLine, exactMoney, saleStateLabel } from './url-state';
import { WatchHistory } from './history';
import { SimilarWatches, placeName } from './similar';
import SellerView from './seller-view';
import { Gallery } from './photo';
import { shownAsWritten } from './seller-words';
import { AuctionSummary } from './search-view';
import { WatchSlots } from './watch-slots';
import LiveAuction from '../live-bids/live-auction';
import en from './en.json';
import ar from './ar.json';

type Copy=typeof en;
/** The strip staff see above a listing or seller with open trust cases; it links to the first one. */
export function CaseStrip({cases,locale,t}:{cases:{id:string}[];locale:'en'|'ar';t:Pick<Copy,'caseStripOne'|'caseStripMany'>}) {
  if(!cases.length)return null;
  const text=cases.length===1?t.caseStripOne:t.caseStripMany.replace('{n}',formatNumber(cases.length,locale));
  return <p className="discovery-case-strip"><Link className="discovery-text-link discovery-link-target" href={`/${locale}/operations/moderation?case=${encodeURIComponent(cases[0]!.id)}`}>{text}</Link></p>;
}

/**
 * One watch: the photo, then the price with what has been checked, the key facts and the way to buy it,
 * then what the seller states about it, with similar watches last. On a desktop
 * the buy box holds the right column and stays in view for a fixed price or an
 * offer; an auction box is taller and scrolls with the page. On a phone a slim
 * bar at the bottom keeps the price and the main action one tap away whenever
 * the buy box itself is off screen, so it never covers it.
 */
export default function WatchView({id}:{id:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const query=useQuery({queryKey:['discovery','public','watch',id],queryFn:({signal})=>discoveryApi.detail(id,signal),retry:false,refetchInterval:15000,refetchOnWindowFocus:true,staleTime:0});
  const cases=useOpenCases(query.data?{kind:'listing',id:query.data.id}:null);
  const [buyBox,setBuyBox]=useState<HTMLElement|null>(null),[buyInView,setBuyInView]=useState(false);
  useEffect(()=>{
    if(!buyBox||typeof IntersectionObserver==='undefined')return;
    const observer=new IntersectionObserver(([entry])=>setBuyInView(!!entry?.isIntersecting));
    observer.observe(buyBox);
    return ()=>observer.disconnect();
  },[buyBox]);
  if(query.isPending)return <PageLoading label={t.watchLoading}/>;
  const denied=query.error instanceof ApiError&&query.error.status===403;
  const watch=query.data,notFound=query.error instanceof ApiError&&query.error.status===404;
  // A failed availability refresh must not retain a purchase affordance.
  if(query.isError||!watch)return <PageFrame><PageHeader title={denied?t.denied:notFound?t.listingUnavailable:t.unavailable}/><PageBody>
    <State kind="error" title={denied?t.denied:notFound?t.listingUnavailable:t.unavailable} body={denied?t.deniedBody:notFound?t.listingUnavailableBody:t.unavailableBody}><Button variant="outline" size="sm" raised onClick={()=>void query.refetch()}>{t.retry}</Button></State>
    <p><Link className="discovery-text-link discovery-link-target" href={`/${locale}/watches`}>{t.back}</Link></p>
  </PageBody></PageFrame>;
  const assurance=watch.assurance;
  const includedLabels:Record<string,string>={box:t.box,papers:t.papers,links:t.links};
  const assuranceTitle=assuranceLine(assurance,t);
  const assuranceBody=assurance.kind!=='official_business'?t.privateBody:assurance.status==='onboarded'?t.officialBody:t.officialUnknownBody;
  const ways=watch.sale_mode==='auction'?[t.wayAuction]:watch.sale_mode==='offer'?[t.wayOffer]:[t.wayBuyNow,t.wayOffer];
  const city=placeInLocale(placeName(watch.location),locale,'');
  const price=watch.price?exactMoney(watch.price.amount,watch.price.currency,locale):t.listingPriceUnstated;
  const available=watch.sale_state==='available';
  const mode=t[watch.sale_mode];
  const action=watch.sale_mode==='auction'?t.buyBarAuction:watch.sale_mode==='offer'?t.buyBarOffer:t.buyBarFixed;
  // A private seller is named by kind only, as in the seller box below.
  const seller=watch.seller;
  const sellerName=!seller?null:seller.kind==='private'?t.private:<><bdi>{seller.display_name}</bdi> · {seller.kind==='dealer'?t.dealer:t.brandSeller}</>;
  const year=watch.year?formatNumber(watch.year,locale,{useGrouping:false}):null;
  return <PageFrame>
    <PageHeader lead={<Link className="discovery-back discovery-text-link discovery-link-target" href={`/${locale}/watches`}><span className="direction-arrow" aria-hidden="true">←</span>{t.back}</Link>} title={watch.title} count={<>{watch.brand} · <bdi dir="ltr">{watch.model}</bdi>{city&&<> · {city}</>}</>}/>
    <PageBody>
      {watch.demo&&<p className="notice">{t.demo}</p>}
      <CaseStrip cases={cases} locale={locale} t={t}/>
      <div className="discovery-watch">
        <div className="discovery-watch-gallery"><Gallery photos={watch.photos} title={watch.title} unavailable={watch.media_state==='unavailable'}/></div>
        <section ref={setBuyBox} id="watch-actions" className="discovery-buy" data-sale={watch.sale_mode} aria-labelledby="discovery-buy-title">
          <Card className="discovery-buy-summary">
            <h2 id="discovery-buy-title" className="discovery-section-title">{t.saleNow}</h2>
            {watch.sale_mode==='auction'?<AuctionSummary id={watch.id} className="discovery-sale-line" bidHref="#discovery-live-auction"/>:<><p className="discovery-help">{t.listingPrice}</p>
            <p className="discovery-buy-price">{price}</p></>}
            <Badge tone={available?'success':'neutral'} className="discovery-buy-state">{mode} · {saleStateLabel(watch.sale_state,t)}</Badge>
            <div className="discovery-buy-checked"><p><strong>{assuranceTitle}</strong></p><p className="discovery-help">{assuranceBody}</p></div>
            {available&&<ul className="discovery-buy-ways">{ways.map(way=><li key={way}>{way}</li>)}</ul>}
            {watch.sale_mode==='auction'&&<p><Link className="discovery-text-link discovery-link-target" href={`/${locale}/auction-policy?listing_id=${encodeURIComponent(watch.id)}`}>{t.auctionRules}</Link></p>}
            <dl className="discovery-buy-facts">
              <div><dt>{t.brand}</dt><dd><bdi>{watch.brand}</bdi></dd></div>
              <div><dt>{t.modelName}</dt><dd><bdi>{watch.model}</bdi></dd></div>
              <div className="discovery-buy-fact-wide"><dt>{t.condition}</dt><dd><bdi>{watch.condition||t.notStated}</bdi></dd></div>
              {year&&<div><dt>{t.year}</dt><dd>{year}</dd></div>}
              {city&&<div><dt>{t.city}</dt><dd><bdi>{city}</bdi></dd></div>}
              {sellerName&&<div><dt>{t.seller}</dt><dd>{sellerName}</dd></div>}
            </dl>
          </Card>
          {available&&<WatchSlots key={watch.id} id={watch.id} locale={locale}/>}
          <p className="discovery-help">{t.actionsUnavailable}</p>
        </section>
        {watch.sale_mode==='auction'&&<div id="discovery-live-auction" className="discovery-watch-auction"><WatchSlots key={`result:${watch.id}`} id={watch.id} locale={locale} outcome/><LiveAuction key={watch.id} listingId={watch.id}/></div>}
        <div className="discovery-watch-info">
          <Card className="discovery-detail-section"><h2 className="discovery-section-title">{t.details}</h2>{shownAsWritten([watch.description,watch.condition,...Object.values(watch.component_wear??{}),...watch.modified_parts],locale)&&<p className="discovery-help">{t.sellerWords}</p>}{watch.description&&<p><bdi>{watch.description}</bdi></p>}<dl className="discovery-facts">{watch.reference&&!/^DEMO-WATCH-\d+$/.test(watch.reference)&&<div><dt>{t.reference}</dt><dd><bdi dir="ltr">{watch.reference}</bdi></dd></div>}{year&&<div><dt>{t.year}</dt><dd>{year}</dd></div>}<div><dt>{t.condition}</dt><dd><bdi>{watch.condition||t.notStated}</bdi></dd></div>{Object.entries(watch.component_wear??{}).map(([component,wear])=><div key={component}><dt>{t[component as 'case'|'dial'|'crystal'|'bracelet'|'movement']}</dt><dd><bdi>{wear||t.notStated}</bdi></dd></div>)}<div><dt>{t.included}</dt><dd>{watch.included_items.length?watch.included_items.map(item=>(includedLabels[item]??item)).join(' · '):t.notStated}</dd></div></dl>
            <p className="discovery-help">{watch.no_documents===true?t.noDocuments:watch.no_documents===false?t.papers:t.documentsUnknown}</p></Card>
          <Card className="discovery-detail-section"><h2 className="discovery-section-title">{t.modifications}</h2><p>{watch.modified?t.modified:t.notModified}</p>{watch.modified&&<ul>{watch.modified_parts.map((part,index)=><li key={index}><bdi>{part}</bdi></li>)}</ul>}</Card>
          <SellerView key={watch.id} id={watch.id}/>
          <Card className="discovery-detail-section"><WatchHistory key={`${watch.id}:${watch.revision}:${watch.history_revision}`} watch={watch}/></Card>
        </div>
      </div>
      <SimilarWatches id={watch.id} brand={watch.brand} current={watch}/>
      <aside className="discovery-buy-bar" data-buy-in-view={buyInView||undefined} aria-label={t.buyBarLabel}>
        <p className="discovery-buy-bar-price"><span className="discovery-help">{available?mode:saleStateLabel(watch.sale_state,t)}</span><strong>{price}</strong></p>
        {available&&<ButtonLink size="sm" raised href="#watch-actions">{action}</ButtonLink>}
      </aside>
    </PageBody>
  </PageFrame>;
}
