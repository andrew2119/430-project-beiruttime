import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';

/** The latest grant for one accepted quote as it stands now. */
export type GrantStatus = {status:'valid'|'consumed'|'revoked'|'expired'; expires_at:string};
/** One buyer-accepted brand quote waiting for, or holding, an operator review grant. */
export type ReviewItem = {request_id:string; quote_id:string; total_minor:number; currency:string; accepted_at:string;
  grant:GrantStatus|null};
export type ReviewPage = {items:ReviewItem[]; next_cursor:string|null};
/** What the issue step answers: the grant just issued, or the one already held for the quote. */
export type IssuedGrant = {id:string; revision:number; status:GrantStatus['status']; quote_revision:number; expires_at:string};

const base='/api/web/v1/eligibility/v1/brand-grants';

/** Newest acceptances first, a page at a time; an older page continues from the cursor the last one returned. */
export const reviewsRead = definePageRead({
  key:(fingerprint:string,cursor:string|null)=>['brand-grants.v1',fingerprint,cursor],
  warm:'open-only', fresh:0,
  ask:(signal:AbortSignal,fingerprint:string,cursor:string|null)=>
    authenticatedRequest<ReviewPage>(cursor?`${base}?cursor=${encodeURIComponent(cursor)}`:base,{signal,accessFingerprint:fingerprint})
});

/** Issuing twice for the same accepted quote returns the one grant held for it, so a retry is safe. */
export function issueGrant(fingerprint:string,quoteId:string) {
  return authenticatedRequest<IssuedGrant>(base,{method:'POST',accessFingerprint:fingerprint,
    headers:{'content-type':'application/json'},body:JSON.stringify({quote_id:quoteId})});
}
