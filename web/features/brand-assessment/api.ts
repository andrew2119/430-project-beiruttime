import { authenticatedRequest } from '@/features/identity/session';
import { definePageRead } from '@/lib/page-speed/definition';
import type { Current, Command } from '../../../packages/contracts-service/brand-assessment/v1';
const base = '/api/web/v1/service-operations/v1/brand-assessments';
const jobsBase = '/api/web/v1/service-operations/v1/business-jobs';
// Every call names the one business it acts in; the service never infers it across businesses.
const scoped = (organizationId: string) => `organization_id=${encodeURIComponent(organizationId)}`;

export type JobKind = 'assessment' | 'intake' | 'work';
export type Job = { kind: JobKind; id: string; reference: string; status: string; date: string };
export type JobsPage = { items: Job[]; next_cursor: string | null; kinds: JobKind[] };

export const assessmentRead = definePageRead({
  key: (organizationId: string, id: string) => ['brand-assessment.v1', organizationId, id], warm: 'open-only', fresh: 0,
  ask: (signal: AbortSignal, organizationId: string, id: string) =>
    authenticatedRequest<Current>(`${base}/${encodeURIComponent(id)}?${scoped(organizationId)}`, { signal }),
});
export function submit(command: Command) {
  return authenticatedRequest<Current>(`${base}/${encodeURIComponent(command.subject_id)}/commands?${scoped(command.organization_id)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command),
  });
}

export function lookupOperation(organizationId: string, subject: string, operation: string) {
  return authenticatedRequest<Current>(`${base}/${encodeURIComponent(subject)}/operations/${encodeURIComponent(operation)}?${scoped(organizationId)}`);
}

export const jobsRead = definePageRead({
  key: (fingerprint: string, organizationId: string, cursor: string | null) => ['business-jobs.v1', fingerprint, organizationId, cursor ?? ''],
  warm: 'open-only', fresh: 0,
  ask: (signal: AbortSignal, fingerprint: string, organizationId: string, cursor: string | null) =>
    authenticatedRequest<JobsPage>(`${jobsBase}?${scoped(organizationId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      { signal, accessFingerprint: fingerprint }),
});
