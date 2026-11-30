'use client';

import { useRef, useState } from 'react';
import { Bell, Bookmark, Watch } from 'lucide-react';
import { Button, ButtonLink, Card, CardHead, Checkbox, RowSkeleton, State, StatusChip, formatDateTime, formatMoney, formatNumber } from '@beirut-time/ui/foundation';
import type { AlertCommand, AlertKind, SaveCommand, SavedAlert, SavedWatch } from '@contracts/contracts-comms/saved-watches';
import { authenticatedRequest, signInHref, useSession, useSessionState } from '@/features/identity/session';
import { PublicPhoto } from '@/features/discovery/photo';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { BusinessNote } from '@/shell/business-name';
import { useLocale } from '@/shell/locale-context';
import { savedAlertsRead, savedBase, savedRead } from './read';
import { SavedTabs } from './tabs';
import { copy } from './copy';
import { retryFailed } from '@/lib/retry';

type Copy = typeof copy.en;
type Pending = {path:string;method:'PUT'|'POST';command:SaveCommand|AlertCommand};
const kinds:AlertKind[] = ['price','bid','ending','sold'];
const hues = {available:'green',sold:'neutral',unavailable:'orange'} as const;
const denial = (error:unknown) => error instanceof ApiError && [401,403].includes(error.status);
// The row changed or was cleared elsewhere: the command is finished and the list is read again.
const gone = (error:unknown) => error instanceof ApiError && [404,409].includes(error.status);

function WatchItem({watch,busy,change,c,locale}:{watch:SavedWatch;busy:boolean;change:(watch:SavedWatch,saved:boolean,alerts:AlertKind[])=>void;c:Copy;locale:'en'|'ar'}) {
  const [alerts,setAlerts] = useState(watch.alerts);
  const sold = watch.status==='sold';
  // Bid alerts belong to auctions and ending alerts to listings with a fixed end.
  const offered = kinds.filter(kind=>watch.alerts.includes(kind) || (kind==='bid' ? watch.sale_mode==='auction' : kind==='ending' ? !!watch.ends_at : true));
  const name = watch.title ?? c.unnamed;
  return <Card as="article" className="saved-item">
    <PublicPhoto photo={watch.image?{id:watch.watch_id,url:watch.image.url,alt:watch.image.alt??name,alt_ar:watch.image.alt_ar}:null} fallback={c.noPhoto}/>
    <CardHead title={<bdi>{name}</bdi>}/>
    <div className="saved-line"><StatusChip hue={hues[watch.status]}>{c[watch.status]}</StatusChip>{watch.demo && <StatusChip>{c.demo}</StatusChip>}</div>
    <p className="bt-text">{watch.price_minor===null ? c.priceMissing : <>{sold?c.lastAmount:c.amount}: <bdi className="bt-number">{formatMoney(watch.price_minor,'USD',locale,c.priceMissing)}</bdi></>}</p>
    {!sold && watch.ends_at && <p className="bt-text">{c.ends}: <time dateTime={watch.ends_at}>{formatDateTime(watch.ends_at,locale)}</time></p>}
    {watch.seller && <div><p className="bt-description"><bdi>{watch.seller}</bdi></p><BusinessNote name={watch.seller}/></div>}
    {watch.current===false && <p className="bt-description">{c.notCurrent}</p>}
    {sold ? <p className="bt-description">{c.soldNote}</p> : <>
      {watch.status==='unavailable' && watch.current!==false && <p className="bt-description">{c.unavailableNote}</p>}
      <fieldset className="saved-choices" disabled={busy}><legend className="bt-label">{c.alertsLegend}</legend>
        {offered.map(kind=><Checkbox key={kind} label={kind==='sold'?c.soldAlert:c[kind]} checked={alerts.includes(kind)} onCheckedChange={checked=>setAlerts(checked?[...alerts,kind]:alerts.filter(item=>item!==kind))}/>)}
      </fieldset>
    </>}
    <div className="saved-actions">
      {watch.status!=='unavailable' && <ButtonLink raised href={`/${locale}/watches/${encodeURIComponent(watch.watch_id)}`}>{c.open}</ButtonLink>}
      {!sold && <Button raised disabled={busy} onClick={()=>change(watch,true,alerts)}>{c.update}</Button>}
      <Button raised variant="outline" disabled={busy} onClick={()=>change(watch,false,[])}>{c.remove}</Button>
    </div>
  </Card>;
}

