import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';

/** Why Orders will not release a sale yet, as it names each reason. */
export type Condition = 'stale_revision'|'binding_changed'|'sources_unavailable'|'economics_unaccepted'|'payment_not_held'|'principal_unavailable'|'refund_active'|'recipient_unverified'|'inspection_required'|'assurance_required'|'quality_required'|'receipt_required'|'window_open'|'hold_active'|'hold_unknown'|'release_exists';

/** The parts of the Orders release preview this page shows or sends back. */
export type ReleasePreview = {
  snapshot:{subject_id:string;watch_id:string;revision:number;organization_id:string|null;currency:string;principal_minor:number;business_fee_minor:number;quote_id:string;quote_revision:number;policy_revision:number;recipient_id:string;recipient_revision:number};
  missing:Condition[];
  closes_at:string|null;
};
export type Payout = {order_id:string;shop_name:string|null;state:'ready'|'unavailable';preview:ReleasePreview|null};
export type ReleaseResult = {state:'denied'|'pending'|'paid_out'|'unavailable';missing:Condition[];net_minor:number|null};

const base='/api/web/v1/orders/v1/releases';

/** The received shop sales the signed-in money operator may release. */
export const payoutsRead = definePageRead({
  key:(fingerprint:string)=>['shop-payouts.v1',fingerprint],
  warm:'open-only', fresh:0,
  ask:(signal:AbortSignal,fingerprint:string)=>authenticatedRequest<{items:Payout[]}>(`${base}/assigned`,{signal,accessFingerprint:fingerprint})
});

/** The release command, bound to exactly the preview the operator was shown. */
export function releaseCommand(preview:ReleasePreview,actorId:string,operationId:string) {
  const source=preview.snapshot;
  return {schema_version:'orders.releases.v1',operation_id:operationId,actor_id:actorId,expected_revision:source.revision,
    organization_id:source.organization_id,subject_id:source.subject_id,watch_id:source.watch_id,quote_id:source.quote_id,
    quote_revision:source.quote_revision,policy_revision:source.policy_revision,recipient_id:source.recipient_id,
    recipient_revision:source.recipient_revision};
}

/** One release. The same operation id names the same release, so a repeated press cannot pay twice. */
export function releasePayout(fingerprint:string,preview:ReleasePreview,actorId:string,operationId:string) {
  return authenticatedRequest<ReleaseResult>(base,{method:'POST',accessFingerprint:fingerprint,
    headers:{'content-type':'application/json','Idempotency-Key':operationId},
    body:JSON.stringify(releaseCommand(preview,actorId,operationId))});
}

/** Where a payout stands: released already, ready now, or held back by the reasons listed. */
export function payoutStatus(missing:readonly Condition[]):'done'|'ready'|'blocked' {
  if(missing.includes('release_exists'))return 'done';
  return missing.length===0?'ready':'blocked';
}

/** The reasons to say, once each; a moved record reads the same as a stale one. */
export function reasons(missing:readonly Condition[]):Exclude<Condition,'release_exists'|'binding_changed'>[] {
  const named=missing.filter(reason=>reason!=='release_exists').map(reason=>reason==='binding_changed'?'stale_revision':reason);
  return [...new Set(named)] as Exclude<Condition,'release_exists'|'binding_changed'>[];
}

/** The buyer's window: not started, open until a time, or closed at it. */
export function windowState(closesAt:string|null,now:number):'none'|'open'|'closed' {
  if(!closesAt)return 'none';
  return Date.parse(closesAt)>now?'open':'closed';
}
