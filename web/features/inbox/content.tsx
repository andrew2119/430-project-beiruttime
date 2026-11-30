'use client';
import type { BusinessInbox, BusinessNotice, Inbox, Notice } from '@contracts/contracts-comms/inbox';
import type { Locale } from '@beirut-time/i18n';
import { AnimatedList, Badge, Button, ButtonLink, Card, formatNumber, RowSkeleton, State, Switch, formatDateTime } from '@beirut-time/ui/foundation';
import type { NoticePreferences } from './reads';
import en from './en.json';
import ar from './ar.json';
import { EmailNoticesCard } from './email-link';
export type InboxStatus = 'loading'|'ready'|'denied'|'unavailable';
export type NoticeAction = 'read'|'clear';
/** Where the last try at opening a notice stands: on its way, not reached this time, or a page the web does not serve. */
export type OpenState = 'opening'|'unreached'|'unserved';
export type InboxContentProps = {
  locale:Locale;scope:string;status:InboxStatus;data?:Inbox;preferences?:NoticePreferences;preferencesUnavailable?:boolean;
  pending:boolean;failed:boolean;refused?:boolean;opens?:ReadonlyMap<string,OpenState>;refreshing:boolean;hasPrevious:boolean;
  onRefresh:()=>void;onPrevious:()=>void;onNext:(cursor:string)=>void;
  onPreference:(enabled:boolean)=>void;onMark:(notice:Notice,action:NoticeAction)=>void;onOpen:(notice:Notice)=>void;
  onRetry:()=>void;
};
type Copy = typeof en;
const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ORDER = new RegExp(`^/buying\\?reservation_id=(${ID})$`);
// Exactly the destinations the inbox service sends; anything else stays on the inbox.
const OPENS = new RegExp(`^/(prices\\?quote_id=${ID}|watches/${ID}|buyer|seller/verification|operations/verification|offers|offers\\?organization_id=${ID})$`);
/** The web page a notice's current record opens on, or null when the web serves no such page.
 * A reservation notice opens its order, where the person pays. */
