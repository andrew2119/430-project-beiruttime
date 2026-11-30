import { ApiError, request } from '@/lib/api/client';
import { authenticatedRequest } from '@/features/identity/session';
import type { PolicySnapshot, SellerPolicySnapshot, LegacyOperationSnapshot } from '@contracts/contracts-auction/policy';
export const root='/api/web/v1/auction/v1';
const current='/api/web/v1/auction/v2';
export const readPolicy=(id:string,signal?:AbortSignal)=>request<PolicySnapshot>(`${current}/auctions/${encodeURIComponent(id)}/policy`,{signal});
export const readSellerPolicy=(id:string,owner:string,signal?:AbortSignal,organization='')=>authenticatedRequest<SellerPolicySnapshot>(`${current}/seller/auctions/${encodeURIComponent(id)}/policy${organization?'?organization_id='+encodeURIComponent(organization):''}`,{accessFingerprint:owner,signal});
export const readLegacyOperation=(id:string,owner:string,signal?:AbortSignal)=>authenticatedRequest<{operation:LegacyOperationSnapshot|null}>(`${current}/auctions/${encodeURIComponent(id)}/my-prebid`,{accessFingerprint:owner,signal});
export type SellerAction='cancel'|'seller_end';
export type SellerActionOutcome={operation_id:string;status:'succeeded'|'pending'|'denied';code:string;action:SellerAction};
/** The seller's own no-bid cancel or end-early. The same key is reused for a retry, so a lost reply never acts twice. */
export async function requestSellerAction(id:string,owner:string,command:{action:SellerAction;reason:string;revision:number;key:string},organization='',signal?:AbortSignal):Promise<SellerActionOutcome>{
  const scope=organization?'?organization_id='+encodeURIComponent(organization):'';
  try {
    return await authenticatedRequest<SellerActionOutcome>(`${root}/auctions/${encodeURIComponent(id)}/exceptions${scope}`,{method:'POST',accessFingerprint:owner,signal,
      headers:{'Content-Type':'application/json','Idempotency-Key':command.key,'If-Match':`"${command.revision}"`},body:JSON.stringify({action:command.action,reason:command.reason})});
  } catch(error) {
    if(error instanceof ApiError&&error.status>=500&&!signal?.aborted) {
      try { return await authenticatedRequest<SellerActionOutcome>(`${root}/auction-operations/by-key/${encodeURIComponent(command.key)}${scope}`,{accessFingerprint:owner,signal}); }
      catch { /* Not recorded or not readable yet: the caller keeps the same key for an explicit retry. */ }
    }
    throw error;
  }
}
