'use client';
import { authenticatedRequest } from '@/features/identity/session';
import { request } from '@/lib/api/client';
import type { Availability, BuyerReservation, Order } from '@contracts/contracts-orders/allocation';
import type { Photo, WatchDetail } from '@contracts/contracts-catalog/discovery';
const root='/api/web/v1/orders/v1';
/** One window of the buyer's own active reservations, newest first. */
export const RESERVATION_WINDOW=20;
export type ReservationPage={items:BuyerReservation[];next_cursor:string|null};
/** What a reservation row needs to name its watch: never more than the public watch page shows. */
export type WatchSummary={name:string;photo:{url:string;alt:string}|null;price:{amount:string;currency:'USD'}|null};
const publicPhoto=/^\/(?:demo\/watches\/[A-Za-z0-9_./-]+|api\/(?:web|mobile)\/v1\/catalog\/v1\/listings\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+)$/;
/** Only same-origin public watch media renders; anything else falls back to the placeholder. */
export function publicPhotoURL(url:unknown):string|null{
  return typeof url==='string'&&publicPhoto.test(url)&&!/[\\\s?#%]/.test(url)&&!url.includes('..')?url:null;
}
export function watchSummary(detail:WatchDetail,locale:'en'|'ar'):WatchSummary{
  const name=[detail.brand,detail.model].map(part=>part?.trim()).filter(Boolean).join(' ')||detail.title.trim();
  const photo:Photo|null=detail.thumbnail??detail.photos?.[0]??null,url=publicPhotoURL(photo?.url);
  return {name,photo:url&&photo?{url,alt:(locale==='ar'?photo.alt_ar:null)||photo.alt||name}:null,price:detail.price};
}
export const buyNowApi={
  availability:(id:string,signal?:AbortSignal)=>request<Availability>(`${root}/watches/${encodeURIComponent(id)}/availability`,{signal}),
  listingAvailability:(id:string,signal?:AbortSignal)=>request<Availability>(`${root}/listings/${encodeURIComponent(id)}/availability`,{signal}),
  orders:(signal?:AbortSignal)=>authenticatedRequest<{items:Order[]}>(`${root}/orders`,{signal}),
  order:(id:string,signal?:AbortSignal,organization:string|null=null)=>authenticatedRequest<{order:Order;history:{action:string;reason:string;revision:number;occurred_at:string}[]}>(`${root}/orders/${encodeURIComponent(id)}${organization?'?organization_id='+encodeURIComponent(organization):''}`,{signal}),
  reservations:(cursor:string|null,signal?:AbortSignal)=>authenticatedRequest<ReservationPage>(`${root}/me/reservations?${new URLSearchParams(cursor?{limit:String(RESERVATION_WINDOW),cursor}:{limit:String(RESERVATION_WINDOW)})}`,{signal}),
  watch:(listingId:string,signal?:AbortSignal)=>request<WatchDetail>(`/api/web/v1/catalog/v1/discovery/watches/${encodeURIComponent(listingId)}`,{signal}),
};
