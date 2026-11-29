import { ApiError } from '@/lib/api/client';
import en from './en.json';
import ar from './ar.json';

export const copyFor = (locale: 'en' | 'ar') => locale === 'ar' ? ar : en;
export const dated = (locale: 'en' | 'ar', value: string) => new Intl.DateTimeFormat(locale === 'ar' ? 'ar-LB-u-nu-arab' : 'en',
  { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Beirut' }).format(new Date(value));
/** The kind of care a job is, in the customer's and the shop's words. */
export const jobKind = (orderKind: string) => orderKind === 'customization_job' ? 'personalJob' as const : 'serviceJob' as const;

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
