import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';

/** The request a signed-in customer has open with the business they chose for servicing. */
export type CareCase = {request_id:string;watch_id:string;organization_id:string;customer_id:string;business_name:string|null;
  /** The services the chosen business lists on its public profile. */
  capabilities:string[]};

export const careCaseRead = definePageRead({
  key:(access:string)=>['care-cases.v1',access],
  warm:'open-only', fresh:0,
  ask:(signal:AbortSignal,access:string)=>authenticatedRequest<{case:CareCase|null}>(
    '/api/web/v1/service-operations/v1/care-cases/current',{signal,accessFingerprint:access}),
});
