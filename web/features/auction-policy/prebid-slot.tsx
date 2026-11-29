'use client';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Button as RootButton, Card as RootCard, State as RootState } from '@beirut-time/ui';
import { AnimatedList, Button, ButtonLink, Card, RowSkeleton, Skeleton, State } from '@beirut-time/ui/foundation';
import type { SlotContext } from '@/registry-types';
import { useSession, useSessionState } from '@/features/identity/session';
import { readLots, type Auction } from '@/features/auction-management/api';
import { discoveryApi } from '@/features/discovery/api';
import { readLegacyOperation } from './api';
import en from './en.json';
import ar from './ar.json';

type Copy=typeof en;
type PrebidProps=SlotContext&{standalone?:boolean};
/** The access partition of a signed-in individual buyer, the only reader of earlier auction purchases. */
export function buyerOwner(session:ReturnType<typeof useSession>){
  return session?.principal.roles.includes('buyer')&&!session.principal.actor.organization_id?session.access_fingerprint:undefined;
}
/** The watch's name from the shared watch read, a title-sized placeholder while it loads. */
export function WatchName({listingId,t}:{listingId:string;t:Copy}){
  const watch=useQuery({queryKey:['discovery','public','watch',listingId],queryFn:({signal})=>discoveryApi.detail(listingId,signal),retry:false});
  if(watch.data)return <>{watch.data.title}</>;
  if(watch.isError)return <>{t.nameMissing}</>;
  return <><Skeleton size="title"/><span className="bt-sr-only">{t.nameLoading}</span></>;
}
/** A read that failed, with its retry. */
function Failed({title,body,retry,t,headingLevel=2}:{title:string;body:string;retry:()=>unknown;t:Copy;headingLevel?:2|3}){
  return <State kind="error" headingLevel={headingLevel} title={title} body={body}><Button raised onClick={()=>void retry()}>{t.retry}</Button></State>;
}
/** The signed-in buyer's own earlier auction purchases; nobody else sees the section or its link. */
export function EarlierPurchases({lots,locale}:{lots:readonly Auction[];locale:'en'|'ar'}){
  const t=locale==='ar'?ar:en;const owner=buyerOwner(useSession());const items=owner?lots:[];
  const records=useQueries({queries:items.map(lot=>({queryKey:['my-prebid',owner,lot.id],queryFn:({signal}:{signal:AbortSignal})=>readLegacyOperation(lot.id,owner!,signal),retry:false}))});
  const recorded=items.filter((_,index)=>!!records[index]?.data?.operation);
  // A failed check could be hiding a purchase, so it says so and retries, and the purchases already found stay listed.
  // Silence only when every check answered none.
  const failed=records.filter(record=>record.isError);
  const retry=()=>Promise.all(failed.map(record=>record.refetch()));
  if(!owner||!recorded.length&&!failed.length)return null;
  if(!recorded.length)return <Failed title={t.earlierTitle} body={t.earlierUnavailable} retry={retry} t={t}/>;
  return <Card className="auction-policy-panel"><h2 className="bt-card-title">{t.earlierTitle}</h2><p className="bt-description">{t.earlierBody}</p>
    <AnimatedList scopeKey={owner} items={recorded} getKey={lot=>lot.id}>{lot=><div className="auction-policy-item"><p className="bt-text"><WatchName listingId={lot.listing_id} t={t}/></p>
      <div className="auction-policy-actions"><ButtonLink raised variant="outline" size="sm" href={`/${locale}/auction-policy?listing_id=${encodeURIComponent(lot.listing_id)}`}>{t.purchaseStatus}</ButtonLink></div></div>}</AnimatedList>
    {failed.length>0&&<div className="auction-policy-actions"><p role="status" className="bt-description">{t.earlierPartial}</p><Button raised variant="outline" size="sm" onClick={()=>void retry()}>{t.retry}</Button></div>}
  </Card>;
}
export default function PrebidSlot({resourceId,locale,standalone=false}:PrebidProps){
  const t=locale==='ar'?ar:en;const session=useSession();const state=useSessionState();const owner=buyerOwner(session);
  const lots=useQuery({queryKey:['prebid-lots',resourceId],enabled:!!resourceId,queryFn:({signal})=>readLots(resourceId,signal),retry:false});
  const lot=lots.data?.items[0];
  const mine=useQuery({queryKey:['my-prebid',owner,lot?.id],enabled:!!lot&&!!owner,queryFn:({signal})=>readLegacyOperation(lot!.id,owner!,signal),retry:false,refetchInterval:5000});
  if(!resourceId)return null;
  const result=mine.data?.operation;
  const outcome=result&&<div role="status"><h3>{t.history}</h3>{result.schedule_state==='ended_legacy_review'&&<p>{t.endedReview}</p>}<p>{result.code==='legacy_release_pending'||result.status==='denied'?t.reservation_denied:result.status==='pending'?t.pending:t.reserved}</p></div>;
  const loading=<><RowSkeleton/><p role="status" className="bt-description">{t.loading}</p></>;
  // On its own page the slot shows one auction's earlier purchase to the buyer who made it, and nothing else.
  if(standalone){
    const failed=lots.isError?lots:owner&&mine.isError?mine:null;
    const signedOut=state==='signed-out'||state==='unavailable';
    return <Card className="auction-policy-panel"><h2 className="bt-card-title"><WatchName listingId={resourceId} t={t}/></h2>
      {failed?<Failed headingLevel={3} title={t.history} body={t.outcomeUnavailable} retry={failed.refetch} t={t}/>
        :lots.isPending||!session&&!signedOut?loading
        :!lot?<p>{t.outcomeNone}</p>
        :!owner?<p>{t.outcomeSignIn}</p>
        :mine.isPending?loading
        :outcome||<p>{t.outcomeNone}</p>}
    </Card>;
  }
  if(!lot)return null;
  // The watch page keeps the look of its other panels until that page moves to the foundation as a whole.
  return <RootCard className="auction-policy-panel"><h2>{t.title}</h2><p>{t.excluded}</p>
    {!!owner&&(mine.isPending?<p role="status">{t.loading}</p>:mine.isError?<RootState kind="error" title={t.history} body={t.unavailable}><RootButton chonk size="sm" onClick={()=>void mine.refetch()}>{t.retry}</RootButton></RootState>:outcome)}
  </RootCard>;
}
