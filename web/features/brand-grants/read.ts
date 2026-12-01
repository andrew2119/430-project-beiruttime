import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';

/** The latest grant an operator issued for one accepted quote. */
export type GrantSummary = {id:string; revision:number; status:'valid'|'consumed'|'revoked'|'expired';
  reviewer_id:string; quote_revision:number; expires_at:string; created_at:string};
/** One buyer-accepted brand quote waiting for, or holding, an operator review grant. */
export type ReviewItem = {quote_id:string; quote_revision:number; request_id:string; request_revision:number;
  buyer_id:string; organization_id:string; total_minor:number; currency:string; accepted_at:string;
  grant:GrantSummary|null};

const base='/api/web/v1/eligibility/v1/brand-grants';

export const reviewsRead = definePageRead({
  key:(fingerprint:string)=>['brand-grants.v1',fingerprint],
  warm:'open-only', fresh:0,
  ask:(signal:AbortSignal,fingerprint:string)=>authenticatedRequest<{items:ReviewItem[]}>(base,{signal,accessFingerprint:fingerprint})
});

/** Issuing twice for the same accepted quote returns the one open grant, so a retry is safe. */
export function issueGrant(fingerprint:string,quoteId:string) {
  return authenticatedRequest<GrantSummary>(base,{method:'POST',accessFingerprint:fingerprint,
    headers:{'content-type':'application/json'},body:JSON.stringify({quote_id:quoteId})});
}
