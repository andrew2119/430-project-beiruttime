import { definePageRead } from '@/lib/page-speed/definition';
import { request } from '@/lib/api/client';
import { authenticatedRequest } from '@/features/identity/session';
import type { WorkContext } from '@contracts/contracts-service/authorized-work/v1';
/** Each business's public name, from its public record. One that cannot be read is left out. */
export const businessNamesRead=definePageRead({
  key:(organizations:string)=>['authorized-work-business-names.v1',organizations],
  ask:async(signal:AbortSignal,organizations:string)=>Object.fromEntries(await Promise.all(organizations.split(',').map(async id=>{
    const record=await request<{public_name?:unknown}>(`/api/web/v1/identity/v1/businesses/${encodeURIComponent(id)}`,{signal}).catch(()=>null);
    return [id,typeof record?.public_name==='string'?record.public_name.trim():''] as const;
  }))),
  warm:'open-only',
});
export const workRead = definePageRead({
  key:(fingerprint:string,subject:string)=>['authorized-work.v1',fingerprint,subject],
  ask:(signal:AbortSignal,fingerprint:string,subject:string)=>authenticatedRequest<WorkContext>(
    `/api/web/v1/service-operations/internal/v1/authorized-work/subjects/${encodeURIComponent(subject)}`,
    {signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});

export type History = {items:{operation_id:string;kind:string;note:string;observed_at:string;next_action:string}[];total:number;next_offset:number|null;complete:boolean;release_eligible:false};
export const historyRead = definePageRead({
  key:(fingerprint:string,subject:string,offset:number)=>['authorized-work-history.v1',fingerprint,subject,offset],
  ask:(signal:AbortSignal,fingerprint:string,subject:string,offset:number)=>authenticatedRequest<History>(
    `/api/web/v1/service-operations/internal/v1/authorized-work/subjects/${encodeURIComponent(subject)}/observations?offset=${offset}`,
    {signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
