'use client';
import { useEffect, useState } from 'react';
import { definePageRead } from '@/lib/page-speed/definition';
import { request } from '@/lib/api/client';
import type { CompletedSales } from '@contracts/contracts-orders/journal/after-order';
import { validateProfile } from './validate';
import { useAccessContext } from '@/shell/access-context';
export const sellerRead = definePageRead({
 key:(id:string,page:number,operation:string)=>['public-profile.v1',id,page,operation],
 ask:(signal,id,page,operation)=>request<unknown>(`/api/web/v1/identity/v1/public-profiles/${encodeURIComponent(id)}?page=${page}&operation_id=${encodeURIComponent(operation)}`,{signal}).then(value=>validateProfile(value,id,page,operation)),
 warm:'open-only', fresh:0,
});
const REFERENCE=/^[a-zA-Z0-9-]{1,80}$/;
const kept=(id:string,page:number)=>`bt:profile-read:${id}:${page}`;

/** The read reference a reload or a language change reuses: kept for the tab, never in the address.
 * An address that still carries the old profile_read value is read once and then cleaned. */
function savedReference(id:string,page:number) {
 const url=new URL(window.location.href), carried=url.searchParams.getAll('profile_read');
 if (carried.length) { url.searchParams.delete('profile_read'); window.history.replaceState(window.history.state,'',url); }
 if (carried.length===1 && REFERENCE.test(carried[0])) return carried[0];
 try { const value=sessionStorage.getItem(kept(id,page)); return value && REFERENCE.test(value) ? value : null; } catch { return null; }
}

function keepReference(id:string,page:number,operation:string) {
 try { sessionStorage.setItem(kept(id,page),operation); } catch { /* the reference then lives only on this page */ }
}

/** A shop's completed sales: watch and date only, never a buyer or a price. Public, so a link to the page may warm it. */
export const completedSalesRead = definePageRead({
 key:(id:string)=>['orders.completed-sales.v1',id],
 ask:(signal,id:string)=>request<CompletedSales>(`/api/web/v1/orders/v1/sellers/${encodeURIComponent(id)}/completed-sales`,{signal}),
 warm:'safe', fresh:'now',
});
/** The shared scope owns cancellation and access-bound answers. */
export function useSellerRead(id:string,page:number) {
 const scope=useAccessContext().fingerprint;
 const [reference,setReference]=useState<{id:string;page:number;scope:string|null;operation:string}|null>(null);
 const current=reference?.id===id && reference.page===page && reference.scope===scope?reference:null;
 useEffect(()=>{
  if (current) return;
  // Changed access replaces the reference; a first read on this page reuses the kept one.
  const saved=reference ? null : savedReference(id,page);
  const operation=saved ?? crypto.randomUUID();
  keepReference(id,page,operation);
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
