'use client';
import { useQuery } from '@tanstack/react-query';
import { discoveryApi } from './api';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';

/**
 * A shop's seller page is published under the business on some records and under the listing account on others.
 * Every link to a seller page asks Identity which one exists, so it never opens "This seller has no public page".
 * The one question always answers, so the page never makes a read it expects to be refused.
 * No answer, or no page under either, means no link.
 */
async function pageOf(ids: {business?: string; account?: string}, signal?: AbortSignal) {
  return (await discoveryApi.sellerPage(ids,signal)).id;
}

/** The watch states both ids, so one question names whichever has a page, the stated one first. */
export function useWatchSellerPage(seller: WatchDetail['seller']|undefined, enabled: boolean) {
  const stated=seller?.profile_id??(seller?.kind==='private'?seller.id:null);
  const account=stated&&seller?.id&&seller.id!==stated?seller.id:null;
  const found=useQuery({queryKey:['discovery','public','seller-page',stated,account],
    queryFn:({signal})=>pageOf({business:stated!,account:account!},signal),
    enabled:!!account&&enabled,retry:false,staleTime:0});
  // A kept answer is dropped when asking again fails.
  return account?found.isError?null:found.data??null:stated;
}

/** A follow keeps only the listing account, so the business is read from one of that account's watches on sale. */
export function useFollowedSellerPage(account: string) {
  const found=useQuery({queryKey:['discovery','public','followed-seller-page',account],queryFn:async({signal})=>{
    if(await pageOf({account},signal)) return account;
    const listing=(await discoveryApi.sellerListings(account,'',signal,1)).items[0];
    if(!listing) return null;
    const business=(await discoveryApi.detail(listing.id,signal)).seller.profile_id;
    return business&&business!==account?await pageOf({business},signal):null;
  },retry:false,staleTime:0});
  return found.isError?null:found.data??null;
}
