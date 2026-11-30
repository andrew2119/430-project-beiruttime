import { request, requestValidated } from '@/lib/api/client';
import type { AuctionRead, HistoryPage, SearchPage, WatchDetail } from '@contracts/contracts-catalog/discovery';
import type { SellerPageAnswer } from '@contracts/contracts-identity/public-profile';
import { requestSearch, type SearchState } from './url-state';
const base='/api/web/v1/catalog/v1/discovery/watches';
export const discoveryApi = {
  search: (state: SearchState, signal?: AbortSignal) => requestValidated<SearchPage>(`${base}?${requestSearch(state)}`,{signal}),
  sellerListings: (id: string, cursor: string, signal?: AbortSignal, limit?: number) => requestValidated<SearchPage>(`${base}?${new URLSearchParams({seller_id:id,cursor,...(limit?{limit:String(limit)}:{})})}`,{signal}),
  // The first page of what a business has on sale now, asked by its business record.
  dealerListings: (business: string, signal?: AbortSignal) => requestValidated<{items:{id:string}[]}>(`/api/web/v1/catalog/v1/discovery/sellers/dealer/${encodeURIComponent(business)}/listings`,{signal}),
  // Identity answers which of these ids has a public seller page, or none; an id it has no page for is never refused.
  sellerPage: (ids: {business?: string; account?: string}, signal?: AbortSignal) => request<SellerPageAnswer>(`/api/web/v1/identity/v1/public-seller-pages?${new URLSearchParams(Object.entries(ids).filter((entry): entry is [string,string] => !!entry[1]))}`,{signal}),
  detail: (id: string, signal?: AbortSignal) => request<WatchDetail>(`${base}/${encodeURIComponent(id)}`,{signal}),
  history: (id: string, cursor: string, listingRevision: number, revision: number, signal?: AbortSignal) => request<HistoryPage>(`${base}/${encodeURIComponent(id)}/history?${new URLSearchParams({cursor,listing_revision:String(listingRevision),revision:String(revision)})}`,{signal}),
  auction: (id: string, signal?: AbortSignal) => request<AuctionRead>(`${base}/${encodeURIComponent(id)}/auction`,{signal}),
};
