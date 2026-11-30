'use client';
import {useEffect,useState} from 'react';
import {usePageRead} from '@/lib/page-speed/read';
import {RefreshCw} from 'lucide-react';
import {formatNumber,AnimatedList,Button,ButtonLink,Card,Segmented,State,RowSkeleton,StatusBadge} from '@beirut-time/ui/foundation';
import type {ActivityView} from '@contracts/contracts-comms/buyer-workspace';
import {ApiError} from '@/lib/api/client';
import {PageHeader,PageFrame} from '@/shell/foundation/page';
import {useLocale} from '@/shell/locale-context';
import {refreshSession,signInHref,useBuyerSession} from './session';
import {activityRead} from './activity-read';
import {formatMinor} from './money';
import {BuyerActions} from './buyer-actions';
import en from './en.json';
import ar from './ar.json';

const views:ActivityView[]=['leading','outbid','won','lost','no_sale','unpaid','released','calendar'];
export default function BuyerWorkspace() {
  const session=useBuyerSession();
  return <BuyerActivity key={session.fingerprint??session.state} session={session}/>;
}
function BuyerActivity({session}:{session:ReturnType<typeof useBuyerSession>}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const [view,setView]=useState<ActivityView>('leading'),[cursor,setCursor]=useState<string|null>(null);
  const [previous,setPrevious]=useState<(string|null)[]>([]);
  const permitted=Boolean(session.state==='authenticated'&&session.signedIn&&session.fingerprint&&!session.organizationId&&session.roles.includes('buyer'));
  const read=permitted?activityRead(session.fingerprint!,view,cursor):null;
  const query=usePageRead(read);
  const {refetch}=query;
  useEffect(()=>{if(!permitted) return;const timer=setInterval(()=>void refetch(),15000);return ()=>clearInterval(timer);},[permitted,refetch]);
  const denied=query.error instanceof ApiError&&[401,403].includes(query.error.status);
  const data=permitted&&!denied?query.data:undefined;
  const date=(instant:string)=>Number.isFinite(Date.parse(instant))?new Intl.DateTimeFormat(locale==='ar'?'ar-LB':'en-LB',{
    dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Beirut'}).format(new Date(instant)):t.missingDate;
  const next=data?.next_cursor??null;
  return <PageFrame>
    <PageHeader title={t.workspace} count={data?.state==='available'&&data.total!==null?formatNumber(data.total,locale):t.intro}
      actions={permitted?<Button busy={query.isFetching} onClick={()=>void query.refetch()}><RefreshCw aria-hidden="true"/>{t.retry}</Button>:undefined}/>
    <Segmented label={t.activityView} value={view} locale={locale} options={views.map(value=>({value,label:t[value]}))}
      onValueChange={value=>{setView(value as ActivityView);setCursor(null);setPrevious([]);}}/>
    {session.state==='restoring'?<Card><State title={t.loading} body={t.signInBody} kind="loading"/><RowSkeleton/></Card>:
      session.state==='unavailable'?<State title={t.unavailable} body={t.retryBody} kind="error"><Button onClick={()=>void refreshSession().catch(()=>{})}>{t.retry}</Button></State>:
      !permitted||denied?<State title={session.signedIn?t.accessDenied:t.signIn} body={t.signInBody}>{!session.signedIn&&<ButtonLink href={signInHref('/buyer',locale)}>{t.account}</ButtonLink>}</State>:
      query.isPending?<Card><State title={t.loading} body={t.intro} kind="loading"/><RowSkeleton/></Card>:
      query.isError&&!data||data?.state==='unavailable'?<State title={t.unavailable} body={t.retryBody} kind="error"><Button onClick={()=>void query.refetch()}>{t.retry}</Button><Button variant="outline" onClick={()=>{if(cursor===null) void query.refetch();setCursor(null);setPrevious([]);}}>{t.firstPage}</Button></State>:
      data?<>
        {query.isError&&<State title={t.refreshFailed} body={t.retryBody} kind="error"><Button onClick={()=>void query.refetch()}>{t.retry}</Button></State>}
        <Card><AnimatedList scopeKey={`${session.fingerprint}:${view}:${cursor}`} className="buyer-activity" items={data.items} getKey={item=>item.auction_id}
          empty={<State title={t.emptyActivity} body={t.browseBody}><ButtonLink href={`/${locale}/watches`}>{t.browse}</ButtonLink></State>}>
          {item=><article className="buyer-activity-row">
            <StatusBadge tone={'state' in item&&item.state==='released'?'success':'neutral'}>{t['state' in item?item.state:item.status]}</StatusBadge>
            {item.is_demo&&<StatusBadge>{t.demo}</StatusBadge>}
            <p className="buyer-reference"><bdi>{item.auction_id}</bdi></p>
            <dl><div><dt>{t.currentPrice}</dt><dd><bdi>{'current_price_minor' in item?formatMinor(item.current_price_minor,'USD',locale):item.final_minor===null?t.unknownTotal:formatMinor(item.final_minor,'USD',locale)}</bdi></dd></div>
              <div><dt>{'ends_at' in item?t.ends:t.ended}</dt><dd>{date('ends_at' in item?item.ends_at:item.ended_at)}</dd></div>
              {'starts_at' in item&&<div><dt>{t.starts}</dt><dd>{date(item.starts_at)}</dd></div>}</dl>
            <div className="proxy-actions">{'current_price_minor' in item?<>
              <ButtonLink href={`/${locale}/watches/${encodeURIComponent(item.listing_id)}`}>{t.viewAuction}</ButtonLink>
              <ButtonLink variant="outline" href={`/${locale}/buyer/auctions/${encodeURIComponent(item.listing_id)}`}>{t.privateMaximum}</ButtonLink>
            </>:item.next_action==='contact_support'?<ButtonLink href={`/${locale}/inbox`}>{t.supportInbox}</ButtonLink>:item.order_id?<ButtonLink href={`/${locale}/checkout/${encodeURIComponent(item.order_id)}`}>{t.reviewOrder}</ButtonLink>:
              <ButtonLink href={`/${locale}/watches/${encodeURIComponent(item.listing_id)}`}>{t.viewAuction}</ButtonLink>}</div>
            {'state' in item&&item.state==='won'&&!item.order_id&&<p>{t.allocationPending}</p>}
            {'state' in item&&<p className="buyer-note">{item.completed_sale?t.completedSale:t.notCompletedSale}</p>}
          </article>}
        </AnimatedList></Card>
        <nav className="proxy-actions" aria-label={t.pagination}>
          <Button variant="outline" disabled={!previous.length||query.isFetching} onClick={()=>{setCursor(previous[previous.length-1]);setPrevious(previous.slice(0,-1));}}>{t.previousPage}</Button>
          <Button variant="outline" disabled={!next||query.isFetching} onClick={()=>{if(next){setPrevious([...previous,cursor]);setCursor(next);}}}>{t.nextPage}</Button>
        </nav>
      </>:null}
    {permitted&&!denied&&<BuyerActions key={session.fingerprint} fingerprint={session.fingerprint!}/>}
    <footer className="buyer-foot"><ButtonLink variant="outline" href={`/${locale}/checkout`}>{t.reviewRequests}</ButtonLink><ButtonLink variant="outline" href={`/${locale}/watches`}>{t.browse}</ButtonLink></footer>
  </PageFrame>;
}