function UpdateItem({alert,busy,act,c,locale}:{alert:SavedAlert;busy:boolean;act:(alert:SavedAlert,action:'read'|'clear')=>void;c:Copy;locale:'en'|'ar'}) {
  const words = {price:c.changedPrice,bid:c.changedBid,ending:c.changedEnding,sold:c.changedSold}[alert.kind];
  const money = (minor:number) => <bdi className="bt-number">{formatMoney(minor,'USD',locale,c.priceMissing)}</bdi>;
  const {from_minor:from,to_minor:to,ends_at:ends} = alert.detail;
  return <li>
    <div className="saved-line"><StatusChip hue={alert.read?'neutral':'blue'}>{alert.read?c.readState:c.unread}</StatusChip><strong className="bt-text">{words}</strong>{alert.sample && <StatusChip>{c.demo}</StatusChip>}</div>
    <p className="bt-text"><bdi>{alert.title ?? c.unnamed}</bdi></p>
    {(typeof from==='number' || typeof to==='number') && <p className="bt-text saved-line">{typeof from==='number' && <span>{c.from} {money(from)}</span>}{typeof to==='number' && <span>{c.to} {money(to)}</span>}</p>}
    {ends && <p className="bt-text">{c.ends}: <time dateTime={ends}>{formatDateTime(ends,locale)}</time></p>}
    <time className="bt-caption" dateTime={alert.event_time}>{formatDateTime(alert.event_time,locale)}</time>
    <div className="saved-actions">
      <ButtonLink raised variant="outline" href={`/${locale}/watches/${encodeURIComponent(alert.watch_id)}`}>{c.open}</ButtonLink>
      {!alert.read && <Button raised variant="outline" disabled={busy} onClick={()=>act(alert,'read')}>{c.read}</Button>}
      <Button raised variant="outline" disabled={busy} onClick={()=>act(alert,'clear')}>{c.clear}</Button>
    </div>
  </li>;
}

