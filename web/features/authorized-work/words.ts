import { ApiError } from '@/lib/api/client';
import type { WorkJob } from '@contracts/contracts-service/authorized-work/v1';
import en from './en.json';
import ar from './ar.json';

export const copyFor = (locale: 'en' | 'ar') => locale === 'ar' ? ar : en;
/** The comma that joins two facts on one line. */
export const comma = (locale: 'en' | 'ar') => locale === 'ar' ? '، ' : ', ';
/** The kind of care a job is, in the customer's and the shop's words. */
export const jobKind = (orderKind: string) => orderKind === 'customization_job' ? 'personalJob' as const : 'serviceJob' as const;

/** Where a job stands, in the order the service checks it: a hold first, then the watch, then a passed check, then the payment. */
export function workStatus(job: WorkJob) {
  return job.payment_state === 'expired' ? 'work_expired' : job.payment_state === 'expired_review' ? 'work_payment_review' : job.held ? (job.hold_kind === 'consent_withdrawn' ? 'work_held_consent' : 'work_held') : !job.custody ? 'work_awaiting_custody' : job.quality_passed ? 'work_passed' : job.payment_state === 'paid_held' ? 'work_authorized' : 'work_awaiting_payment';
}

// Orders' typed refusals, each with its own plain message.
const REFUSALS = ['expired', 'unpaid', 'custody_not_current', 'commitment_not_current', 'stale', 'denied'];

/** The words for a refusal the service named, or null for a correction or an outage. */
export function refusal(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'paused') return 'workPaused';
  if (REFUSALS.includes(error.code)) return error.code;
  return error.status === 401 || error.status === 403 ? 'denied' : null;
}

export function isAccessDenied(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}
