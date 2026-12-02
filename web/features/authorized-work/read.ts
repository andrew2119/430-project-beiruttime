import { definePageRead } from '@/lib/page-speed/definition';
import { ApiError, request } from '@/lib/api/client';
import { authenticatedRequest } from '@/features/identity/session';
import type { QualityStanding, WorkContext, WorkJobsPage, WorkOperation } from '@contracts/contracts-service/authorized-work/v1';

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

export const qualityRead = definePageRead({
  key:(fingerprint:string,organization:string,subject:string)=>['authorized-work-quality.v1',fingerprint,organization,subject],
  ask:(signal:AbortSignal,fingerprint:string,organization:string,subject:string)=>authenticatedRequest<QualityStanding>(
    `${workPath}/subjects/${encodeURIComponent(subject)}/quality?${scoped(organization)}`,
    {signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
/** Each business's public name, from its public record. One that cannot be read is left out. */
export const businessNamesRead=definePageRead({
  key:(organizations:string)=>['authorized-work-business-names.v1',organizations],
  ask:async(signal:AbortSignal,organizations:string)=>Object.fromEntries(await Promise.all(organizations.split(',').map(async id=>{
    const record=await request<{public_name?:unknown}>(`/api/web/v1/identity/v1/businesses/${encodeURIComponent(id)}`,{signal}).catch(()=>null);
    return [id,typeof record?.public_name==='string'?record.public_name.trim():''] as const;
  }))),
  warm:'open-only',
});
export const sendCheck = (fingerprint:string,organization:string,subject:string,body:string)=>authenticatedRequest<QualityStanding>(
  `${workPath}/subjects/${encodeURIComponent(subject)}/quality?${scoped(organization)}`,
  {method:'POST',accessFingerprint:fingerprint,headers:{'Content-Type':'application/json'},body});

export const subjectRead = (fingerprint:string,organization:string,subject:string)=>authenticatedRequest<WorkContext>(
  `${workPath}/subjects/${encodeURIComponent(subject)}?${scoped(organization)}`,{accessFingerprint:fingerprint});
export const sendCommand = (fingerprint:string,organization:string,body:string)=>authenticatedRequest<WorkOperation>(
  `${workPath}/commands?${scoped(organization)}`,{method:'POST',accessFingerprint:fingerprint,headers:{'Content-Type':'application/json'},body});
export const operationRead = (fingerprint:string,organization:string,operation:string)=>authenticatedRequest<WorkOperation>(
  `${workPath}/operations/${encodeURIComponent(operation)}?${scoped(organization)}`,{accessFingerprint:fingerprint});

export const requestsRead = definePageRead({
  key:(fingerprint:string,organization:string,after:string|null)=>['authorized-work-requests.v1',fingerprint,organization,after ?? ''],
  ask:(signal:AbortSignal,fingerprint:string,organization:string,after:string|null)=>authenticatedRequest<CustomerRequestsPage>(
    `/api/web/v1/service-operations/v1/directory/maintenance/${encodeURIComponent(organization)}/choices${after ? `?after=${encodeURIComponent(after)}` : ''}`,
    {signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
export type CustomerRequestsPage = {items:{id:string;purpose:'servicing'|'customization';revision:number;chosen_at:string}[];next_after:string|null};
export const sendArrival = (fingerprint:string,organization:string,job:string,body:string)=>authenticatedRequest<{recorded:boolean}>(
  `/api/web/v1/orders/v1/work-authority/jobs/${encodeURIComponent(job)}/received?${scoped(organization)}`,
  {method:'POST',accessFingerprint:fingerprint,headers:{'Content-Type':'application/json'},body});

// The agreed price names each work item the way the customer accepted it.
// A customization job's price is kept with the brand prices and every other job's with the repair prices, so the
// job kind picks the desk. Only a job whose kind is not known yet asks one desk and then the other.
export const agreedLinesRead = definePageRead({
  key:(fingerprint:string,organization:string,quote:string,jobKind?:string)=>['authorized-work-agreed-lines.v1',fingerprint,organization,quote,jobKind ?? ''],
  ask:(signal:AbortSignal,fingerprint:string,organization:string,quote:string,jobKind?:string)=>{
    const read=(desk:'repair-quotes'|'brand-quotes')=>authenticatedRequest<{lines?:{id:string;label:string}[]}>(
      `/api/web/v1/pricing/v1/${desk}/${encodeURIComponent(quote)}?${scoped(organization)}`,{signal,accessFingerprint:fingerprint});
    if(jobKind==='customization_job')return read('brand-quotes');
    if(jobKind)return read('repair-quotes');
    return read('repair-quotes').catch((error:unknown)=>{
      if(error instanceof ApiError&&error.status===404)return read('brand-quotes');
      throw error;
    });
  },
  warm:'open-only',fresh:0,
});

// The customer's own jobs: Orders keeps the agreement, payment and arrival, Service Operations the shop's steps.
const orders = '/api/web/v1/orders/v1/orders';
export type MyJob = {id:string;order_kind:string;state:string;total_minor:number;deadline?:string|null};
export type MyHistory = {order:MyJob;history:{action:string;occurred_at:string}[]};
export type MySteps = {subject_id:string;paused:boolean;items:{kind:string;noted_at:string}[]};
export const myJobsRead = definePageRead({
  key:(fingerprint:string)=>['authorized-work-mine.v1',fingerprint],
  ask:(signal:AbortSignal,fingerprint:string)=>authenticatedRequest<{items:MyJob[]}>(orders,{signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
export const myJobRead = definePageRead({
  key:(fingerprint:string,job:string)=>['authorized-work-mine-order.v1',fingerprint,job],
  ask:(signal:AbortSignal,fingerprint:string,job:string)=>authenticatedRequest<MyHistory>(
    `${orders}/${encodeURIComponent(job)}`,{signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
export const myStepsRead = definePageRead({
  key:(fingerprint:string,job:string)=>['authorized-work-mine-steps.v1',fingerprint,job],
  ask:(signal:AbortSignal,fingerprint:string,job:string)=>authenticatedRequest<MySteps>(
    `${workPath}/mine/${encodeURIComponent(job)}`,{signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});

export type History = {items:{operation_id:string;kind:string;note:string;observed_at:string;next_action:string}[];total:number;next_offset:number|null;complete:boolean;release_eligible:false};
export const historyRead = definePageRead({
  key:(fingerprint:string,organization:string,subject:string,offset:number)=>['authorized-work-history.v1',fingerprint,organization,subject,offset],
  ask:(signal:AbortSignal,fingerprint:string,organization:string,subject:string,offset:number)=>authenticatedRequest<History>(
    `${workPath}/subjects/${encodeURIComponent(subject)}/observations?${scoped(organization)}&offset=${offset}`,
    {signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});

// The shop's short diagnosis of each care request, which its price is then written against.
const cases = '/api/web/v1/service-operations/v1/service-cases';
export type DiagnosisLine = {label:string;kind:'part'|'labor';mandatory:boolean};
export type Diagnosis = {case_id:string;case_revision:number;assessment_id:string;revision:number;diagnosis:string;lines:(DiagnosisLine & {id:string})[];current:boolean};
export const diagnosesRead = definePageRead({
  key:(fingerprint:string,organization:string,requests:string)=>['authorized-work-diagnoses.v1',fingerprint,organization,requests],
  ask:(signal:AbortSignal,fingerprint:string,organization:string,requests:string)=>authenticatedRequest<{items:Diagnosis[]}>(
    `${cases}?${scoped(organization)}${requests.split(',').map(id=>`&case_id=${encodeURIComponent(id)}`).join('')}`,{signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
export const sendDiagnosis = (fingerprint:string,organization:string,request:string,body:string)=>authenticatedRequest<unknown>(
  `${cases}/${encodeURIComponent(request)}/diagnosis?${scoped(organization)}`,
  {method:'PUT',accessFingerprint:fingerprint,headers:{'Content-Type':'application/json'},body});
