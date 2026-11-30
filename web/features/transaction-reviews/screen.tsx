'use client';
import './reviews.css';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, ButtonLink, Card, CardHead, RowSkeleton, State, formatDate, formatNumber } from '@beirut-time/ui/foundation';
import { refreshSession, useSession, useSessionState, signInHref } from '@/features/identity/session';
import { usePageRead } from '@/lib/page-speed/read';
import { useLocale } from '@/shell/locale-context';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { localizePath } from '@/shell/paths';
import { ownReviewsRead, releasedPurchasesRead, releasedWatchRead, sellerReviewsRead, sendReview, type OwnReview, type ReleasedPurchase } from './api';
import { copy, type Copy } from './copy';
import { ReviewForm, sellerOf } from './form';
import { PublicReviews } from './public';

type Locale='en'|'ar';

/** One seller's public reviews when an address names a seller, and the signed-in buyer's own purchases to rate. */
export default function ReviewsScreen({seller}:{seller:string|null}) {
  const locale:Locale=useLocale()==='ar'?'ar':'en', t=copy[locale];
  return <PageFrame>
    <PageHeader title={seller?t.sellerTitle:t.title} count={t.lead}/>
    <PageBody>
      {seller&&<SellerReviews key={seller} seller={seller} locale={locale} t={t}/>}
      <Rate seller={seller} locale={locale} t={t}/>
    </PageBody>
  </PageFrame>;
}

function SellerReviews({seller,locale,t}:{seller:string;locale:Locale;t:Copy}) {
  const [page,setPage]=useState(1);
  const read=usePageRead(sellerReviewsRead(seller,page),{keep:true});
  return <>
    {read.data?<PublicReviews data={read.data} onPage={setPage}/>
      :<Card>{read.isError?<State kind="error" title={t.listFailed} body={t.listFailedBody}><Button raised onClick={()=>void read.refetch()}>{t.retry}</Button></State>
        :<div role="status" aria-label={t.loading}><RowSkeleton media="none"/><RowSkeleton media="none"/></div>}</Card>}
    <div className="transaction-reviews-pages"><ButtonLink raised href={localizePath(`/sellers/${encodeURIComponent(seller)}`,locale)}>{t.sellerPage}</ButtonLink></div>
  </>;
}

function Rate({seller,locale,t}:{seller:string|null;locale:Locale;t:Copy}) {
  const session=useSession(), state=useSessionState();
  if(session)return <Purchases key={session.access_fingerprint} owner={session.access_fingerprint} actor={session.principal.actor.subject_id} seller={seller} locale={locale} t={t}/>;
  const back=seller?`/reviews?seller=${encodeURIComponent(seller)}`:'/reviews';
  return <Card>{state==='restoring'?<State kind="loading" title={t.sessionLoading}/>
    :state==='unavailable'?<State kind="error" title={t.sessionUnavailable} body={t.sessionUnavailableBody}><Button raised onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State>
    :<State title={t.signIn} body={t.signInBody}>
      <ButtonLink raised href={signInHref(back,locale)}>{t.signInAction}</ButtonLink>
      {!seller&&<ButtonLink raised href={localizePath('/watches',locale)}>{t.browse}</ButtonLink>}
    </State>}</Card>;
}

function Purchases({owner,actor,seller,locale,t}:{owner:string;actor:string;seller:string|null;locale:Locale;t:Copy}) {
  const read=usePageRead(releasedPurchasesRead(owner)), cache=useQueryClient();
  // A purchase with a sent review stays until its buyer reloads it: the answer may be missing after the list stops offering it.
  const [sent,setSent]=useState<ReleasedPurchase[]>([]);
  const offered=read.data?.items;
  const items=offered&&[...offered,...sent.filter(held=>!offered.some(item=>item.purchase_id===held.purchase_id))].filter(item=>!seller||sellerOf(item)===seller||item.seller_id===seller);
  // One read answers for the whole list: a read for each purchase would crowd the service's sign-in check.
  // The service takes 200 purchases. The listed ones come first, at most 100; any left out is a sent card that keeps its form.
  const own=usePageRead(items?.length?ownReviewsRead(owner,items.slice(0,200).map(item=>item.purchase_id).sort()):null);
  if(!items)return <Card>{read.isError?<State kind="error" title={t.purchasesFailed} body={t.purchasesFailedBody}><Button raised onClick={()=>void read.refetch()}>{t.retry}</Button></State>
    :<div role="status" aria-label={t.purchasesLoading}><RowSkeleton media="none"/></div>}</Card>;
  if(!items.length)return <Card><State title={t.none} body={t.noneBody}/></Card>;
  const others=(list:ReleasedPurchase[],item:ReleasedPurchase)=>list.filter(held=>held.purchase_id!==item.purchase_id);
  return <>{items.map(item=><Purchase key={item.purchase_id} item={item} actor={actor} owner={owner} locale={locale} t={t}
    held={sent.some(held=>held.purchase_id===item.purchase_id)}
    review={own.data&&(own.data.items.find(saved=>saved.purchase_id===item.purchase_id)??null)}
    checked={own.isFetchedAfterMount&&!own.isError} failed={own.isError&&!own.isFetching} onCheck={()=>void own.refetch()}
    onSend={()=>setSent(list=>[...others(list,item),item])}
    onSaved={()=>void cache.invalidateQueries({predicate:query=>query.queryKey[2]==='transaction-reviews.v1'&&query.queryKey[3]==='seller'})}
    onReload={async()=>{
      // The form opens again only on fresh answers, so it never repeats facts the service has just refused.
      // The reviews are read first, so a reviewed purchase never gets its form back.
      // Another card's reload can replace a read under way; only a finished one counts.
      const mine=await own.refetch();
      if(mine.isError||mine.isFetching)return false;
      const list=await read.refetch();
      if(list.isError||list.isFetching)return false;
      setSent(list=>others(list,item));return true;
    }}/>)}</>;
}

function Purchase({item,actor,owner,locale,t,held,review,checked,failed,onCheck,onSend,onSaved,onReload}:{item:ReleasedPurchase;actor:string;owner:string;locale:Locale;t:Copy;held:boolean;review:OwnReview|null|undefined;checked:boolean;failed:boolean;onCheck:()=>void;onSend:()=>void;onSaved:()=>void;onReload:()=>Promise<boolean>}) {
  const watch=usePageRead(item.listing_id?releasedWatchRead(item.listing_id):null);
  // The form opens only once this visit has been told there is no review, and a later failed check never takes it away.
  const [open,setOpen]=useState(false);
  if(!open&&checked&&review===null)setOpen(true);
  if(open&&review)setOpen(false);
  return <Card>
    <CardHead title={<bdi>{watch.data?.title??t.purchase}</bdi>} description={<>{t.completed} <time dateTime={item.released_at}>{formatDate(item.released_at,locale)}</time></>}/>
    {held||(open&&!review)?<ReviewForm purchase={item} actor={actor} transport={command=>sendReview(command,owner)} onSend={onSend} onSaved={onSaved} onReload={onReload}/>
      :review?<div className="transaction-reviews-content">
        <State headingLevel={3} title={t.reviewed} body={<>{t.rating}: {formatNumber(review.rating,locale)} {t.of}<br/><bdi>{review.text}</bdi></>}/>
      </div>
      :failed?<State kind="error" headingLevel={3} title={t.checkFailed} body={t.checkFailedBody}><Button raised onClick={onCheck}>{t.retry}</Button></State>
      :<div role="status" aria-label={t.checking}><RowSkeleton media="none"/></div>}
  </Card>;
}
