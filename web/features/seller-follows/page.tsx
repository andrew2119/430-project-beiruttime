'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Bell, Store } from 'lucide-react';
import { Button, ButtonLink, Card, CardHead, RowSkeleton, State, StatusChip, Switch, formatDateTime, formatNumber } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { BusinessName } from '@/shell/business-name';
import { usePageRead } from '@/lib/page-speed/read';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import { authenticatedRequest, signInHref, useSession, useSessionState } from '@/features/identity/session';
import { SavedTabs } from '@/features/saved-watches/tabs';
import { useFollowedSellerPage } from '@/features/discovery/seller-page';
import { ApiError } from '@/lib/api/client';
import type { Session } from '@contracts/contracts-identity/accounts';
import type { Follow, FollowCommand, Receipt, NoticeCommand } from '@contracts/contracts-comms/seller-follows';
import { base, followingRead, noticesRead, type PublicationNotice } from './reads';
import { copy } from './copy';

const kinds = ['private','dealer','brand'] as const;

function ViewSeller({seller,locale,label}:{seller:string;locale:string;label:string}) {
  const profile=useFollowedSellerPage(seller);
  return profile?<ButtonLink raised href={`/${locale}/sellers/${encodeURIComponent(profile)}`}>{label}</ButtonLink>:null;
}

