'use client';
import { useEffect, useState } from 'react';
import { definePageRead } from '@/lib/page-speed/definition';
import { request } from '@/lib/api/client';
import { validateProfile } from './validate';
import { useAccessContext } from '@/shell/access-context';
import { replacePageQuery } from '@/lib/page-speed/address';
import { usePageRead } from '@/lib/page-speed/read';
import { operationsRequest, type CaseSummary } from '@/features/moderation/api';
export const sellerRead = definePageRead({
 key:(id:string,page:number,operation:string)=>['public-profile.v1',id,page,operation],
 ask:(signal,id,page,operation)=>request<unknown>(`/api/web/v1/identity/v1/public-profiles/${encodeURIComponent(id)}?page=${page}&operation_id=${encodeURIComponent(operation)}`,{signal}).then(value=>validateProfile(value,id,page,operation)),
 warm:'open-only', fresh:0,
});
/** The shared scope owns cancellation and access-bound answers. */
export function useSellerRead(id:string,page:number) {
 const scope=useAccessContext().fingerprint;
 const [reference,setReference]=useState<{id:string;page:number;scope:string|null;operation:string}|null>(null);
 const current=reference?.id===id && reference.page===page && reference.scope===scope?reference:null;
 useEffect(()=>{
  if (current) return;
  const saved=new URL(window.location.href).searchParams.getAll('profile_read');
  const operation=!reference && saved.length===1 && /^[a-zA-Z0-9-]{1,80}$/.test(saved[0]) ? saved[0] : crypto.randomUUID();
  replacePageQuery({profile_read:operation});
  let active=true;
  queueMicrotask(()=>{if (active) setReference({id,page,scope,operation});});
  return ()=>{active=false;};
 },[id,page,scope,current,reference]);
 return current?sellerRead(id,page,current.operation):null;
}

export function useSellerRefresh(refetch:()=>unknown,enabled:boolean) {
 useEffect(()=>{
  const refresh=()=>{if (enabled) void refetch();};
  window.addEventListener('bt:access-change',refresh);
  window.addEventListener('focus',refresh);
  return ()=>{window.removeEventListener('bt:access-change',refresh);window.removeEventListener('focus',refresh);};
 },[enabled,refetch]);
}

/** What a staff case strip looks for: the listing on a watch page, the seller account on a seller page. */
export type CaseTarget = { kind:'listing'|'user'; id:string };
type CasePage = { items:CaseSummary[]; next_offset:number|null };
/** The first page of the trust case queue; the queue has no target filter yet, so the strip filters this page. */
export const caseRead=definePageRead({
 key:(scope:string)=>['moderation-cases.v1',scope,0],
 ask:(signal,scope)=>operationsRequest<CasePage>(scope,'trust','moderation/cases?offset=0',{signal}),
 warm:'open-only',
});
/**
 * The cases still open on one listing or seller, read only for staff. Buyers,
 * guests and a refused read (no review access) all get an empty list, so the
 * strip never shows to them.
 */
export function useOpenCases(target:CaseTarget|null):CaseSummary[] {
 const {fingerprint,roles}=useAccessContext();
 const staff=!!target?.id&&!!fingerprint&&roles.includes('operator');
 const answer=usePageRead(staff&&fingerprint?caseRead(fingerprint):null);
 if (!target||!staff||!answer.isSuccess||!Array.isArray(answer.data?.items)) return [];
 return answer.data.items.filter(item=>item.target_kind===target.kind&&item.target_id===target.id&&item.status!=='decided');
}
