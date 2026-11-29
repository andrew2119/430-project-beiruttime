'use client';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Button as RootButton, Card as RootCard, RowSkeleton as RootRowSkeleton, State as RootState } from '@beirut-time/ui';
import { Button, Card, RowSkeleton, Skeleton, State } from '@beirut-time/ui/foundation';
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
/** Which of these auctions the signed-in buyer made an earlier purchase on; nobody else is asked about. */
export function useEarlierPurchases(lots:readonly Auction[]){
  const owner=buyerOwner(useSession());const items=owner?lots:[];
  const records=useQueries({queries:items.map(lot=>({queryKey:['my-prebid',owner,lot.id],queryFn:({signal}:{signal:AbortSignal})=>readLegacyOperation(lot.id,owner!,signal),retry:false}))});
  // A failed check could be hiding a purchase, so the page says so and checks those again.
  const failed=records.filter(record=>record.isError);
  return {owner,bought:new Set(items.filter((_,index)=>!!records[index]?.data?.operation).map(lot=>lot.id)),
    failed:failed.length>0,retry:()=>void Promise.all(failed.map(record=>record.refetch()))};
}
export default function PrebidSlot({resourceId,locale,standalone=false}:PrebidProps){
  const t=locale==='ar'?ar:en;const session=useSession();const state=useSessionState();const owner=buyerOwner(session);
  const lots=useQuery({queryKey:['prebid-lots',resourceId],enabled:!!resourceId,queryFn:({signal})=>readLots(resourceId,signal),retry:false});
  const lot=lots.data?.items[0];
  const mine=useQuery({queryKey:['my-prebid',owner,lot?.id],enabled:!!lot&&!!owner,queryFn:({signal})=>readLegacyOperation(lot!.id,owner!,signal),retry:false,refetchInterval:5000});
  if(!resourceId||!lot&&!standalone)return null;
  const result=mine.data?.operation;
  const outcome=result&&<div role="status"><h3>{t.history}</h3>{result.schedule_state==='ended_legacy_review'&&<p>{t.endedReview}</p>}<p>{result.code==='legacy_release_pending'||result.status==='denied'?t.reservation_denied:result.status==='pending'?t.pending:t.reserved}</p></div>;
  // On its own page the slot shows one auction's earlier purchase to the buyer who made it, and nothing else.
  if(standalone){
    const failed=lots.isError?lots:owner&&mine.isError?mine:null;
    const signedOut=state==='signed-out'||state==='unavailable';
    const loading=<><RowSkeleton/><p role="status" className="bt-description">{t.loading}</p></>;
    return <Card className="auction-policy-panel"><h2 className="bt-card-title"><WatchName listingId={resourceId} t={t}/></h2>
      {failed?<State kind="error" headingLevel={3} title={t.history} body={t.outcomeUnavailable}><Button raised onClick={()=>void failed.refetch()}>{t.retry}</Button></State>
        :lots.isPending||!session&&!signedOut?loading
        :!lot?<p>{t.outcomeNone}</p>
        :!owner?<p>{t.outcomeSignIn}</p>
        :mine.isPending?loading
        :outcome||<p>{t.outcomeNone}</p>}
    </Card>;
  }
  // The watch page keeps the look of its other panels until that page moves to the foundation as a whole.
  if(lots.isError)return <RootCard><RootState kind="error" title={t.history} body={t.unavailable}><RootButton onClick={()=>lots.refetch()}>{t.retry}</RootButton></RootState></RootCard>;
  if(lots.isPending)return <RootCard><RootRowSkeleton/><p role="status">{t.loading}</p></RootCard>;
  return <RootCard className="auction-policy-panel"><h2>{t.title}</h2><p>{t.excluded}</p>
    {!!owner&&(mine.isPending?<p role="status">{t.loading}</p>:mine.isError?<RootState kind="error" title={t.history} body={t.unavailable}><RootButton onClick={()=>mine.refetch()}>{t.retry}</RootButton></RootState>:outcome)}
  </RootCard>;
}
