'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Avatar, ImageFrame, Button, Card, State, formatNumber } from '@beirut-time/ui/foundation';
import { PageFrame, PageHeader, PageBody, PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { BusinessNote, hasBusinessNote } from '@/shell/business-name';
import { ApiError } from '@/lib/api/client';
import { useOpenCases, useSellerRead, useSellerRefresh } from './read';
import { usePageRead } from '@/lib/page-speed/read';
import { copy } from './copy';
import { replacePageQuery } from '@/lib/page-speed/address';

const PAGE_SIZE=20;

/**
 * A seller's public page: who they are, their released sales and reviews, then
 * their available listings with the page controls under the list. Only the error
 * box offers to try again; a page control that cannot move is shown greyed.
 */
export default function SellerProfile({id,initialPage=1}:{id:string;initialPage?:number}) {
 const locale=useLocale(), t=copy[locale];
 const [page,setPage]=useState(initialPage);
 const [retrying,setRetrying]=useState(false);
 const [knownTotal,setKnownTotal]=useState(0);
 const changePage=(next:number)=>{replacePageQuery({page:String(next)});setRetrying(false);setPage(next);};
 const read=useSellerRead(id,page);
 const query=usePageRead(read);
 useSellerRefresh(query.refetch,read!==null);
 const data=query.data;
 const busy=query.isPending || query.isFetching;
 const identity=!query.isError && !query.isFetching && data?.state==='ready'?data.identity:null;
 const cases=useOpenCases(identity?{kind:'user',id}:null);
 const state=(value:string)=>value==='denied'?t.denied:value==='pending'?t.pending:value==='stale'?t.stale:t.unavailable;
 const failure=query.error instanceof ApiError && query.error.status===403?'denied':query.error instanceof ApiError && query.error.status===409?'stale':data?.state??'unavailable';
 const title=identity?identity.name:busy?t.title:t.pageUnavailable;
 const previousBlocked=busy || page===1;
 const nextBlocked=busy || data?.listings.state!=='ready' || page*PAGE_SIZE>=(data.listings.total??0);
 const total=data?.listings.state==='ready'?data.listings.total??0:null;
 if (total!==null && total!==knownTotal) setKnownTotal(total);
 if (retrying && identity) setRetrying(false);
 // The page controls stay while a page is read, so keyboard focus is not lost.
 const paged=page>1 || (total??knownTotal)>PAGE_SIZE;
 const strip=cases.length===1?t.caseStripOne:t.caseStripMany.replace('{n}',formatNumber(cases.length,locale));

 return <PageFrame><PageHeader title={title} lead={identity?t[identity.kind]:undefined} count={identity && identity.kind!=='private' && hasBusinessNote(identity.name)?<BusinessNote name={identity.name}/>:undefined}/><PageBody>
 {cases.length>0 && <p className="discovery-case-strip"><Link className="discovery-text-link discovery-link-target" href={`/${locale}/operations/moderation?case=${encodeURIComponent(cases[0]!.id)}`}>{strip}</Link></p>}
 {query.isPending && !retrying?<PageLoading label={t.loading}/>:
 !identity || !data?<State kind={busy?'loading':'error'} title={busy?t.loading:state(failure)} body={busy?t.loadingBody:t.recovery}>
  {/* A retry keeps its focused button in place, shown as blocked while it reads. */}
  {(!busy || retrying) && <Button variant="outline" size="sm" ref={node=>{node?.setAttribute('aria-disabled',String(busy));}} onClick={()=>{if (!busy) {setRetrying(true);void query.refetch();}}}>{t.retry}</Button>}
  {data?.operation_id && <p><bdi>{data.operation_id}</bdi></p>}
 </State>:null}
 {identity && data && <><Card>{identity.banner && <ImageFrame src={identity.banner} alt={identity.name} width={960} height={240} placeholder={<span>{identity.name}</span>}/>}<Avatar name={identity.name} label={identity.name} src={identity.logo}/><p>{t[identity.verification]}</p>{identity.city && <p>{t.city}: <bdi>{identity.city}</bdi></p>}<p>{t.since}: <time dateTime={identity.member_since}>{new Intl.DateTimeFormat(locale,{timeZone:'UTC',year:'numeric',month:'long',day:'numeric',numberingSystem:locale==='ar'?'arab':'latn'}).format(new Date(identity.member_since))}</time></p></Card>
 <Card><h2 className="bt-heading">{t.sales}</h2>{data.sales.state==='ready'?<p>{data.sales.released_count===0?t.none:formatNumber(data.sales.released_count,locale)}</p>:<State kind="error" headingLevel={3} title={state(data.sales.state)} body={t.partBody}></State>}</Card>
 <Card><h2 className="bt-heading">{t.reviews}</h2>{data.reviews.state==='ready' && data.reviews.distribution?<>{data.reviews.distribution.every(n=>n===0)?<p>{t.noReviews}</p>:<ul>{data.reviews.distribution.map((n,index)=><li key={index}>{t.stars} {formatNumber(index+1,locale)}: {formatNumber(n,locale)}</li>)}</ul>}</>:<State kind="error" headingLevel={3} title={state(data.reviews.state)} body={t.partBody}></State>}</Card></>}
 {((identity && data) || paged) && <Card><h2 className="bt-heading">{t.listings}</h2>
  {identity && data?(data.listings.state==='ready'?<><p>{t.total}: {formatNumber(data.listings.total,locale)}</p>{data.listings.items.length?<ul className="discovery-history-list">{data.listings.items.map(item=><li key={item.id}><Link className="discovery-text-link discovery-link-target" href={`/${locale}/watches/${encodeURIComponent(item.id)}`}><bdi>{item.title}</bdi></Link></li>)}</ul>:<p>{t.empty}</p>}</>:<State kind="error" headingLevel={3} title={state(data.listings.state)} body={t.partBody}></State>):null}
  {/* The native ref exposes blocked semantics without disabling the focused control. */}
  {paged && <nav className="discovery-pagination" aria-label={t.pages}>
   <Button variant="outline" size="sm" ref={node=>{node?.setAttribute('aria-disabled',String(previousBlocked));}} onClick={()=>{if (!previousBlocked) changePage(page-1);}}>{t.previous}</Button>
   <Button variant="outline" size="sm" ref={node=>{node?.setAttribute('aria-disabled',String(nextBlocked));}} onClick={()=>{if (!nextBlocked) changePage(page+1);}}>{t.next}</Button>
  </nav>}
 </Card>}
 </PageBody></PageFrame>;
}
