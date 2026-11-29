'use client';
import { useEffect } from 'react';
import { definePageRead, scopeReference, warmPageRead, type PageReads } from '@/lib/page-speed/definition';
import { useScopeReference } from '@/lib/page-speed/read';
import { request } from '@/lib/api/client';
import { validateProfile } from './validate';
import { useAccessContext } from '@/shell/access-context';
import { replacePageQuery } from '@/lib/page-speed/address';
import { sellerPage } from './page';
export const sellerRead = definePageRead({
 key:(id:string,page:number,operation:string)=>['public-profile.v1',id,page,operation],
 ask:(signal,id,page,operation)=>request<unknown>(`/api/web/v1/identity/public-profiles/${encodeURIComponent(id)}?page=${page}&operation_id=${encodeURIComponent(operation)}`,{signal}).then(value=>validateProfile(value,id,page,operation)),
 warm:'safe',
});

/** One operation reference per person, seller and page: a warm and the open share it. */
const operationKey=(person:string|null,id:string,page:number)=>`public-profile|${person===null?'public':`member:${person}`}|${id}|${page}`;
const pageOf=(query:URLSearchParams)=>{const pages=query.getAll('page');return sellerPage(pages.length<=1?pages[0]:pages);};
const only=(values:string[])=>values.length===1?values[0]:null;

/** The address keeps the reference across a document reload, for the page it names; it grants no access. */
function savedOperation(page:number):string|null {
 const query=new URL(window.location.href).searchParams;
 return pageOf(query)===page?only(query.getAll('profile_read')):null;
}

/** Locale changes and retries keep the reference; changed access or page replaces it. */
export function useSellerRead(id:string,page:number) {
 const person=useAccessContext().fingerprint ?? null;
 const operation=useScopeReference(operationKey(person,id,page),()=>savedOperation(page));
 useEffect(()=>{if (operation) replacePageQuery({profile_read:operation});},[operation]);
 return operation?sellerRead(id,page,operation):null;
}

/** Current permission is read again when access changes in place. */
export function useSellerRefresh(refetch:()=>unknown,enabled:boolean) {
 useEffect(()=>{
  const refresh=()=>{if (enabled) void refetch();};
  window.addEventListener('bt:access-change',refresh);
  return ()=>{window.removeEventListener('bt:access-change',refresh);};
 },[enabled,refetch]);
}

/** The profile's first read, asked when a seller link is glanced at or opened. */
export const sellerPageReads:PageReads=({scope,person,params,query})=>{
 const id=params.id, page=pageOf(query);
 if (!id) return;
 const operation=scopeReference(scope,operationKey(person,id,page),only(query.getAll('profile_read')));
 return warmPageRead(scope,sellerRead(id,page,operation));
};
