'use client';
import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Archive} from 'lucide-react';
import {AnimatedList,Button,ButtonLink,Card,CardHead,Dialog,DialogContent,Input,Notice,RowSkeleton,Select,State,StatusChip} from '@beirut-time/ui/foundation';
import {selectMessages} from '@/features/service-directory/select-messages';
import {PageHeader,PageLayout} from '@/shell/page-header';
import {useLocale} from '@/shell/locale-context';
import {authenticatedRequest,useSession,useSessionState,signInHref} from '@/features/identity/session';
import {ApiError} from '@/lib/api/client';
import {BusinessNamesNotice,useBusinessChoices} from '@/features/business/choices';
import {useListingNames} from '../listing-editor/names';
import en from './en.json';
import ar from './ar.json';

type Listing={id:string;revision:number;status:string;is_demo:boolean;facts:{brand:string;model:string}};
type Intent={id:string;listing_id:string;base_revision:number;state:'pending'|'denied'|'succeeded';operation_key:string;reason:string;status:string;next_action?:string;outcome?:{exception_route?:string|null}};
const catalog='/api/web/v1/catalog/v1';
export default function Withdrawals(){
  const locale=useLocale(),t=locale==='ar'?ar:en,session=useSession(),state=useSessionState();
  return <PageLayout className="withdrawal-page"><PageHeader title={t.title} count={t.intro}/>{session?<Workspace key={session.access_fingerprint}/>:<Card as="section">{state==='restoring'?<div role="status" aria-label={t.loading}><RowSkeleton media="none"/><RowSkeleton media="none"/></div>:<State live title={state==='unavailable'?t.unavailable:t.signIn} kind="locked"><ButtonLink raised href={signInHref(`/seller/withdrawals${typeof window==='undefined'?'':window.location.search}`,locale)}>{t.signIn}</ButtonLink></State>}</Card>}</PageLayout>;
}
function Workspace(){
  const locale=useLocale(),t=locale==='ar'?ar:en,session=useSession()!;
  const grants=(session.principal.organization_grants??[]).filter(g=>g.permissions.includes('business.stock.write'));
  // A link from the listing page names one listing, and its business when it has one.
  const[asked]=useState(()=>new URLSearchParams(typeof window==='undefined'?'':window.location.search));
  const[linkedBusiness]=useState(()=>{const named=asked.get('organization_id')??'';return grants.some(g=>g.organization_id===named)?named:'';});
  const[organization,setOrganization]=useState(linkedBusiness),[selected,setSelected]=useState<Listing|null>(null),[reason,setReason]=useState(''),[error,setError]=useState<unknown>(null),[busy,setBusy]=useState(false);
  const[operation,setOperation]=useState<{key:string;listing:Listing;reason:string}|null>(null);
  const inflight=useRef(false);
  const [historyPage,setHistoryPage]=useState(1);
  const pageSize=25;
  const client=useQueryClient();
  const query=organization?'?organization_id='+encodeURIComponent(organization):'';
  const listings=useQuery({queryKey:['l13-withdraw-stock',session.access_fingerprint,organization],queryFn:({signal})=>authenticatedRequest<{items:Listing[]}>(catalog+'/seller/listings'+query,{signal}),retry:false});
  const history=useQuery({queryKey:['l13-withdrawals',session.access_fingerprint,organization,historyPage],queryFn:({signal})=>authenticatedRequest<{items:Intent[];total:number;page:number;page_size:number}>(catalog+'/me/withdrawals'+query+(query?'&':'?')+`page=${historyPage}&page_size=${pageSize}`,{signal}),retry:false,refetchInterval:15000,placeholderData:(previous,previousQuery)=>previousQuery?.queryKey[1]===session.access_fingerprint&&previousQuery.queryKey[2]===organization&&!!client.getQueryCache().get(previousQuery.queryHash)?previous:undefined});
  // That listing may be older than the page listed here, so it is read by itself and its withdrawal opens.
  const linked=asked.get('listing')??'',opened=useRef(false);
  useEffect(()=>{
    if(!linked||opened.current||organization!==linkedBusiness||!/^[0-9a-f-]{36}$/i.test(linked))return;
    const controller=new AbortController();
    authenticatedRequest<Listing>(`${catalog}/seller/listings/${linked}${query}`,{accessFingerprint:session.access_fingerprint,signal:controller.signal})
      .then(found=>{if(!controller.signal.aborted&&!opened.current&&found.status==='published'){opened.current=true;setSelected(found);}})
      .catch(()=>{});
    return()=>controller.abort();
  },[linked,linkedBusiness,organization,query,session.access_fingerprint]);
  async function send(listing:Listing,text:string,key:string){
    if(inflight.current)return;opened.current=true;inflight.current=true;setBusy(true);setError(null);setOperation({listing,reason:text,key});
    try{
      const value=await authenticatedRequest<Intent>(`${catalog}/listings/${listing.id}/withdrawals${query}`,{method:'POST',accessFingerprint:session.access_fingerprint,headers:{'Content-Type':'application/json','Idempotency-Key':key,'If-Match':String(listing.revision)},body:JSON.stringify({reason:text})});
      if(!['pending','denied','succeeded'].includes(value.status))throw new ApiError(503,'withdrawal_unknown','');
      setOperation(null);setSelected(null);void listings.refetch();void history.refetch();
      if(value.status==='denied')setError(new ApiError(409,'commitment_exists',''));
    }catch(e){setError(e);if(e instanceof ApiError&&e.status<500)setOperation(null);void history.refetch();}finally{inflight.current=false;setBusy(false);}
  }
  const names=useBusinessChoices(grants.map(g=>g.organization_id));
  const{named,waiting}=useListingNames(session.access_fingerprint,organization||null,listings.data?.items,history.data?.items.map(intent=>intent.listing_id)??[]);
  const titleOf=(listing:string)=>named.get(listing)??(waiting.has(listing)?t.loading:t.listing);
  // Identity decides who may withdraw: a refused read is a missing approval, not a failed withdrawal.
  const unapproved=history.error instanceof ApiError&&history.error.status===403;
  return <><Card as="section" className="withdrawal-stack"><Select id="withdrawal-scope" label={t.scope} messages={selectMessages(locale)} value={organization||'personal'} disabled={busy||!!operation} onValueChange={value=>{opened.current=true;setOrganization(value==='personal'?'':value);setHistoryPage(1);setSelected(null);}} options={[{value:'personal',label:t.personal},...names.choices]}/><BusinessNamesNotice failed={names.failed} retry={names.retry}/></Card>
    {unapproved?<Card as="section"><State live title={organization?t.businessDenied:t.approvalNeeded} icon={Archive}>{!organization&&<ButtonLink raised href={`/${locale}/seller/verification`}>{t.approvalLink}</ButtonLink>}</State></Card>:<>
    {!!error&&<Card as="section"><State live title={error instanceof ApiError&&error.status<500?t.denied:t.unavailable} kind="error">{operation&&<Button raised disabled={busy} onClick={()=>void send(operation.listing,operation.reason,operation.key)}>{t.retry}</Button>}</State></Card>}
    <Card as="section"><CardHead title={t.published} icon={Archive}/>{listings.isPending?<div role="status" aria-label={t.loading}><RowSkeleton media="none"/><RowSkeleton media="none"/></div>:listings.error?<State live title={listings.error instanceof ApiError&&listings.error.status<500?t.denied:t.unavailable} kind="error"><Button raised onClick={()=>void listings.refetch()}>{t.reload}</Button></State>:!listings.data?.items.some(l=>l.status==='published')?<State live title={t.empty} icon={Archive}/>:<AnimatedList scopeKey={`${session.access_fingerprint}:${organization}:published`} semantics="none" className="withdrawal-stack" items={listings.data.items.filter(l=>l.status==='published')} getKey={listing=>listing.id}>{listing=><article className="withdrawal-row"><div><h2>{listing.facts.brand} {listing.facts.model}</h2>{listing.is_demo&&<p>{t.sample}</p>}</div><Button raised variant="outline" disabled={busy||!!operation} onClick={()=>{opened.current=true;setReason('');setSelected(listing);}}>{t.withdraw}</Button></article>}</AnimatedList>}</Card>
    <Card as="section"><CardHead title={t.history} icon={Archive}/>{history.isFetching&&history.data&&<p role="status">{history.isPlaceholderData?t.loadingHistoryPage:t.refreshingHistory}</p>}{history.isPending?<div role="status" aria-label={t.loading}><RowSkeleton media="none"/><RowSkeleton media="none"/></div>:history.error?<State live title={history.error instanceof ApiError&&history.error.status<500?t.denied:t.unavailable} kind="error"><Button raised onClick={()=>void history.refetch()}>{t.reload}</Button></State>:history.data?.items.length?<AnimatedList scopeKey={`${session.access_fingerprint}:${organization}:history`} semantics="none" className="withdrawal-stack" items={history.data.items} getKey={intent=>intent.id}>{intent=><article className="withdrawal-row"><div><StatusChip hue={intent.state==='succeeded'?'green':intent.state==='denied'?'pink':'orange'}>{intent.next_action==='reload'?t.stale:t[intent.state]}</StatusChip><p><bdi>{titleOf(intent.listing_id)}</bdi></p><p><bdi>{intent.reason}</bdi></p></div>{intent.state==='pending'?<Button raised disabled={busy} onClick={()=>void send({id:intent.listing_id,revision:intent.base_revision,status:'withdrawal_pending',is_demo:false,facts:{brand:'',model:''}},intent.reason,intent.operation_key)}>{t.retry}</Button>:intent.next_action==='reload'?<Button raised disabled={busy} onClick={()=>{void listings.refetch();void history.refetch();}}>{t.reload}</Button>:intent.state==='denied'?<ButtonLink raised href={`/${locale}${intent.outcome?.exception_route??'/checkout'}`} variant="outline">{t.exception}</ButtonLink>:null}</article>}</AnimatedList>:<State live title={t.none} icon={Archive}/>}</Card>
    <Card as="section"><nav aria-label={t.historyPages} className="withdrawal-row"><Button raised variant="outline" disabled={busy||history.isPlaceholderData||historyPage===1} onClick={()=>setHistoryPage(page=>page-1)}>{t.previous}</Button><p aria-live="polite">{t.page} {history.data?.page??historyPage} · {t.total} {history.data?.total??'-'}</p><Button raised variant="outline" disabled={busy||history.isPlaceholderData||!history.data||historyPage*pageSize>=history.data.total} onClick={()=>setHistoryPage(page=>page+1)}>{t.next}</Button></nav></Card></>}
    <Dialog open={!!selected} onOpenChange={open=>{if(!open&&!busy&&!operation)setSelected(null);}}><DialogContent title={t.withdraw} description={t.warning} closeLabel={t.close} size="form"><Notice>{selected?.facts.brand} {selected?.facts.model}</Notice><form className="withdrawal-stack" onSubmit={event=>{event.preventDefault();if(selected)void send(selected,reason,operation?.key??crypto.randomUUID());}}><Input id="withdrawal-reason" label={t.reason} required maxLength={200} value={reason} onValueChange={setReason} disabled={busy||!!operation}/><Button raised type="submit" variant="destructive" disabled={busy||!reason.trim()}>{busy?t.loading:operation?t.retry:t.confirm}</Button><Button raised type="button" variant="ghost" disabled={busy||!!operation} onClick={()=>setSelected(null)}>{t.cancel}</Button></form></DialogContent></Dialog>
  </>;
}