export function noticePath(url:string):string|null {
  const order=ORDER.exec(url);
  if(order)return `/checkout/${order[1]}`;
  return OPENS.test(url)?url:null;
}
/** The one direct action each notice offers, named for what the person does next. */
export function noticeAction(kind:Notice['kind'],copy:Copy):string {
  return {quote_ready:copy.openFeePreview,bid_accepted:copy.openWatch,outbid:copy.bidAgain,reservation_ready:copy.payNow,payment_required:copy.payNow,case_update:copy.openRecord,offer_received:copy.openOffers,offer_accepted:copy.openOffers,offer_declined:copy.openOffers,offer_countered:copy.openOffers}[kind];
}
export function InboxContent({locale,scope,status,data,preferences,preferencesUnavailable,opens,pending,failed,refused,refreshing,hasPrevious,onRefresh,onPrevious,onNext,onPreference,onMark,onOpen,onRetry}:InboxContentProps) {
  const copy=locale==='ar'?ar:en;
  const blocked=pending||failed;
  if(status==='denied') return <State kind="error" title={copy.accessDenied} body={copy.accessDeniedBody}><Button onClick={onRefresh}>{copy.retry}</Button></State>;
  if(status==='loading'&&!data) return <div role="status" aria-label={copy.loading} aria-busy="true"><RowSkeleton/><RowSkeleton/><RowSkeleton/></div>;
  const unavailable=status==='unavailable'?<State kind="error" title={copy.unavailable} body={copy.unavailableBody}><Button busy={refreshing} onClick={onRefresh}>{copy.retry}</Button></State>:null;
  // While the inbox has never loaded, only the message and the retry show: no counts, paging or settings.
  // A later page that fails keeps the full view, so the way back to newer notices stays.
  if(unavailable&&!data&&!hasPrevious) return unavailable;
  return <div className="l22-inbox">
    <Card><Switch label={copy.optionalNotices} hint={preferencesUnavailable?copy.preferencesUnavailable:copy.preferencesInfo} checked={preferences?.optional_enabled??false} disabled={!preferences||preferencesUnavailable||blocked} onCheckedChange={onPreference}/></Card>
    <div className="l22-inbox-actions"><ButtonLink href={`/${locale}/notification-devices`} variant="outline">{copy.deviceNotices}</ButtonLink></div>
    {unavailable}
    {refused&&<State kind="error" title={copy.actionRefused} body={copy.actionRefusedBody}><Button onClick={onRefresh}>{copy.refreshInbox}</Button></State>}
    {failed&&<State kind="error" title={copy.actionUncertain} body={copy.actionUncertainBody}><Button disabled={pending} onClick={onRetry}>{copy.retrySameAction}</Button></State>}
    {pending&&<p role="status" className="bt-text">{copy.pending}</p>}
    <div className="l22-inbox-actions"><p className="bt-text">{copy.total}: <span className="bt-number">{formatNumber(data?.total_count,locale)}</span> · {copy.unread}: <span className="bt-number">{formatNumber(data?.unread_count,locale)}</span></p><Button variant="outline" busy={refreshing} onClick={onRefresh}>{copy.refreshInbox}</Button></div>
    {data&&<AnimatedList scopeKey={scope} items={data.items} getKey={notice=>notice.id} empty={<Card><State title={copy.emptyInbox} body={copy.emptyInboxBody}/></Card>}>
      {notice=>{const open=opens?.get(notice.id);return <Card><article className="l22-inbox-notice" aria-labelledby={`notice-${notice.id}`}>
        <div className="l22-inbox-actions"><Badge>{notice.required?copy.required:copy.optional}</Badge><span className="bt-text">{notice.read_at?copy.read:copy.unread}</span></div>
        <h2 id={`notice-${notice.id}`} className="bt-heading">{copy[notice.kind]}</h2>
        {notice.sample&&<p className="bt-text">{copy.sampleNotice}</p>}
        <p className="bt-text">{copy.eventTime}: <time dateTime={notice.event_time}>{formatDateTime(notice.event_time,locale)}</time></p>
        {open==='unreached'&&<p role="status" className="bt-text">{copy.openFailed}</p>}
        <div className="l22-inbox-actions">{notice.destination&&open!=='unserved'?<Button busy={open==='opening'} disabled={blocked} onClick={()=>onOpen(notice)}>{noticeAction(notice.kind,copy)}</Button>:<p className="bt-text">{copy.linkUnavailable}</p>}{!notice.read_at&&<Button variant="outline" disabled={blocked} onClick={()=>onMark(notice,'read')}>{copy.markRead}</Button>}<Button variant="outline" disabled={blocked} onClick={()=>onMark(notice,'clear')}>{copy.clearNotice}</Button></div>
      </article></Card>;}}
    </AnimatedList>}
    <nav className="l22-inbox-actions" aria-label={copy.pages}><Button variant="outline" disabled={!hasPrevious||blocked||refreshing} onClick={onPrevious}>{copy.previousPage}</Button><Button variant="outline" disabled={!data?.next_cursor||blocked||refreshing} onClick={()=>{if(data?.next_cursor)onNext(data.next_cursor);}}>{copy.loadMore}</Button></nav>
    <EmailNoticesCard locale={locale} blocked={blocked}/>
    <Card><section className="l22-inbox-notice" aria-labelledby="inbox-reports"><h2 id="inbox-reports" className="bt-heading">{copy.myReports}</h2><p className="bt-text">{copy.myReportsBody}</p></section></Card>
  </div>;
}

