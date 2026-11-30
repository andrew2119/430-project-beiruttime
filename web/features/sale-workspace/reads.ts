'use client';
import { definePageRead } from '@/lib/page-speed/definition';
import { usePageRead } from '@/lib/page-speed/read';
import { ApiError } from '@/lib/api/client';
import { authenticatedRequest } from '@/features/identity/session';
import type { Page } from '@contracts/contracts-catalog/listings/v1';
import type { SectionName, SaleTab } from '@contracts/contracts-comms/seller-workspace';

export function workspaceAddress(organization:string|null,tab:SaleTab,cursors:Partial<Record<SectionName,string>>) {
  const query = new URLSearchParams({tab,limit:'20'});
  if (organization) query.set('organization_id',organization);
  for (const [section,cursor] of Object.entries(cursors).sort()) query.set(`${section}_cursor`,cursor);
  return `/api/web/v1/communications/v2/seller/workspace?${query}`;
}
export function useCurrentListings(fingerprint:string|null,organization:string|null,cursor:string|null) {
  const query = new URLSearchParams({limit:'20'});
  if (organization) query.set('organization_id',organization);
  if (cursor) query.set('before',cursor);
  return useScopedRead<Page>(fingerprint,`/api/web/v1/catalog/v1/seller/listings?${query}`);
}
export type PrivateAnswer<T> = {state:'authorized';value:T}|{state:'denied';status:number};
export async function privateAnswer<T>(ask:()=>Promise<T>):Promise<PrivateAnswer<T>> {
  try { return {state:'authorized',value:await ask()}; }
  catch (error) {
    if (error instanceof ApiError && [401,403].includes(error.status)) return {state:'denied',status:error.status};
    throw error;
  }
}
export const sellerRead = definePageRead({
  key:(fingerprint:string,address:string)=>['seller-workspace-v2',fingerprint,address],
  warm:'open-only', fresh:0,
  ask:(signal,fingerprint:string,address:string)=>privateAnswer(()=>authenticatedRequest<unknown>(address,{signal,accessFingerprint:fingerprint})),
});
export function useScopedRead<T>(fingerprint:string|null,address:string) {
  const query = usePageRead(fingerprint ? sellerRead(fingerprint,address) : null);
  const denied = query.data?.state === 'denied' ? query.data : null;
  const error = denied ? new ApiError(denied.status,'forbidden','') : query.error;
  return {...query,data:query.data?.state === 'authorized' ? query.data.value as T : undefined,
    error,isError:!!error};
}
