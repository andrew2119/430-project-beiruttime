import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
import type { CaseSummaryV1 } from '@contracts/contracts-trust/moderation/v1';
import type { Scan, SignalPage } from '@contracts/contracts-trust/fraud-signals/v1';

export type CasePage = {items:CaseSummaryV1[]; next_offset:number|null};
/** The exact record a new check on this case must name. */
export type Binding = Pick<Scan,'organization_id'|'subject_id'|'watch_id'|'source_revision'> & {record_revision:number};
export type CaseChecks = SignalPage & {binding:Binding};

const base='/api/web/v1/trust/v1';

export const casesRead = definePageRead({
  key:(fingerprint:string,offset:number)=>['fraud-signals.cases.v1',fingerprint,offset],
  warm:'open-only', fresh:0,
  ask:(signal:AbortSignal,fingerprint:string,offset:number)=>authenticatedRequest<CasePage>(
    `${base}/moderation/cases?offset=${offset}`,{signal,accessFingerprint:fingerprint})
});
export const signalRead = definePageRead({
  key:(fingerprint:string,caseId:string,page:number)=>['fraud-signals.v1',fingerprint,caseId,page],
  warm:'open-only', fresh:0,
  ask:(signal:AbortSignal,fingerprint:string,caseId:string,page:number)=>authenticatedRequest<CaseChecks>(
    `${base}/fraud-signals/cases/${encodeURIComponent(caseId)}?page=${page}&page_size=20`,
    {signal,accessFingerprint:fingerprint})
});

/** One operation id names one check, so repeating the same request cannot record it twice. */
export function runCheck(fingerprint:string,caseId:string,operation:string,binding:Binding) {
  const body:Scan = {schema_version:'fraud-signals.v1', operation_id:operation, subject_id:binding.subject_id,
    watch_id:binding.watch_id, organization_id:binding.organization_id,
    expected_revision:binding.record_revision, source_revision:binding.source_revision};
  return authenticatedRequest<unknown>(`${base}/fraud-signals/scans?case=${encodeURIComponent(caseId)}`,
    {method:'POST',accessFingerprint:fingerprint,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
}
