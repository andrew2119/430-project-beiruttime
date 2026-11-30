import type { Command, Context, Visit, VisitSummary } from '@contracts/contracts-service/appointments';
import { authenticatedRequest } from '@/features/identity/session';
import { definePageRead } from '@/lib/page-speed/definition';

const base = '/api/web/v1/service-operations/v1/appointments';

/** The business the customer chose, with the current facts a new request must repeat. */
export const contextRead = definePageRead({
  key:(fingerprint:string)=>['appointments.v1','context',fingerprint],
  ask:(signal:AbortSignal,fingerprint:string)=>authenticatedRequest<Context>(`${base}/context`,{signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
export const visitsRead = definePageRead({
  key:(fingerprint:string)=>['appointments.v1','mine',fingerprint],
  ask:(signal:AbortSignal,fingerprint:string)=>authenticatedRequest<{items:VisitSummary[]}>(base,{signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
export const businessVisitsRead = definePageRead({
  key:(fingerprint:string,organization:string)=>['appointments.v1','business',fingerprint,organization],
  ask:(signal:AbortSignal,fingerprint:string,organization:string)=>authenticatedRequest<{items:VisitSummary[]}>(
    `${base}/business?organization_id=${encodeURIComponent(organization)}`,{signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
export function sendVisit(command:Command,fingerprint:string,signal:AbortSignal) {
  return authenticatedRequest<Visit>(`${base}/commands`,{method:'POST',signal,accessFingerprint:fingerprint,
    headers:{'Content-Type':'application/json'},body:JSON.stringify(command)});
}
