import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';

export const changesRoot='/api/web/v1/orders/v1';
export const selected=(organization:string)=>organization?`?organization_id=${encodeURIComponent(organization)}`:'';

export type Change={change_id:string;order_id:string;state:'asked'|'accepted'|'declined';request:string;reply:string;asked_at:string;answered_at:string|null};
export type OrderChangeState={role:'buyer'|'business';can_ask:boolean;can_answer:boolean;can_accept:boolean;items:Change[]};
export type ListedChange=Change&{listing_id:string|null;can_answer:boolean;can_accept:boolean};
export type ChangeList={role:'buyer'|'business';items:ListedChange[]};

export const orderChangesRead=definePageRead({
 key:(scope:string,order:string,organization:string)=>['order-changes.v1',scope,order,organization],warm:'open-only',fresh:0,
 ask:(signal:AbortSignal,scope:string,order:string,organization:string)=>authenticatedRequest<OrderChangeState>(`${changesRoot}/orders/${encodeURIComponent(order)}/changes${selected(organization)}`,{signal,accessFingerprint:scope}),
});
export const changeListRead=definePageRead({
 key:(scope:string,organization:string)=>['order-change-list.v1',scope,organization],warm:'open-only',fresh:0,
 ask:(signal:AbortSignal,scope:string,organization:string)=>authenticatedRequest<ChangeList>(`${changesRoot}/order-changes${selected(organization)}`,{signal,accessFingerprint:scope}),
});
