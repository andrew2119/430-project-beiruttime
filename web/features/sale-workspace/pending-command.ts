'use client';
import type { ActionCommand } from '@contracts/contracts-comms/seller-workspace';

type Pending = { address:string; command:ActionCommand };
let owner:string|null=null;
const pending = new Map<string,Pending>();
let listening=false;
function clear() { pending.clear(); owner=null; }
function scope(fingerprint:string) {
  if (!listening && typeof window!=='undefined') {
    window.addEventListener('bt:access-change',clear);
    listening=true;
  }
  if (owner!==fingerprint) {clear();owner=fingerprint;}
}
export function pendingKey(organization:string|null,section:string,id:string) {
  return JSON.stringify([organization,section,id]);
}
export function readPending(fingerprint:string,key:string) {
  scope(fingerprint);
  return pending.get(key)??null;
}
export function retainPending(fingerprint:string,key:string,value:Pending) {
  scope(fingerprint);
  // Refuse additional actions rather than evict an unresolved reference.
  if (!pending.has(key) && pending.size>=50) throw new Error('Pending action limit reached');
  pending.set(key,{address:value.address,command:{...value.command}});
}
export function settlePending(fingerprint:string,key:string) {
  if (owner===fingerprint) pending.delete(key);
}
