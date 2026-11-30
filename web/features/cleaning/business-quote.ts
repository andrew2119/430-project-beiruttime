import { parseUsdInput } from '@beirut-time/ui/foundation';
import { ApiError } from '@/lib/api/client';
import type { BusinessCopy } from './business-copy';

export type CleaningArea = 'case'|'bracelet';
export type BusinessQuote = {quote_id:string;quote_revision:number;assessor_id:string;approved:boolean;process:string;
  limitations:string;lead_time:string;terms:string;price_minor:number};
export type BusinessRequest = {request_id:string;revision:number;state:'requested'|'accepted';areas:CleaningArea[];
  condition:string;preservation_limits:string;submitted_at:string;quote:BusinessQuote|null};
export type BusinessRequests = {viewer_id:string;offers:boolean;items:BusinessRequest[]};
export type Draft = {process:string;limitations:string;lead_time:string;terms:string;price:string};
export type BusinessSend =
  | {kind:'quote';request_id:string;body:{quote_id:string;request_revision:number;process:string;limitations:string;lead_time:string;terms:string;price_minor:number}}
  | {kind:'approval';request_id:string;body:{quote_id:string}};

export const emptyDraft:Draft = {process:'',limitations:'',lead_time:'',terms:'',price:''};
export const LIMITS = {process:2000,limitations:2000,lead_time:1000,terms:4000} as const;
const MAX_PRICE = 999_999_999_999;

export function priceOf(text:string):number|null {
  const parsed = parseUsdInput(text);
  return parsed.state === 'valid' && parsed.minor <= MAX_PRICE ? parsed.minor : null;
}

/** The quote exactly as the service will store it, or nothing while any part is missing. */
export function quoteCommand(item:Pick<BusinessRequest,'request_id'|'revision'>,draft:Draft,id:()=>string):BusinessSend|null {
  const price = priceOf(draft.price);
  const texts = (Object.keys(LIMITS) as (keyof typeof LIMITS)[]);
  if (price === null || texts.some(key=>!draft[key].trim() || draft[key].length > LIMITS[key])) return null;
  return {kind:'quote',request_id:item.request_id,body:{quote_id:id(),request_revision:item.revision,process:draft.process,
    limitations:draft.limitations,lead_time:draft.lead_time,terms:draft.terms,price_minor:price}};
}

export type Stage = 'needsQuote'|'needsApproval'|'quoted'|'accepted';
export function stageOf(item:BusinessRequest):Stage {
  if (item.state === 'accepted') return 'accepted';
  if (!item.quote) return 'needsQuote';
  return item.quote.approved ? 'quoted' : 'needsApproval';
}

/** A definite refusal in plain words, or nothing when the result is still unknown. */
export function refusalOf(t:BusinessCopy,error:unknown):string|null {
  if (!(error instanceof ApiError) || error.status >= 500 || [408,425,429].includes(error.status)) return null;
  const known:Record<string,string> = {denied:t.denied,stale_revision:t.changed,stale_quote:t.changed,operation_conflict:t.changed,
    accepted_scope_locked:t.changed,second_person_required:t.second,already_approved:t.alreadyApproved};
  return known[error.code] ?? (error.status === 403 ? t.denied : t.failed);
}
