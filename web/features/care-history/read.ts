import { definePageRead } from '@/lib/page-speed/definition';
import { ApiError } from '@/lib/api/client';
import { authenticatedRequest } from '@/features/identity/session';
import { isAccessDenied } from '@/features/authorized-work/words';
import type { AssessedQuote } from '@contracts/contracts-pricing/quotes/assessed';

const orders = '/api/web/v1/orders/v1/orders';
const history = '/api/web/v1/service-operations/v1/history/mine';
const pricing = '/api/web/v1/pricing/v1';
// Jobs are asked about a few at a time, so a long list never floods the services behind it.
const AT_ONCE = 3;

const KINDS = ['service_job','customization_job'] as const;

export type CareKind = (typeof KINDS)[number];
export type Part = {reference:string;quantity:number;disposition:'installed'|'consumed'|'removed_return'|'unused_return'};
export type Finished = {checked_at:string;quote_id:string;business_name:string|null;parts:Part[]};
/** What the customer accepted: the work it covers, the price paid for it and the warranty terms the shop gave with it. */
export type Agreement = {work:string[];terms:string;price:{minor:number;currency:string}};
/**
 * The agreement of a finished job, or why there is none to show: `none` when no accepted price is on record
 * (at neither quote desk, or never accepted), `unreadable` when it could not be read, so asking again may help.
 */
export type JobAgreement = Agreement|'none'|'unreadable';
export type FinishedJob = {id:string;kind:CareKind;finished:Finished;agreement:JobAgreement};
/** `incomplete` means at least one job could not be asked about, so the list may be missing one. */
export type CareHistory = {jobs:FinishedJob[];incomplete:boolean};

async function agreementOf(signal:AbortSignal,fingerprint:string,quote:string):Promise<JobAgreement> {
  // Every care job that exists carries a repair quote, so the repair desk is asked first for any kind; the brand desk
  // is kept for a job whose quote is a brand one. A desk that does not hold the quote answers 404, which the page logs.
  for (const desk of ['repair-quotes','brand-quotes']) {
    try {
      const answer = await authenticatedRequest<AssessedQuote>(`${pricing}/${desk}/${encodeURIComponent(quote)}`,{signal,accessFingerprint:fingerprint});
      const accepted = answer.decision?.selected_line_ids;
      if (!accepted) return 'none';
      // The warranty is given "as agreed with the price", so an acceptance whose amount cannot be read is not shown without it.
      const minor = answer.decision?.amounts?.payable_minor, currency = answer.currency;
      if (typeof minor !== 'number' || !Number.isSafeInteger(minor) || minor < 0 || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return 'unreadable';
      return {work:answer.lines.filter(line=>accepted.includes(line.id)).map(line=>line.label),terms:answer.warranty_terms,price:{minor,currency}};
    } catch (error) {
      if (signal.aborted) throw error;
      // Only "not at this desk" is worth asking the other one.
      if (!(error instanceof ApiError && error.status === 404)) return 'unreadable';
    }
  }
  return 'none';
}

export const careHistoryRead = definePageRead({
  key:(fingerprint:string)=>['care-history.v1',fingerprint],
  ask:async(signal:AbortSignal,fingerprint:string):Promise<CareHistory>=>{
    // Orders returns only the newest orders, so each care kind is asked for by name and purchases cannot crowd it out.
    const lists = await Promise.all(KINDS.map(async kind=>{
      const list = await authenticatedRequest<{items:{id:string;order_kind:string}[]}>(`${orders}?order_kind=${kind}`,{signal,accessFingerprint:fingerprint});
      return list.items.filter(order=>order.order_kind === kind).map(order=>({id:order.id,kind}));
    }));
    const care = lists.flat();
    const jobs:FinishedJob[] = [];
    let incomplete = false;
    for (let start = 0; start < care.length; start += AT_ONCE) {
      await Promise.all(care.slice(start,start + AT_ONCE).map(async order=>{
        let finished:Finished|null;
        try {
          finished = (await authenticatedRequest<{finished:Finished|null}>(`${history}/${encodeURIComponent(order.id)}`,{signal,accessFingerprint:fingerprint})).finished;
        } catch (error) {
          if (signal.aborted || isAccessDenied(error)) throw error;
          incomplete = true;
          return;
        }
        if (finished) jobs.push({...order,finished,agreement:await agreementOf(signal,fingerprint,finished.quote_id)});
      }));
    }
    // Newest finished work first.
    jobs.sort((a,b)=>Date.parse(b.finished.checked_at) - Date.parse(a.finished.checked_at));
    return {jobs,incomplete};
  },
  warm:'open-only',fresh:0,
});
