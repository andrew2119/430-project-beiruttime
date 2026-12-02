import type { AssessedQuote } from '@contracts/contracts-pricing/quotes/assessed';
import { ApiError } from '../../lib/api/client';
import { selectedAmounts } from './assessed-amounts';

export function quoteDecision(quote:AssessedQuote,action:'accept'|'decline',selected:string[],assessment:boolean,returnTransport:boolean){
 return {quote_revision:quote.revision,terms_digest:quote.terms_digest,accept_assessment_fee:assessment,accept_return_fee:returnTransport,
  ...(action==='accept'?{selected_line_ids:selected,payable_minor:selectedAmounts(quote,selected).payable_minor}:{})};
}
/** What a send says: the earlier-acceptance sentence only when the reply is a quote already accepted. */
export function savedLine(t:{quoteSaved:string;quoteIssued:string},reply:unknown):string{
 return (reply as {quote?:{state?:string}}|undefined)?.quote?.state==='accepted'?t.quoteSaved:t.quoteIssued;
}
export function stableOperation(keys:Map<string,string>,payload:unknown,create:()=>string=()=>crypto.randomUUID()):string{
 const fingerprint=JSON.stringify(payload);
 if(!keys.has(fingerprint))keys.set(fingerprint,create());
 return keys.get(fingerprint)!;
}
/** A write whose outcome is unknown: it may have landed, so it is only ever repeated with the same operation key. */
export function unconfirmedWrite(error:unknown){
 if(!error||(error instanceof Error&&['invalidMoney','invalidFields'].includes(error.message)))return false;
 return !(error instanceof ApiError)||error.status>=500||error.status===408;
}
