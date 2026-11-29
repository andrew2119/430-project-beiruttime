import { formatMoney } from '@beirut-time/ui/foundation';
// Exact V1 minor-unit rendering through the one shared money form.
export function formatQuotedMoney(minor:number,currency:'USD'|'LBP',locale:'en'|'ar'){
  if(!Number.isSafeInteger(minor)||minor<0)throw new RangeError('Invalid quoted minor units');
  return formatMoney(minor,currency,locale);
}