function SavedView({access}:{access:string}) {
  const locale=useLocale(),c=copy[locale];
  const [offset,setOffset]=useState(0),[alertOffset,setAlertOffset]=useState(0);
  const [pending,setPending]=useState<Pending|null>(null),[error,setError]=useState<unknown>(null),[sending,setSending]=useState(false);
  const flight=useRef(false),read=usePageRead(savedRead(access,offset)),updates=usePageRead(savedAlertsRead(access,alertOffset));
  // Removing the only row of the last page moves back to the page that now ends the list.
  const lastPage=(total:number,size:number)=>Math.max(0,Math.ceil(total/size)-1)*size;
  if(read.data && offset>lastPage(read.data.total,20)) setOffset(lastPage(read.data.total,20));
  if(updates.data && alertOffset>lastPage(updates.data.total,10)) setAlertOffset(lastPage(updates.data.total,10));
  const refresh=()=>{void read.refetch();void updates.refetch();};
  async function send(action:Pending) {
    if(flight.current) return;
    flight.current=true;setSending(true);setPending(action);setError(null);
    try {
      await authenticatedRequest(action.path,{method:action.method,accessFingerprint:access,headers:{'Content-Type':'application/json'},body:JSON.stringify(action.command)});
      setPending(null);refresh();
    } catch(failure) {
      setError(failure);
      if(failure instanceof ApiError && [400,403,404,409,422].includes(failure.status)) {setPending(null);if(gone(failure))refresh();}
    } finally {flight.current=false;setSending(false);}
  }
  function change(watch:SavedWatch,saved:boolean,alerts:AlertKind[]) {
    if(pending || flight.current) return;
    void send({path:`${savedBase}/${encodeURIComponent(watch.watch_id)}`,method:'PUT',command:{schema_version:'communications.saved-watches.v1',operation_id:crypto.randomUUID(),expected_revision:watch.revision,saved,alerts:[...alerts]}});
  }
  function act(alert:SavedAlert,action:'read'|'clear') {
    if(pending || flight.current) return;
    void send({path:`${savedBase}/alerts/${encodeURIComponent(alert.id)}`,method:'POST',command:{schema_version:'communications.saved-watches.v1',operation_id:crypto.randomUUID(),expected_revision:alert.revision,action}});
  }
  const denied=denial(error) || denial(read.error) || denial(updates.error);
  const stale=gone(error);
  const busy=!!pending || sending;
  return <PageFrame><PageHeader title={c.title} lead={c.intro} count={!denied && read.data?formatNumber(read.data.total,locale):undefined} tabs={<SavedTabs value="saved"/>} actions={<Button raised variant="outline" disabled={sending} onClick={refresh}>{c.refresh}</Button>}/><PageBody>
    {denied?<State kind="locked" title={c.denied} body={c.deniedBody}><ButtonLink raised href={`/${locale}/account`}>{c.account}</ButtonLink></State>:<div className="saved-stack">
      {pending && !sending && <State kind="error" title={c.pending} body={c.pendingBody}><Button raised onClick={()=>void send(pending)}>{c.retry}</Button></State>}
      {!pending && (error || read.isError || updates.isError) ? <State kind="error" title={stale?c.stale:c.error} body={stale?c.staleBody:c.errorBody}><Button raised disabled={sending} onClick={()=>{setError(null);void retryFailed(read,updates);}}>{c.retry}</Button></State> : null}
      {read.isPending && <><State kind="loading" title={c.loading} body={c.loadingBody}/><RowSkeleton/></>}
      {updates.data && updates.data.items.length>0 && <Card as="section" className="saved-item">
        <CardHead title={c.updates} icon={Bell} count={updates.data.unread?formatNumber(updates.data.unread,locale):undefined}/>
        <ul className="saved-updates">{updates.data.items.map(alert=><UpdateItem key={`${alert.id}:${alert.revision}`} alert={alert} busy={busy} act={act} c={c} locale={locale}/>)}</ul>
        {updates.data.total>10 && <div className="saved-actions">
          <Button raised variant="outline" disabled={alertOffset===0 || busy} onClick={()=>setAlertOffset(Math.max(0,alertOffset-10))}>{c.previous}</Button>
          <Button raised variant="outline" disabled={alertOffset+10>=updates.data.total || busy} onClick={()=>setAlertOffset(alertOffset+10)}>{c.next}</Button>
        </div>}
      </Card>}
      {read.data && <AnswerArrival view="saved-watches"><div className="saved-stack">
        {read.data.total===0 ? <State icon={Bookmark} title={c.empty} body={c.emptyBody}><ButtonLink raised href={`/${locale}/watches`}>{c.browse}</ButtonLink></State>
          : <div className="saved-list">{read.data.items.map(watch=><WatchItem key={`${watch.watch_id}:${watch.revision}`} watch={watch} busy={busy} change={change} c={c} locale={locale}/>)}</div>}
        {read.data.total>20 && <div className="saved-actions">
          <Button raised variant="outline" disabled={offset===0 || busy} onClick={()=>setOffset(Math.max(0,offset-20))}>{c.previous}</Button>
          <Button raised variant="outline" disabled={offset+20>=read.data.total || busy} onClick={()=>setOffset(offset+20)}>{c.next}</Button>
        </div>}
      </div></AnswerArrival>}
    </div>}
  </PageBody></PageFrame>;
}

export default function SavedPage() {
  const session=useSession(),state=useSessionState(),locale=useLocale(),c=copy[locale];
  if(session) return <SavedView key={session.access_fingerprint} access={session.access_fingerprint}/>;
  return <PageFrame><PageHeader title={c.title} tabs={<SavedTabs value="saved"/>}/><PageBody>
    {state==='restoring'?<State kind="loading" icon={Watch} title={c.loading} body={c.loadingBody}/>
      :<State kind="locked" title={c.signIn} body={c.signInBody}><ButtonLink raised href={signInHref('/saved',locale)}>{c.signInAction}</ButtonLink></State>}
  </PageBody></PageFrame>;
}
