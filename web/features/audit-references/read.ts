import { authenticatedRequest } from '@/features/identity/session';
import { ApiError, request } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';
import type { AuditQuery, AuditResult, OperationResult, Source } from '@contracts/contracts-comms/audit-references';
import type { OfficialBusiness } from '@contracts/contracts-identity/businesses';
import type { Page } from '@contracts/contracts-identity/businesses/workspace_v2';
const base = '/api/web/v1/communications/v1/audit-references';
export const auditRead = definePageRead({
  key:(scope:string,source:Source,query:AuditQuery)=>['audit-references.v1',scope,source,query],
  ask:(signal:AbortSignal,scope:string,source:Source,query:AuditQuery)=>{
    const params = new URLSearchParams({source});
    for (const [key,value] of Object.entries(query)) if (value !== undefined) params.set(key,String(value));
    return authenticatedRequest<AuditResult>(`${base}?${params}`,{signal,accessFingerprint:scope});
  },warm:'open-only',fresh:0,
});
export const operationRead = definePageRead({
  key:(scope:string,source:Source,organization:string,id:string,revision:number)=>['audit-operation.v1',scope,source,organization,id,revision],
  ask:(signal:AbortSignal,scope:string,source:Source,organization:string,id:string,revision:number)=>authenticatedRequest<OperationResult>(
    `${base}/operations/${encodeURIComponent(id)}?${new URLSearchParams({source,organization_id:organization,expected_revision:String(revision)})}`,{signal,accessFingerprint:scope}),
  warm:'open-only',fresh:0,
});
export type Business = Pick<OfficialBusiness,'id'|'public_name'>;
const directory = '/api/web/v1/identity/v2/businesses', pageSize = 25;
async function businessPage(signal:AbortSignal,page:number) {
  const answer = await request<Page<OfficialBusiness>>(`${directory}?page=${page}&page_size=${pageSize}`,{signal});
  if (!Array.isArray(answer.items) || answer.items.length>pageSize || answer.page!==page || answer.page_size!==pageSize
    || !Number.isSafeInteger(answer.total) || answer.total<0) throw new ApiError(503,'unavailable','');
  return answer;
}
// A platform reader chooses among every active business, so the directory is read to its last page, four pages at a time.
export const businessesRead = definePageRead({
  key:(scope:string)=>['audit-businesses.v1',scope],
  ask:async(signal:AbortSignal,scope:string)=>{
    // The scope keeps each signed-in reader's copy apart; the directory itself is public.
    void scope;
    const first = await businessPage(signal,1), pages = [first];
    const rest = Array.from({length:Math.max(0,Math.ceil(first.total/pageSize)-1)},(_,index)=>index+2);
    for (let start = 0; start < rest.length; start += 4)
      pages.push(...await Promise.all(rest.slice(start,start+4).map(page=>businessPage(signal,page))));
    const seen = new Map<string,Business>();
    for (const {id,public_name} of pages.flatMap(page=>page.items)) seen.set(id,{id,public_name});
    return [...seen.values()];
  },warm:'open-only',fresh:0,
});
