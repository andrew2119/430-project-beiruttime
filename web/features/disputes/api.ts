import type { Cases, Command, Context, DisputeState, Evidence, OrderChoices, Result } from '@contracts/contracts-trust/disputes/v1';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import { buyNowApi } from '@/features/buy-now/api';
import { authenticatedRequest } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';

const root = '/api/web/v1/trust/v1/disputes';
const TRANSFER_MS = 30_000;
// A record, claim or command waits on several service calls, longer than the default browser wait.
const ANSWER_MS = 20_000;
export const REVIEW = 'disputes.review';
export const MAX_FILE_BYTES = 5_000_000;
export const MEDIA_TYPES = ['image/jpeg','image/png','application/pdf'];
export type View = 'buying'|'selling'|'reviewing';

/** One order or case in a list. organization is set only when the caller acts for that business. */
export type Row = {
  subject:string; listing:string|null; title:string|null; organization:string|null; principal:number;
  state:DisputeState|null; received:string|null; closing:string|null; unclaimed:boolean;
};
export type Rows = {rows:Row[]; next:number|null};

export function request<T>(scope:string,path:string,options:Parameters<typeof authenticatedRequest>[1] = {}) {
  return authenticatedRequest<T>(root+path,{...options,accessFingerprint:scope});
}
const subjectPath = (subject:string) => `/${encodeURIComponent(subject)}`;

async function rows(signal:AbortSignal,scope:string,view:View,offset:number):Promise<Rows> {
  if (view === 'reviewing') {
    const page = await request<Cases>(scope,`/queue?offset=${offset}`,{signal});
    return {next:page.next_offset,rows:page.items.map(item=>({subject:item.subject_id,listing:item.listing_id,title:item.watch_title,
      organization:null,principal:item.principal_minor,state:item.state,received:null,closing:item.closing_at,unclaimed:!item.reviewer_assigned}))};
  }
  const page = await request<OrderChoices>(scope,`/orders?role=${view === 'buying' ? 'buyer' : 'seller'}&offset=${offset}`,{signal});
  return {next:page.next_offset,rows:page.items.map(item=>({subject:item.subject_id,listing:item.listing_id,title:item.watch_title,
    organization:item.organization_id,principal:item.principal_minor,state:item.case_state,received:item.received_at,closing:item.closing_at,unclaimed:false}))};
}

export const listRead = definePageRead({
  key:(scope:string,view:View,offset:number)=>['disputes.v1',scope,'list',view,offset],ask:rows,warm:'open-only',fresh:0,
});
export const disputeRead = definePageRead({
  key:(scope:string,subject:string)=>['disputes.v1',scope,'record',subject],
  ask:(signal:AbortSignal,scope:string,subject:string)=>request<Context>(scope,`${subjectPath(subject)}/context`,{signal,deadlineMs:ANSWER_MS}),
  warm:'open-only',fresh:0,
});
/** The public name of one watch, for an order that carries no title of its own. */
export const disputeWatchRead = definePageRead({
  key:(listing:string)=>['disputes.v1','watch',listing],
  ask:(signal:AbortSignal,listing:string):Promise<WatchDetail>=>buyNowApi.watch(listing,signal),
  warm:'open-only',
});

export function claim(scope:string,subject:string,signal:AbortSignal) {
  return request<Context>(scope,`${subjectPath(subject)}/claim`,{method:'POST',signal,deadlineMs:ANSWER_MS});
}
export function send(scope:string,body:Command,signal:AbortSignal) {
  return request<Result>(scope,'/commands',{method:'POST',signal,deadlineMs:ANSWER_MS,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}
export async function stage(scope:string,subject:string,file:File,operation:string,signal:AbortSignal) {
  if (file.size < 1 || file.size > MAX_FILE_BYTES || !MEDIA_TYPES.includes(file.type)) throw new Error('evidence');
  const hash = await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  const checksum = Array.from(new Uint8Array(hash),value=>value.toString(16).padStart(2,'0')).join('');
  return request<Evidence>(scope,`/evidence${subjectPath(subject)}`,{method:'POST',signal,deadlineMs:TRANSFER_MS,
    headers:{'Content-Type':file.type,'X-Content-SHA256':checksum,'Idempotency-Key':operation},body:file});
}
/** The stored file, handed over only when its type and length are exactly what the case records. */
export async function download(scope:string,subject:string,item:Evidence,signal:AbortSignal) {
  const answer = await request<{content_base64:string;media_type:string}>(scope,
    `/evidence${subjectPath(subject)}/${encodeURIComponent(item.reference)}`,{signal,deadlineMs:TRANSFER_MS});
  if (answer.content_base64.length > 6_666_670 || answer.media_type !== item.media_type) throw new Error('evidence');
  const bytes = Uint8Array.from(atob(answer.content_base64),value=>value.charCodeAt(0));
  if (bytes.length !== item.size) throw new Error('evidence');
  return new Blob([bytes],{type:item.media_type});
}

/** Signed out, refused, or an order that no longer exists for this account. */
export const isDenied = (cause:unknown) => cause instanceof ApiError && ([401,403,404].includes(cause.status) || cause.code === 'denied');
const REFUSALS = ['stale','conflict','late','prerequisites','pending','evidence','invalid'] as const;
export type Failure = typeof REFUSALS[number]|'unavailable';
export function failureOf(cause:unknown):Failure {
  if (cause instanceof ApiError) return cause.code === 'request_limit' ? 'evidence' : REFUSALS.find(code=>code === cause.code) ?? 'unavailable';
  return cause instanceof Error && cause.message === 'evidence' ? 'evidence' : 'unavailable';
}
/** A definite refusal ends that submission. Anything else may have been kept, so the same one is sent again. */
export function refusedForGood(cause:unknown) {
  if (cause instanceof ApiError) return [404,409,413,422].includes(cause.status);
  return cause instanceof Error && cause.message === 'evidence';
}
