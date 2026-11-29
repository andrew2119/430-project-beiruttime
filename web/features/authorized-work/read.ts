import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
import type { WorkContext, WorkJobsPage, WorkOperation } from '@contracts/contracts-service/authorized-work/v1';

export const workPath = '/api/web/v1/service-operations/v1/authorized-work';
// Every call names the one business it acts in; the service never infers it across businesses.
export const scoped = (organization:string) => `organization_id=${encodeURIComponent(organization)}`;

export const jobsRead = definePageRead({
  key:(fingerprint:string,organization:string,cursor:string|null)=>['authorized-work-jobs.v1',fingerprint,organization,cursor ?? ''],
  ask:(signal:AbortSignal,fingerprint:string,organization:string,cursor:string|null)=>authenticatedRequest<WorkJobsPage>(
    `${workPath}/jobs?${scoped(organization)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    {signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});

export const workRead = definePageRead({
  key:(fingerprint:string,organization:string,subject:string)=>['authorized-work.v1',fingerprint,organization,subject],
  ask:(signal:AbortSignal,fingerprint:string,organization:string,subject:string)=>authenticatedRequest<WorkContext>(
    `${workPath}/subjects/${encodeURIComponent(subject)}?${scoped(organization)}`,
    {signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});

export const subjectRead = (fingerprint:string,organization:string,subject:string)=>authenticatedRequest<WorkContext>(
  `${workPath}/subjects/${encodeURIComponent(subject)}?${scoped(organization)}`,{accessFingerprint:fingerprint});
export const sendCommand = (fingerprint:string,organization:string,body:string)=>authenticatedRequest<WorkOperation>(
  `${workPath}/commands?${scoped(organization)}`,{method:'POST',accessFingerprint:fingerprint,headers:{'Content-Type':'application/json'},body});
export const operationRead = (fingerprint:string,organization:string,operation:string)=>authenticatedRequest<WorkOperation>(
  `${workPath}/operations/${encodeURIComponent(operation)}?${scoped(organization)}`,{accessFingerprint:fingerprint});

export type History = {items:{operation_id:string;kind:string;note:string;observed_at:string;next_action:string}[];total:number;next_offset:number|null;complete:boolean;release_eligible:false};
export const historyRead = definePageRead({
  key:(fingerprint:string,organization:string,subject:string,offset:number)=>['authorized-work-history.v1',fingerprint,organization,subject,offset],
  ask:(signal:AbortSignal,fingerprint:string,organization:string,subject:string,offset:number)=>authenticatedRequest<History>(
    `${workPath}/subjects/${encodeURIComponent(subject)}/observations?${scoped(organization)}&offset=${offset}`,
    {signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
