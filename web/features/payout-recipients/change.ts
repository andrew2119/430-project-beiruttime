'use client';
import {authenticatedRequest} from '@/features/identity/session';
import {recipientPath,type Result} from './read';

export type Draft={method:'bank'|'whish'|'omt';reference:string};
export type Operation={id:string;subject:string;organization:string|null;expected:number;draft:Draft;record:string};

/** The exact change a proof is bound to; orders computes the same value before it spends the proof. */
export async function recordId(operation:Omit<Operation,'record'>){
 const text=['payout-recipient.v1',operation.id,operation.subject,operation.organization??'-',operation.draft.method,operation.draft.reference].join('\n');
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export function changeBody(operation:Operation,proof:string){
 return JSON.stringify({schema_version:1,operation_id:operation.id,subject_id:operation.subject,organization_id:operation.organization,
  expected_revision:operation.expected,method:operation.draft.method,reference:operation.draft.reference,proof_id:proof});
}

/** Sends the change, or on a retry looks it up first and sends the same body again only if nothing was saved. */
export async function sendChange(id:string,body:string,owner:string,retry:boolean,organization:string|null=null){
 const post=()=>authenticatedRequest<Result>(recipientPath(organization),{method:'POST',accessFingerprint:owner,headers:{'Content-Type':'application/json'},body});
 if(!retry)return post();
 const found=await authenticatedRequest<Result>(recipientPath(organization,`/operations/${encodeURIComponent(id)}`),{accessFingerprint:owner});
 return found.state==='pending'&&found.pending_reason==='operation_unknown'?post():found;
}
