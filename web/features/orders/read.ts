import { authenticatedRequest } from '@/features/identity/session';
import { request } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';
import type { Order } from '@contracts/contracts-orders/allocation';
import type { OrderRecord } from '@contracts/contracts-orders/journal/record';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import type { Handover, HandoverItem, Payout, ReceiptItem, Refund, RefundDue, ReturnItem, ReturnRecord } from '@contracts/contracts-orders/journal/after-order';

const root='/api/web/v1/orders/v1/orders';
const selected=(organization:string)=>organization?`?organization_id=${encodeURIComponent(organization)}`:'';
export const ordersRead=definePageRead({
  key:(scope:string,organization:string)=>['orders.v1',scope,organization],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,organization:string)=>authenticatedRequest<{items:Order[]}>(root+selected(organization),{signal,accessFingerprint:scope}),
});
export const recordRead=definePageRead({
  key:(scope:string,id:string,organization:string)=>['order-record.v1',scope,id,organization],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,id:string,organization:string)=>authenticatedRequest<OrderRecord>(`${root}/${encodeURIComponent(id)}/record${selected(organization)}`,{signal,accessFingerprint:scope}),
});
/** One order, read by itself so that an older order is found as surely as a recent one. */
export const orderRead=definePageRead({
  key:(scope:string,id:string,organization:string)=>['order-one.v1',scope,id,organization],warm:'open-only',
  ask:(signal:AbortSignal,scope:string,id:string,organization:string)=>authenticatedRequest<{order:Order}>(`${root}/${encodeURIComponent(id)}${selected(organization)}`,{signal,accessFingerprint:scope}),
});
export const orderWatchRead=definePageRead({
  key:(listing:string)=>['order-watch.v1',listing],warm:'open-only',
  ask:(signal:AbortSignal,listing:string)=>request<WatchDetail>(`/api/web/v1/catalog/v1/discovery/watches/${encodeURIComponent(listing)}`,{signal}),
});
/** Catalog's own title of listings the signed-in buyer bought, which outlives the sale (at most 50 at a time). */
export const ownedTitlesRead=definePageRead({
  key:(scope:string,ids:string)=>['order-owned-titles.v1',scope,ids],warm:'open-only',
  ask:(signal:AbortSignal,scope:string,ids:string)=>authenticatedRequest<{items:{id:string;brand:string|null;model:string|null;reference:string|null}[]}>(`/api/web/v1/catalog/v1/buyer/owned-watch-titles?ids=${ids}`,{signal,accessFingerprint:scope}),
});
const api='/api/web/v1/orders/v1';
export const receiptsRead=definePageRead({
  key:(scope:string,organization:string)=>['order-receipts.v1',scope,organization],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,organization:string)=>authenticatedRequest<{items:ReceiptItem[]}>(`${api}/receipts${selected(organization)}`,{signal,accessFingerprint:scope}),
});
export const refundsRead=definePageRead({
  key:(scope:string)=>['order-refunds.v1',scope],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string)=>authenticatedRequest<{items:Refund[];due?:RefundDue[]}>(`${api}/refunds`,{signal,accessFingerprint:scope}),
});
export function carryOutRefund(scope:string,id:string,body:string,key:string) {
  return authenticatedRequest<{state:string}>(`${api}/refunds/${encodeURIComponent(id)}`,
    {method:'POST',body,headers:{'Content-Type':'application/json','Idempotency-Key':key},accessFingerprint:scope});
}
export const payoutsRead=definePageRead({
  key:(scope:string,organization:string)=>['order-payouts.v1',scope,organization],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,organization:string)=>authenticatedRequest<{items:Payout[]}>(`${api}/payouts${selected(organization)}`,{signal,accessFingerprint:scope}),
});
export const deliveriesRead=definePageRead({
  key:(scope:string,organization:string)=>['order-deliveries.v1',scope,organization],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,organization:string)=>authenticatedRequest<{items:HandoverItem[]}>(`${api}/order-handovers${selected(organization)}`,{signal,accessFingerprint:scope}),
});
export const deliveryRead=definePageRead({
  key:(scope:string,id:string,organization:string)=>['order-delivery.v1',scope,id,organization],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,id:string,organization:string)=>authenticatedRequest<Handover>(`${api}/order-handovers/${encodeURIComponent(id)}${selected(organization)}`,{signal,accessFingerprint:scope}),
});
const RECORDED={handover:['order-handovers','handovers'],receipt:['order-handovers','buyer-receipts'],
  expert_receipt:['order-handovers','expert-receipts'],expert_handover:['order-handovers','expert-handovers'],return:['order-returns','receipts'],
  request:['order-returns','requests'],decision:['order-returns','decisions']} as const;
export function recordHandover(scope:string,id:string,organization:string,kind:keyof typeof RECORDED,body:string,key:string) {
  const [record,path]=RECORDED[kind];
  return authenticatedRequest<{state:string}>(`${api}/${record}/${encodeURIComponent(id)}/${path}${selected(organization)}`,
    {method:'POST',body,headers:{'Content-Type':'application/json','Idempotency-Key':key},accessFingerprint:scope});
}
export const returnsRead=definePageRead({
  key:(scope:string,organization:string)=>['order-returns.v1',scope,organization],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,organization:string)=>authenticatedRequest<{items:ReturnItem[]}>(`${api}/order-returns${selected(organization)}`,{signal,accessFingerprint:scope}),
});
export const returnRead=definePageRead({
  key:(scope:string,id:string,organization:string)=>['order-return.v1',scope,id,organization],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,id:string,organization:string)=>authenticatedRequest<ReturnRecord>(`${api}/order-returns/${encodeURIComponent(id)}${selected(organization)}`,{signal,accessFingerprint:scope}),
});