export type BusinessInboxContentProps = {
  locale:Locale;scope:string;organizationId:string;ordinal:number|null;status:InboxStatus;data?:BusinessInbox;
  pending:boolean;failed:boolean;refused?:boolean;refreshing:boolean;hasPrevious:boolean;
  onRefresh:()=>void;onPrevious:()=>void;onNext:(cursor:string)=>void;
  onMark:(notice:BusinessNotice,action:NoticeAction)=>void;onRetry:()=>void;
};
/** One business's shared notices, drawn with the same notice cards as the personal inbox. */
export function BusinessInboxContent({locale,scope,organizationId,ordinal,status,data,pending,failed,refused,refreshing,hasPrevious,onRefresh,onPrevious,onNext,onMark,onRetry}:BusinessInboxContentProps) {
  const copy=locale==='ar'?ar:en;
  const blocked=pending||failed;
  const heading=<><h2 className="bt-heading">{copy.businessInboxTitle}</h2><p className="bt-text">{copy.businessInboxIntro}</p>{ordinal!==null&&<p className="bt-text">{copy.businessNumber} <span className="bt-number">{formatNumber(ordinal,locale)}</span></p>}</>;
  if(status==='denied') return <section className="l22-inbox">{heading}<State kind="error" title={copy.businessDenied} body={copy.businessDeniedBody}><Button raised onClick={onRefresh}>{copy.retry}</Button></State></section>;
  if(status==='loading'&&!data) return <section className="l22-inbox">{heading}<div role="status" aria-label={copy.businessLoading} aria-busy="true"><RowSkeleton/><RowSkeleton/></div></section>;
  return <section className="l22-inbox">
    {heading}
    {status==='unavailable'&&<State kind="error" title={copy.unavailable} body={copy.unavailableBody}><Button raised onClick={onRefresh}>{copy.retry}</Button></State>}
    {refused&&<State kind="error" title={copy.actionRefused} body={copy.actionRefusedBody}><Button raised onClick={onRefresh}>{copy.refreshInbox}</Button></State>}
    {failed&&<State kind="error" title={copy.actionUncertain} body={copy.actionUncertainBody}><Button raised disabled={pending} onClick={onRetry}>{copy.retrySameAction}</Button></State>}
    {pending&&<p role="status" className="bt-text">{copy.pending}</p>}
    <div className="l22-inbox-actions"><p className="bt-text">{copy.total}: <span className="bt-number">{formatNumber(data?.total_count,locale)}</span> · {copy.unread}: <span className="bt-number">{formatNumber(data?.unread_count,locale)}</span></p><Button raised variant="outline" busy={refreshing} onClick={onRefresh}>{copy.refreshInbox}</Button></div>
    {data&&<AnimatedList scopeKey={scope+':'+organizationId} items={data.items} getKey={notice=>notice.id} empty={<Card><State title={copy.businessEmpty} body={copy.businessEmptyBody}/></Card>}>
      {notice=><Card><article className="l22-inbox-notice">
        <div className="l22-inbox-actions"><Badge>{copy.teamNotice}</Badge><span className="bt-text">{notice.read_at?copy.read:copy.unread}</span></div>
        <h3 className="bt-heading">{copy[notice.kind]}</h3>
        <p className="bt-text">{copy.eventTime}: <time dateTime={notice.event_time}>{formatDateTime(notice.event_time,locale)}</time></p>
        <div className="l22-inbox-actions"><ButtonLink raised href={`/${locale}/business/work?organization_id=${encodeURIComponent(organizationId)}`}>{copy.openCareJobs}</ButtonLink>{!notice.read_at&&<Button raised variant="outline" disabled={blocked} onClick={()=>onMark(notice,'read')}>{copy.markRead}</Button>}<Button raised variant="outline" disabled={blocked} onClick={()=>onMark(notice,'clear')}>{copy.clearNotice}</Button></div>
      </article></Card>}
    </AnimatedList>}
    <nav className="l22-inbox-actions" aria-label={copy.businessPages}><Button raised variant="outline" disabled={!hasPrevious||blocked||refreshing} onClick={onPrevious}>{copy.previousPage}</Button><Button raised variant="outline" disabled={!data?.next_cursor||blocked||refreshing} onClick={()=>{if(data?.next_cursor)onNext(data.next_cursor);}}>{copy.loadMore}</Button></nav>
  </section>;
}
