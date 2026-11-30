import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import { authenticatedRequest } from '@/features/identity/session';
import { ApiError, request } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';

const root='/api/web/v1/trust/v1/transaction-reviews';

export type ReviewPage = {items:{review_ref:string;rating:number;text:string;reply:string|null}[];total:number;average:number|null;distribution:number[];page:number;next_page:number|null};
/** One released purchase as Orders states it. A review command repeats these facts, and the service refuses one that no longer matches. */
export type ReleasedPurchase = {purchase_id:string;watch_id:string;listing_id?:string|null;organization_id:string|null;seller_id:string;released_at:string;source_revision:number;quote_revision:number;policy_revision:number};
export type ReviewCommand = {operation_id:string;subject_id:string;watch_id:string;actor_id:string;organization_id:string|null;expected_revision:number;source_revision:number;quote_revision:number;policy_revision:number;kind:'create';rating:number;text:string};
export type Outcome = 'saved'|'denied'|'stale'|'pending'|'unavailable';

const count=(value:unknown)=>Number.isInteger(value)&&(value as number)>=0;
function reviewPage(value:ReviewPage):ReviewPage {
  if(!value||!Array.isArray(value.items)||!count(value.total)||!Array.isArray(value.distribution)||value.distribution.length!==5||!value.distribution.every(count))throw new Error('invalid_reviews');
  return value;
}
export const sellerReviewsRead=definePageRead({
  key:(seller:string,page:number)=>['transaction-reviews.v1','seller',seller,page],
  ask:(signal,seller:string,page:number)=>request<ReviewPage>(`${root}/sellers/${encodeURIComponent(seller)}?page=${page}`,{signal}).then(reviewPage),
  warm:'open-only',fresh:0,
});
export const releasedPurchasesRead=definePageRead({
  key:(accessFingerprint:string)=>['transaction-reviews.v1','released',accessFingerprint],
  ask:(signal,accessFingerprint:string)=>authenticatedRequest<{items:ReleasedPurchase[]}>('/api/web/v1/orders/v1/releases/reviewable',{signal,cache:'no-store',accessFingerprint}).then(value=>{
    if(!value||!Array.isArray(value.items))throw new Error('invalid_purchases');
    return value;
  }),
  warm:'open-only',fresh:0,
});
export type OwnReview = {purchase_id:string;rating:number;text:string};
/** The signed-in buyer's own saved reviews among these purchases, asked in one read. */
export const ownReviewsRead=definePageRead({
  key:(accessFingerprint:string,purchases:string[])=>['transaction-reviews.v1','own',accessFingerprint,purchases],
  ask:(signal,accessFingerprint:string,purchases:string[])=>authenticatedRequest<{items:OwnReview[]}>(`${root}/mine?${new URLSearchParams(purchases.map(id=>['purchase',id]))}`,{signal,cache:'no-store',accessFingerprint}).then(value=>{
    if(!value||!Array.isArray(value.items)||!value.items.every(item=>typeof item?.purchase_id==='string'&&count(item.rating)&&typeof item.text==='string'))throw new Error('invalid_reviews');
    return value;
  }),
  warm:'open-only',fresh:0,
});
/** The public name of the watch that labels one purchase. */
export const releasedWatchRead=definePageRead({
  key:(listingId:string)=>['transaction-reviews.v1','watch',listingId],
  ask:(signal,listingId:string)=>request<WatchDetail>(`/api/web/v1/catalog/v1/discovery/watches/${encodeURIComponent(listingId)}`,{signal}),
  warm:'open-only',
});
/** Sending the same command again is safe: the service keeps one answer for each operation. */
export async function sendReview(command:ReviewCommand,accessFingerprint:string):Promise<Outcome> {
  try {
    const answer=await authenticatedRequest<{state?:string;operation_id?:string}>(`${root}/purchases/${encodeURIComponent(command.subject_id)}`,{method:'POST',cache:'no-store',accessFingerprint,headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
    if(answer?.operation_id!==command.operation_id)return 'pending';
    if(answer.state==='confirmed')return 'saved';
    return answer.state==='denied'||answer.state==='stale'||answer.state==='unavailable'?answer.state:'pending';
  } catch(error) {
    if(!(error instanceof ApiError))return 'pending';
    if(error.status===404)return 'unavailable';
    return [401,403,422].includes(error.status)?'denied':'pending';
  }
}
