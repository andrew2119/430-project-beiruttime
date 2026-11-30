'use client';
import {definePageRead} from '@/lib/page-speed/definition';
import {authenticatedRequest} from '@/features/identity/session';

export type Result={schema_version:1;state:'succeeded'|'denied'|'pending';revision:number;operation_id?:string|null;code?:string;subject_id:string;organization_id:string|null;method?:string;reference?:string;pending_reason?:string;expected_revision?:number|null};
export type RecipientScope={owner:string;subject:string;organization:string|null};
export const root='/api/web/v1/orders/v1/payout-recipients';
/** A business's account is asked for under that business, so identity selects it for the request; a private seller's carries no business. */
export const recipientPath=(organization:string|null,path='')=>`${root}${path}${organization?`?organization_id=${encodeURIComponent(organization)}`:''}`;
// A private answer: read when the page opens, never on hover or focus elsewhere. A kept answer is shown
// while the page asks again, so a change made since never hides behind an older one.
export const recipientRead=definePageRead({
 key:(scope:RecipientScope)=>['payout-recipients-v1',scope.owner,scope.subject,scope.organization],
 warm:'open-only',fresh:0,
 ask:async (signal,scope:RecipientScope):Promise<Result>=>{
  const result=await authenticatedRequest<Result>(recipientPath(scope.organization),{signal,accessFingerprint:scope.owner});
  if(result.schema_version!==1||!Number.isSafeInteger(result.revision)||result.revision<0||
     result.subject_id!==scope.subject||result.organization_id!==scope.organization||
     !['succeeded','denied','pending'].includes(result.state))throw Error('invalid_recipient_response');
  return result;
 },
});