export function Following({session}:{session:Session}) {
  const locale=useLocale(),t=copy[locale],scope=session.access_fingerprint,router=useRouter();
  const [page,setPage]=useState(0),[noticePage,setNoticePage]=useState(0);
  const [pending,setPending]=useState<FollowCommand|NoticeCommand|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState<'conflict'|'recover'|'openFailed'|null>(null);
  const [accessDenied,setAccessDenied]=useState(false);
  const flight=useRef(false),revoked=useRef(false);
  const follows=usePageRead(followingRead(scope,page)),notices=usePageRead(noticesRead(scope,noticePage));
  const readDenied = [follows.error, notices.error].some(error=>error instanceof ApiError && [401,403].includes(error.status));
  if (readDenied && !accessDenied) {
    setAccessDenied(true);setPending(null);setMessage(null);
  }
  useEffect(()=>{if(readDenied)revoked.current=true;},[readDenied]);
  const denied = accessDenied || readDenied;
  const refresh=()=>{void follows.refetch();void notices.refetch();};
  // Removing the only row of the last page moves back to the page that now ends the list.
  const lastPage=(total:number)=>Math.max(0,Math.ceil(total/50)-1);
  if(follows.data && page>lastPage(follows.data.total)) setPage(lastPage(follows.data.total));
  if(notices.data && noticePage>lastPage(notices.data.total)) setNoticePage(lastPage(notices.data.total));
  function suppressDenied(error:unknown) {
    if (!(error instanceof ApiError) || ![401,403].includes(error.status)) return false;
    revoked.current=true;setAccessDenied(true);setPending(null);setMessage(null);
    refresh();
    return true;
  }
  async function send(command:FollowCommand|NoticeCommand) {
    if(denied||flight.current)return;
    flight.current=true;setBusy(true);setPending(command);setMessage(null);
    try {
      await authenticatedRequest<Receipt>('notice_id' in command?`${base}/notices`:base,{method:'PUT',accessFingerprint:scope,headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
      if(revoked.current)return;
      setPending(null);refresh();
    } catch(error) {
      if(revoked.current)return;
      if(suppressDenied(error)) return;
      if(error instanceof ApiError && [404,409,422].includes(error.status)) {setPending(null);setMessage(error.status===409?'conflict':'recover');if(error.status===409)refresh();}
    } finally {flight.current=false;setBusy(false);}
  }
  function change(row:Follow,following:boolean,enabled:boolean) {
    if(denied||pending||flight.current)return;
    void send({schema_version:'seller-follows.v1',operation_id:crypto.randomUUID(),actor_id:session.principal.actor.subject_id,organization_id:null,seller_id:row.seller_id,expected_revision:row.revision,following,alerts_enabled:enabled});
  }
  function act(notice:PublicationNotice,action:'read'|'clear') {
    if(denied||pending||flight.current)return;
    void send({schema_version:'seller-follows.v1',operation_id:crypto.randomUUID(),actor_id:session.principal.actor.subject_id,organization_id:null,notice_id:notice.id,expected_revision:notice.notice_revision,action});
  }
  async function open(id:string) {
    if(denied)return;
    try {const result=await authenticatedRequest<{url:string}>(`${base}/notices/${id}/destination`,{accessFingerprint:scope});
      if(revoked.current)return;
      if(!/^\/watches\/[0-9a-f-]{36}$/.test(result.url))throw new Error('unavailable');
      router.push(`/${locale}${result.url}`);
    }catch(error) {if(!suppressDenied(error))setMessage('openFailed');}
  }
  const tabs=<SavedTabs value="following"/>;
  if(denied) return <PageFrame><PageHeader title={t.title} tabs={tabs}/><PageBody><State kind="locked" title={t.denied} body={t.deniedBody}><Button raised onClick={refresh}>{t.refresh}</Button></State></PageBody></PageFrame>;
  const locked=busy||!!pending;
  return <PageFrame><PageHeader title={t.title} lead={t.lead} count={follows.data?formatNumber(follows.data.total,locale):undefined} tabs={tabs} actions={<Button raised variant="outline" onClick={refresh}>{t.refresh}</Button>}/><PageBody><div className="saved-stack">
    {message && <State kind="error" title={message==='recover'?t.unavailable:t[message]} body={t.recover}/>}
    {pending && !busy && <State kind="error" title={t.pending} body={t.pendingBody}><Button raised onClick={()=>void send(pending)}>{t.retry}</Button></State>}
    {(follows.isError||notices.isError) && !!(follows.data||notices.data) && <p role="alert" className="bt-text">{t.recover}</p>}
    {follows.isPending?<div role="status" aria-label={t.loading}><RowSkeleton/><RowSkeleton/></div>
      :follows.isError&&!follows.data?<State kind="error" title={t.unavailable} body={t.recover}><Button raised onClick={()=>void follows.refetch()}>{t.retry}</Button></State>
      :follows.data.items.length===0?<State icon={Store} title={t.empty} body={t.emptyBody}><ButtonLink raised href={`/${locale}/watches`}>{t.browse}</ButtonLink></State>
      :<AnswerArrival view="following"><div className="saved-list">{follows.data.items.map(row=>{
        const kind=kinds.find(value=>value===row.kind);
        return <Card as="article" key={row.seller_id} className="saved-item">
          {row.name?<div><BusinessName name={row.name} person={row.kind==='private'} className="bt-card-title"/></div>:<CardHead title={t.unnamed} description={t.gone}/>}
          <div className="saved-line">{kind && <StatusChip>{t[kind]}</StatusChip>}<StatusChip hue="green">{t.following}</StatusChip></div>
          <Switch label={t.alerts} checked={row.alerts_enabled} disabled={locked} onCheckedChange={enabled=>change(row,true,enabled)}/>
          <div className="saved-actions">
            {row.name && <ViewSeller seller={row.seller_id} locale={locale} label={t.view}/>}
            <Button raised variant="outline" disabled={locked} onClick={()=>change(row,false,false)}>{t.unfollow}</Button>
          </div>
        </Card>;
      })}</div></AnswerArrival>}
    {follows.data && follows.data.total>50 && <div className="saved-actions"><Button raised variant="outline" disabled={page===0} onClick={()=>setPage(page-1)}>{t.previous}</Button><Button raised variant="outline" disabled={(page+1)*50>=follows.data.total} onClick={()=>setPage(page+1)}>{t.next}</Button></div>}
    <Card as="section" className="saved-item">
      <CardHead title={t.notices} icon={Bell} count={notices.data?.unread?formatNumber(notices.data.unread,locale):undefined}/>
      {notices.isPending?<RowSkeleton/>
        :notices.isError&&!notices.data?<State kind="error" title={t.unavailable} body={t.recover}/>
        :notices.data.items.length===0?<State title={t.noticeEmpty} body={t.noticeBody}/>
        :<ul className="saved-updates">{notices.data.items.map(notice=><li key={notice.id}>
          <div className="saved-line"><StatusChip hue={notice.read_at?'neutral':'blue'}>{notice.read_at?t.readState:t.unread}</StatusChip><strong className="bt-text">{t.published}</strong>{notice.sample && <StatusChip>{t.demo}</StatusChip>}</div>
          <p className="bt-text"><bdi>{notice.title ?? t.watch}</bdi></p>
          {notice.seller_name && <p className="bt-description">{t.from} <bdi>{notice.seller_name}</bdi></p>}
          <time className="bt-caption" dateTime={notice.occurred}>{formatDateTime(notice.occurred,locale)}</time>
          <div className="saved-actions">
            <Button raised variant="outline" onClick={()=>void open(notice.id)}>{t.open}</Button>
            {!notice.read_at && <Button raised variant="outline" disabled={locked} onClick={()=>act(notice,'read')}>{t.read}</Button>}
            <Button raised variant="outline" disabled={locked} onClick={()=>act(notice,'clear')}>{t.clear}</Button>
          </div>
        </li>)}</ul>}
      {notices.data && notices.data.total>50 && <div className="saved-actions"><Button raised variant="outline" disabled={noticePage===0} onClick={()=>setNoticePage(noticePage-1)}>{t.previous}</Button><Button raised variant="outline" disabled={(noticePage+1)*50>=notices.data.total} onClick={()=>setNoticePage(noticePage+1)}>{t.next}</Button></div>}
    </Card>
  </div></PageBody></PageFrame>;
}
export default function FollowingPage() {
  const session=useSession(),state=useSessionState(),locale=useLocale(),t=copy[locale];
  if(session&&session.principal.actor.organization_id===null&&session.principal.roles.includes('buyer')) return <Following key={session.access_fingerprint} session={session}/>;
  return <PageFrame><PageHeader title={t.title} tabs={<SavedTabs value="following"/>}/><PageBody>
    {session?<State kind="locked" title={t.denied} body={t.deniedBody}><ButtonLink raised href={`/${locale}/account`}>{t.account}</ButtonLink></State>
      :state==='restoring'?<State kind="loading" title={t.loading}/>
      :<State kind="locked" title={t.signIn} body={t.signInBody}><ButtonLink raised href={signInHref('/following',locale)}>{t.signInAction}</ButtonLink></State>}
  </PageBody></PageFrame>;
}
