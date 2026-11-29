'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, type MouseEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AnimatedList, Button, ButtonLink, Card, RowSkeleton, State, StatusBadge } from '@beirut-time/ui/foundation';
import type { BuyerWorkspace as Workspace } from '@contracts/contracts-comms/buyer-workspace';
import type { Notice } from '@contracts/contracts-comms/inbox';
import type { Locale } from '@beirut-time/i18n';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import { inboxBase, inboxRead } from '@/features/inbox/reads';
import { discoveryApi } from '@/features/discovery/api';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { authenticatedRequest,refreshSession,signInHref,useBuyerSession } from './session';
import { formatMinor } from './money';
import { createTurns, noticePlace } from './notice-open';
import en from './en.json';
import ar from './ar.json';

type Copy = typeof en;
const copyFor = (locale:Locale):Copy => locale==='ar'?ar:en;
/** A notice opens the record its service names now, after that service checks the
 * reader may still see it. Without one, or when it is refused, Inbox opens. A
 * late answer is ignored once another notice was pressed, the card has gone or
 * the signed-in access has changed. */
function useNoticeOpener(scope:string,locale:Locale) {
  const router=useRouter(), turns=useRef(createTurns());
  useEffect(()=>{const held=turns.current;return()=>held.drop();},[scope]);
  return (notice:Notice,event:MouseEvent)=>{
    if(!notice.destination||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    const current=turns.current.take();
    const go=(place:string)=>{if(current())router.push(place);};
    void authenticatedRequest<{url:string}>(`${inboxBase}/${notice.id}/destination`,{accessFingerprint:scope})
      .then(({url})=>go(noticePlace(url,locale)))
      .catch(()=>go(`/${locale}/inbox`));
  };
}

/** The person's unread notices, newest first, each opening its own page, with
 * the unread count and a way to Inbox. It is the Inbox's own read, so Inbox
 * opens on the same list with no second wait. Shared by every start point. */
export function UnreadNotices({scope,locale}:{scope:string;locale:Locale}) {
  const t=copyFor(locale), inbox=usePageRead(inboxRead(scope,null)), openNotice=useNoticeOpener(scope,locale);
  const date=(instant:string)=>new Intl.DateTimeFormat(locale==='ar'?'ar-LB':'en-LB',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Beirut'}).format(new Date(instant));
  const unread=(inbox.data?.items ?? []).filter(notice=>!notice.read_at&&!notice.cleared_at).sort((a,b)=>b.event_time.localeCompare(a.event_time));
  const count=inbox.data?.unread_count ?? unread.length;
  return <Card className="buyer-notices"><h2 className="buyer-section-title">{t.notices}</h2>
    {inbox.isPending?<div role="status" aria-label={t.loading}><RowSkeleton/></div>:
      inbox.isError?<p className="buyer-note">{t.noticesUnavailable}</p>:<>
        <p className="buyer-note">{count?t.unreadCount.replace('{count}',new Intl.NumberFormat(locale==='ar'?'ar-LB':'en-LB').format(count)):t.noNotices}</p>
        {unread.length>0&&<ul className="buyer-activity">{unread.map(notice=><li key={notice.id} className="buyer-activity-row">
          <Link href={`/${locale}/inbox`} onClick={event=>openNotice(notice,event)}>{t[`notice_${notice.kind}` as const]}</Link>
          <p className="buyer-note"><time dateTime={notice.event_time}>{date(notice.event_time)}</time>{notice.sample&&<> · {t.demoNotice}</>}</p>
        </li>)}</ul>}
      </>}
    <Link href={`/${locale}/inbox`}>{t.openInbox}</Link>
  </Card>;
}

/** The watch a record is about, by its public name. Until that answers, or when
 * the listing is no longer public, the card says Watch and never a record number. */
function WatchName({listingId,locale}:{listingId:string;locale:Locale}) {
  const watch=useQuery({queryKey:['L06','watch-name',listingId],queryFn:({signal})=>discoveryApi.detail(listingId,signal),retry:false,staleTime:300000});
  return <p className="buyer-item-name"><bdi>{watch.data?.title || copyFor(locale).aWatch}</bdi></p>;
}

/** The one way round a My buying that cannot load: a single Try again, the
 * support reference when the answer carried one, and the two places a buyer can
 * still reach their bids and orders. */
function Recovery({locale,reference,onRetry}:{locale:Locale;reference:string|null;onRetry:()=>void}) {
  const t=copyFor(locale);
  return <State kind="error" title={t.unavailable} body={t.keepGoing}>
    <Button size="sm" onClick={onRetry}>{t.retry}</Button>
    {reference&&<p className="buyer-note">{t.support}: <bdi>{reference}</bdi></p>}
    <p className="buyer-note"><Link href={`/${locale}/checkout`}>{t.reservations}</Link> · <Link href={`/${locale}/inbox`}>{t.inbox}</Link></p>
  </State>;
}

/** My buying: what needs the buyer now comes first, a reservation waiting for
 * payment, then their live bids with their status, then their unread notices. */
export default function BuyerWorkspace() {
  const locale=useLocale(), t=copyFor(locale);
  const session=useBuyerSession();
  const permitted=Boolean(session.state==='authenticated'&&session.signedIn&&session.fingerprint&&!session.organizationId&&session.roles.includes('buyer'));
  const query=useQuery({queryKey:['L06','buyer-workspace',session.fingerprint], enabled:permitted,
    queryFn:({signal})=>authenticatedRequest<Workspace>('/api/web/v1/communications/v1/buyer-workspace',{signal,accessFingerprint:session.fingerprint!}),refetchInterval:15000});
  const date=(instant:string)=>new Intl.DateTimeFormat(locale==='ar'?'ar-LB':'en-LB',{
    dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Beirut'}).format(new Date(instant));
  // Read only the current access partition; no prior-owner placeholderData.
  const data=permitted?query.data:undefined;
  const reference=query.error instanceof ApiError&&query.error.requestId?query.error.requestId:null;
  return <div className="buyer-workspace"><PageFrame>
    <PageHeader title={t.workspace} count={t.intro}
      actions={data&&!query.isError?<Button variant="outline" size="sm" busy={query.isFetching} onClick={()=>void query.refetch()}>{t.refresh}</Button>:undefined}/>
    <PageBody>
    {session.state==='restoring'?<State kind="loading" title={t.loading} body={t.signInBody}/>:session.state==='unavailable'?<Recovery locale={locale} reference={null} onRetry={()=>void refreshSession().catch(()=>{})}/>:!permitted?<State title={session.signedIn?t.accessDenied:t.signIn} body={t.signInBody}>{!session.signedIn&&<ButtonLink href={signInHref('/buyer',locale)}>{t.account}</ButtonLink>}</State>:
      query.isPending?<div className="buyer-columns" role="status" aria-label={t.loading}><Card><RowSkeleton/><RowSkeleton/></Card><Card><RowSkeleton/><RowSkeleton/></Card></div>:
      query.isError?<Recovery locale={locale} reference={reference} onRetry={()=>void query.refetch()}/>:
      data?<div className="buyer-columns">
        <Card className="buyer-reservations"><h2 className="buyer-section-title">{t.reservations}</h2>
          {data.reservations.state==='unavailable'?<p className="buyer-note">{t.unavailable}</p>:
            <AnimatedList scopeKey={`reservations:${session.fingerprint}`} className="buyer-activity" items={data.reservations.items} getKey={reservation=>reservation.reservation_id} empty={<p className="buyer-note">{t.emptyReservations}</p>}>
              {reservation=><article className="buyer-activity-row">
                <div className="buyer-item-head"><StatusBadge tone="warning">{t[reservation.state]}</StatusBadge>{reservation.is_demo&&<StatusBadge>{t.demo}</StatusBadge>}</div>
                <WatchName listingId={reservation.listing_id} locale={locale}/>
                <p>{reservation.total_minor===null?t.unknownTotal:<bdi>{formatMinor(reservation.total_minor,reservation.currency,locale)}</bdi>}</p>
                <p className="buyer-note">{reservation.expires_at?<>{t.expires} <time dateTime={reservation.expires_at}>{date(reservation.expires_at)}</time></>:t.unknownExpiry}</p>
                <ButtonLink size="sm" href={`/${locale}/checkout/${encodeURIComponent(reservation.reservation_id)}`}>{reservation.payment_available?t.payNow:t.reviewReservation}</ButtonLink>
                {!reservation.payment_available&&<p className="buyer-note">{t.paymentUnavailable}</p>}
              </article>}
            </AnimatedList>}
          {data.reservations.next_cursor&&<p className="buyer-note">{t.more}</p>}
          <p className="buyer-note">{t.pendingNotice} <Link href={`/${locale}/checkout`}>{t.reviewRequests}</Link></p>
        </Card>
        <Card className="buyer-bids"><h2 className="buyer-section-title">{t.activeBids}</h2>
          {data.bids.state==='unavailable'?<p className="buyer-note">{t.unavailable}</p>:
            <AnimatedList scopeKey={`bids:${session.fingerprint}`} className="buyer-activity" items={data.bids.items} getKey={bid=>bid.auction_id} empty={<p className="buyer-note">{t.emptyBids}</p>}>
              {bid=><article className="buyer-activity-row">
                <div className="buyer-item-head"><StatusBadge tone={bid.status==='leading'?'success':'warning'}>{t[bid.status]}</StatusBadge>{bid.is_demo&&<StatusBadge>{t.demo}</StatusBadge>}</div>
                <WatchName listingId={bid.listing_id} locale={locale}/>
                <dl><div><dt>{t.currentPrice}</dt><dd><bdi>{formatMinor(bid.current_price_minor,bid.currency,locale)}</bdi></dd></div>
                  <div><dt>{t.ends}</dt><dd><time dateTime={bid.ends_at}>{date(bid.ends_at)}</time></dd></div></dl>
                <div className="proxy-actions"><ButtonLink size="sm" variant="outline" href={`/${locale}/watches/${encodeURIComponent(bid.listing_id)}`}>{t.viewAuction}</ButtonLink>
                  <Link href={`/${locale}/buyer/auctions/${encodeURIComponent(bid.listing_id)}`}>{t.privateMaximum}</Link></div>
              </article>}
            </AnimatedList>}
          {data.bids.next_cursor&&<p className="buyer-note">{t.more}</p>}
        </Card>
        <UnreadNotices scope={session.fingerprint!} locale={locale}/>
      </div>:null}
    <footer className="buyer-foot"><p>{t.resultsUnavailable}</p><Link href={`/${locale}/watches`}>{t.browse}</Link></footer>
    </PageBody>
  </PageFrame></div>;
}
