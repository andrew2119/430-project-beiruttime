import { buyNowApi } from '@/features/buy-now/api';
import { authenticatedRequest } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';

export const PERMISSION = 'private-inspection.perform';
export const MEDIA_TYPES = ['image/jpeg','image/png','application/pdf'] as const;
export const MAX_FILE_BYTES = 5_000_000;
export const MAX_FILES = 12;
/** An evidence file needs longer than an ordinary request, in both directions. */
const TRANSFER_MS = 30_000;

export type Verdict = 'passed'|'failed'|'inconclusive';
export type Custody = 'awaiting_handover'|'with_expert'|'returned';
export type Assignment = {
  subject_id:string; order_id:string; watch_id:string; listing_id:string|null; watch_title:string|null; custody_state:Custody;
  assigned_at:string; state:Verdict|null; revision:number; evidence_count:number;
};
export type Assigned = {schema_version:'private-inspection.v1'; items:Assignment[]; next_offset:number|null};
export type Workspace = {
  schema_version:'private-inspection.v1'; subject_id:string; watch_id:string; watch_revision:number;
  actor_id:string; organization_id:string|null; assignment_revision:number; quote_id:string; quote_revision:number;
  policy_revision:number; source_revision:number; expected_revision:number; custody_receipt_id:string;
  checklist_revision:number; evidence_refs:string[]; current_state:Verdict|null;
};
export type Receipt = {operation_id:string;state:Verdict;revision:number};
export type Command = Omit<Workspace,'current_state'> & {operation_id:string;checklist:{item:string;verdict:Verdict}[];result:Verdict;reason:string};
export type Outcome = Receipt & {
  recorded_at:string; buyer_handover_blocked:boolean; seller_payout_blocked:boolean; seller_charge_required:boolean;
  buyer_watch_price_refund_ready:boolean; refundable_watch_price_minor:number; charge_amount_minor:number;
  currency:'USD'; return_blocked:boolean; next_review_at:string|null; pending_reason:string|null;
};
export type Evidence = {reference:string; sha256:string; size:number; media_type:string};

const base = '/api/web/v1/trust/v1/private-inspections';
const subjectPath = (subject:string) => `${base}/${encodeURIComponent(subject)}`;

export const assignedRead = definePageRead({
  key:(access:string,offset:number)=>['private-inspection.v1',access,'assigned',offset],
  ask:(signal:AbortSignal,access:string,offset:number)=>authenticatedRequest<Assigned>(`${base}/assigned?offset=${offset}`,{signal,accessFingerprint:access}),
  warm:'open-only',fresh:0,
});
/** The public name of one assigned watch; the assignment carries no title of its own. */
export const inspectionWatchRead = definePageRead({
  key:(listing:string)=>['private-inspection.v1','watch',listing],
  ask:(signal:AbortSignal,listing:string):Promise<WatchDetail>=>buyNowApi.watch(listing,signal),
  warm:'open-only',
});
export const inspectionRead = definePageRead({
  key:(access:string,subject:string)=>['private-inspection.v1',access,subject],
  ask:(signal:AbortSignal,access:string,subject:string)=>authenticatedRequest<Workspace>(`${subjectPath(subject)}/workspace`,{signal,accessFingerprint:access}),
  warm:'open-only',fresh:0,
});
/** A failed result also asks whether the watch may go back; that answer carries the current result with it. */
export const outcomeRead = definePageRead({
  key:(access:string,subject:string,revision:number,state:Verdict)=>['private-inspection.v1',access,subject,'outcome',revision,state],
  ask:(signal:AbortSignal,access:string,subject:string,_revision:number,state:Verdict)=>authenticatedRequest<Outcome>(
    `${subjectPath(subject)}/${state === 'failed' ? 'return-readiness' : 'current'}`,{signal,accessFingerprint:access}),
  warm:'open-only',fresh:0,
});
export function submitInspection(access:string,command:Command) {
  return authenticatedRequest<Receipt>(`${base}/results`,{method:'POST',accessFingerprint:access,
    headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
}
/** The reference follows the file's bytes, so a retried upload is stored once. */
export async function uploadEvidence(access:string,subject:string,file:File) {
  const bytes = await file.arrayBuffer();
  const checksum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
  return authenticatedRequest<Evidence>(`${subjectPath(subject)}/evidence`,{method:'POST',accessFingerprint:access,deadlineMs:TRANSFER_MS,
    headers:{'Content-Type':file.type,'X-Content-SHA256':checksum,'Idempotency-Key':`${subject}-${checksum.slice(0,40)}`},body:bytes});
}
export async function downloadEvidence(access:string,subject:string,reference:string):Promise<Blob> {
  const answer = await authenticatedRequest<{content_base64:string;media_type:string}>(
    `${subjectPath(subject)}/evidence/${encodeURIComponent(reference)}`,{accessFingerprint:access,deadlineMs:TRANSFER_MS});
  if (!(MEDIA_TYPES as readonly string[]).includes(answer.media_type) || typeof answer.content_base64 !== 'string'
    || answer.content_base64.length > Math.ceil(MAX_FILE_BYTES/3)*4) throw new ApiError(503,'unavailable','');
  let text:string;
  try { text = atob(answer.content_base64); } catch { throw new ApiError(503,'unavailable',''); }
  return new Blob([Uint8Array.from(text,character=>character.charCodeAt(0))],{type:answer.media_type});
}
export function deriveResult(values:Verdict[]):Verdict {
  return values.includes('failed')?'failed':values.includes('inconclusive')?'inconclusive':'passed';
}

export function sameWorkspace(reviewed:Workspace,current:Workspace):boolean {
  return (Object.keys(reviewed) as (keyof Workspace)[]).every(key=>
    JSON.stringify(reviewed[key]) === JSON.stringify(current[key]));
}
/** True when the only change is evidence added since the review began. */
export function onlyEvidenceAdded(reviewed:Workspace,current:Workspace):boolean {
  return !sameWorkspace(reviewed,current) && reviewed.evidence_refs.every(ref=>current.evidence_refs.includes(ref))
    && sameWorkspace({...reviewed,evidence_refs:[]},{...current,evidence_refs:[]});
}
