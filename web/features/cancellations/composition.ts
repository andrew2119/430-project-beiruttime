'use client';
import type {WatchDetail} from '@contracts/contracts-catalog/discovery';
import type {Order} from '@contracts/contracts-orders/allocation';
import {buyNowApi} from '@/features/buy-now/api';
import {authenticatedRequest} from '@/features/identity/session';
import {definePageRead} from '@/lib/page-speed/definition';

/** The person's own orders, so a cancellation is picked from a list and no reference is typed. */
export const cancellationRead=definePageRead({
 key:()=>['cancellations','orders'],warm:'open-only',fresh:0,
 ask:(signal):Promise<{items:Order[]}>=>buyNowApi.orders(signal),
});
/** The public name and photo that label one order in the list. */
export const cancellationWatchRead=definePageRead({
 key:(listingId:string)=>['cancellations','watch',listingId],warm:'open-only',
 ask:(signal,listingId:string):Promise<WatchDetail>=>buyNowApi.watch(listingId,signal),
});
/** The answer to one request, read only when the person asks, never kept between visits. */
export function operationLookup(accessFingerprint:string){
 return <T,>(url:string)=>authenticatedRequest<T>(url,{method:'GET',cache:'no-store',accessFingerprint});
}
