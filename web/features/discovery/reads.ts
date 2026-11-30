import { ApiError } from '@/lib/api/client';
import { authenticatedRequest } from '@/features/identity/session';
import { definePageRead } from '@/lib/page-speed/definition';
import type { BuyerWorkspace } from '@contracts/contracts-comms/buyer-workspace';
import { discoveryApi } from './api';
import { writeSearch, type SearchState } from './url-state';

/**
 * One read definition per kind of public watch answer. The watch page, a card's seller line, the
 * comparison tray and a warm from a link all ask the same question under the same key, so whichever
 * asks first answers the others. Each kind has one freshness clock.
 */
export const watchRead = definePageRead({
  key:(id:string)=>['discovery.watch.v1',id], warm:'safe', fresh:'moment',
  ask:(signal,id:string)=>discoveryApi.detail(id,signal),
});
/** A search list. Asking again is cheap: an unchanged list answers only that it has not changed. */
export const searchRead = definePageRead({
  key:(state:SearchState)=>['discovery.search.v1',writeSearch(state)], warm:'safe', fresh:'now',
  ask:(signal,state:SearchState)=>discoveryApi.search(state,signal),
});
export const auctionRead = definePageRead({
  key:(id:string)=>['discovery.auction.v1',id], warm:'safe', fresh:'moment',
  ask:(signal,id:string)=>discoveryApi.auction(id,signal),
});
export const sellerListingsRead = definePageRead({
  key:(seller:string,cursor:string)=>['discovery.seller-listings.v1',seller,cursor], warm:'safe', fresh:'now',
  ask:(signal,seller:string,cursor:string)=>discoveryApi.sellerListings(seller,cursor,signal),
});
export const historyRead = definePageRead({
  key:(id:string,listingRevision:number,revision:number,cursor:string)=>['discovery.history.v1',id,listingRevision,revision,cursor], warm:'safe', fresh:'now',
  ask:(signal,id:string,listingRevision:number,revision:number,cursor:string)=>discoveryApi.history(id,cursor,listingRevision,revision,signal),
});

/** A refusal is Identity's answer that there is no page; any other failure is no answer at all. */
async function published(id:string,signal:AbortSignal) {
  try {return (await discoveryApi.sellerPage(id,signal)).state === 'ready';}
  catch (error) {if (error instanceof ApiError && error.status === 403) return false;throw error;}
}
/** Which of a watch's two seller ids has a public page: the stated one first, the listing account second. */
export const sellerPageRead = definePageRead({
  key:(stated:string,account:string)=>['discovery.seller-page.v1',stated,account], warm:'safe', fresh:'now',
  ask:async(signal,stated:string,account:string)=>{for (const id of [stated,account]) if (await published(id,signal)) return id;return null;},
});
/** A follow keeps only the listing account, so the business is read from one of that account's watches on sale. */
export const followedSellerPageRead = definePageRead({
  key:(account:string)=>['discovery.followed-seller-page.v1',account], warm:'safe', fresh:'now',
  ask:async(signal,account:string):Promise<string|null>=>{
    if (await published(account,signal)) return account;
    const listing = (await discoveryApi.sellerListings(account,'',signal,1)).items[0];
    if (!listing) return null;
    const business = (await discoveryApi.detail(listing.id,signal)).seller.profile_id;
    return business && business !== account && await published(business,signal) ? business : null;
  },
});
/** The signed-in buyer's own workspace. Private, so it is asked only when a page that shows it opens. */
export const buyerWorkspaceRead = definePageRead({
  key:(fingerprint:string)=>['discovery.buyer-workspace.v1',fingerprint], warm:'open-only', fresh:'now',
  ask:(signal,fingerprint:string)=>authenticatedRequest<BuyerWorkspace>('/api/web/v1/communications/v1/buyer-workspace',{signal,accessFingerprint:fingerprint}),
});
