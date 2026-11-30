'use client';
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/client';
import { discoveryApi } from './api';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';

/**
 * A shop's seller page is published under the business on some records and under the listing account on others.
 * Every link to a seller page asks which one exists, so it never opens "This seller has no public page".
 * No answer, or no page under either, means no link.
 */
async function published(id: string, signal?: AbortSignal) {
  try { return (await discoveryApi.sellerPage(id,signal)).state==='ready'; }
  // A refusal is Identity's answer that there is no page; any other failure is no answer at all.
  catch(error) { if(error instanceof ApiError&&error.status===403) return false; throw error; }
}

/** The watch states both ids, so the stated page is asked first and the listing account's page second. */
export function useWatchSellerPage(seller: WatchDetail['seller']|undefined, enabled: boolean) {
  const stated=seller?.profile_id??(seller?.kind==='private'?seller.id:null);
  const account=stated&&seller?.id&&seller.id!==stated?seller.id:null;
  const found=useQuery({queryKey:['discovery','public','seller-page',stated,account],queryFn:async({signal})=>{
    for(const id of [stated!,account!]) if(await published(id,signal)) return id;
    return null;
  },enabled:!!account&&enabled,retry:false,staleTime:0});
  // A kept answer is dropped when asking again fails.
  return account?found.isError?null:found.data??null:stated;
}

/** A follow keeps only the listing account, so the business is read from one of that account's watches on sale. */
export function useFollowedSellerPage(account: string) {
  const found=useQuery({queryKey:['discovery','public','followed-seller-page',account],queryFn:async({signal})=>{
    if(await published(account,signal)) return account;
    const listing=(await discoveryApi.sellerListings(account,'',signal,1)).items[0];
    if(!listing) return null;
    const business=(await discoveryApi.detail(listing.id,signal)).seller.profile_id;
    return business&&business!==account&&await published(business,signal)?business:null;
  },retry:false,staleTime:0});
  return found.isError?null:found.data??null;
}
