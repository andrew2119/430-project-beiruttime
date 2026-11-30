import { authenticatedRequest } from '@/features/identity/session';
import { request } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';
import type { Order } from '@contracts/contracts-orders/allocation';
import type { OrderRecord } from '@contracts/contracts-orders/journal/record';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import type { Handover, HandoverItem, Payout, ReceiptItem, Refund } from '@contracts/contracts-orders/journal/after-order';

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
export const orderWatchRead=definePageRead({
  key:(listing:string)=>['order-watch.v1',listing],warm:'open-only',
  ask:(signal:AbortSignal,listing:string)=>request<WatchDetail>(`/api/web/v1/catalog/v1/discovery/watches/${encodeURIComponent(listing)}`,{signal}),
});
const api='/api/web/v1/orders/v1';
export const receiptsRead=definePageRead({
  key:(scope:string,organization:string)=>['order-receipts.v1',scope,organization],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,organization:string)=>authenticatedRequest<{items:ReceiptItem[]}>(`${api}/receipts${selected(organization)}`,{signal,accessFingerprint:scope}),
});
export const refundsRead=definePageRead({
  key:(scope:string)=>['order-refunds.v1',scope],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string)=>authenticatedRequest<{items:Refund[]}>(`${api}/refunds`,{signal,accessFingerprint:scope}),
});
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
export function recordHandover(scope:string,id:string,organization:string,kind:'handover'|'receipt',body:string,key:string) {
  const path=kind==='handover'?'handovers':'buyer-receipts';
  return authenticatedRequest<{state:string}>(`${api}/order-handovers/${encodeURIComponent(id)}/${path}${selected(organization)}`,
    {method:'POST',body,headers:{'Content-Type':'application/json','Idempotency-Key':key},accessFingerprint:scope});
}
