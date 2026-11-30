'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Avatar, ImageFrame, Button, ButtonLink, Card, State, formatNumber, formatDate, placeName } from '@beirut-time/ui/foundation';
import { PageFrame, PageHeader, PageBody, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { BusinessName, hasBusinessNote } from '@/shell/business-name';
import { ApiError } from '@/lib/api/client';
import { useOpenCases, useSellerRead, useSellerRefresh } from './read';
import { usePageRead } from '@/lib/page-speed/read';
import { copy } from './copy';
import { SellerStock } from './stock';

export default function SellerProfile({id}:{id:string}) {
 const locale=useLocale(), t=copy[locale];
 // Kept here so a permission re-check does not send the visitor back to the first watches.
 const [cursor,setCursor]=useState('');
 const read=useSellerRead(id,1);
 const query=usePageRead(read);
 useSellerRefresh(query.refetch,read!==null);
 const data=query.data;
 const identity=!query.isError && !query.isFetching && data?.state==='ready'?data.identity:null;
 const hidden=query.error instanceof ApiError?query.error.status===403:data?.state==='denied';
 // A person who sells privately is never named, whatever the record answers.
 const name=identity?.kind==='private'?t.private:identity?.name??'';
 const sales=data?.sales.state==='ready'?data.sales.released_count:null;
 const ratings=data?.reviews.state==='ready'?data.reviews.distribution:null;
 // Staff only: open Trust & safety cases on this seller. Everyone else is answered none.
 const cases=useOpenCases(identity?{kind:'user',id}:null);

 return <PageFrame><PageHeader title={t.title}/><PageBody>
 {query.isPending||!identity&&query.isFetching?<PageLoading label={t.loading}/>:
 !identity?<State kind="error" title={hidden?t.hiddenTitle:t.failedTitle} body={hidden?t.hiddenBody:t.failedBody}>{hidden?<ButtonLink raised href={`/${locale}/watches`}>{t.browse}</ButtonLink>:<Button raised onClick={()=>void query.refetch()}>{t.retry}</Button>}</State>:
 <>
  {cases.length>0 && <p className="discovery-case-strip"><Link className="discovery-text-link discovery-link-target" href={`/${locale}/operations/moderation?case=${encodeURIComponent(cases[0]!.id)}`}>{cases.length===1?t.caseStripOne:t.caseStripMany.replace('{n}',formatNumber(cases.length,locale))}</Link></p>}
  <Card className="seller-identity">
   {identity.banner && <ImageFrame src={identity.banner} alt={name} width={960} height={240} placeholder={<span dir="auto">{name}</span>}/>}
   <Avatar name={name} label={name} src={identity.logo}/>
   <div><BusinessName name={name} person={identity.kind==='private'} className="bt-heading"/></div>
   {identity.kind!=='private'&&<p>{t[identity.kind]}</p>}
   {!(identity.kind!=='private'&&hasBusinessNote(name))&&<p>{identity.kind==='private'?t.approvedPrivate:t.approvedBusiness}</p>}
   {identity.kind!=='private'&&identity.city&&<p>{t.city}: <bdi>{placeName(identity.city,locale)}</bdi></p>}
   <p>{t.since} <time dateTime={identity.member_since}>{formatDate(identity.member_since,locale)}</time></p>
  </Card>
  <SellerStock id={id} cursor={cursor} onCursor={setCursor}/>
  <section className="seller-section" aria-labelledby="seller-history">
   <h2 id="seller-history" className="bt-heading">{t.history}</h2>
   <Card>{sales===null&&!ratings?<p>{t.historyNone}</p>:<>
    {sales!==null&&<p>{sales===0?t.salesNone:<>{t.sales}: {formatNumber(sales,locale)}</>}</p>}
    {ratings&&(ratings.every(n=>n===0)?<p>{t.noReviews}</p>:<ul>{ratings.map((n,index)=><li key={index}>{t.stars} {formatNumber(index+1,locale)}: {formatNumber(n,locale)}</li>)}</ul>)}
   </>}</Card>
  </section>
 </>}
 </PageBody></PageFrame>;
}
