import { normalizeDigits, type Locale } from '@beirut-time/i18n';
import { formatMoney, parseUsdInput } from '@beirut-time/ui/foundation';
import type { Currency } from '@contracts/contracts-pricing/quotes';
const MAX = 9_000_000_000_000;
export function parseMinor(input:string, currency:Currency):number {
  if(currency!=='USD') throw new Error('invalidMoney');
  const parsed=parseUsdInput(input);
  if(parsed.state!=='valid' || parsed.minor<=0 || parsed.minor>MAX) throw new Error('invalidMoney');
  return parsed.minor;
}
export function money(minor:number,currency:Currency,locale:Locale):string {
  if(currency!=='USD'||!Number.isSafeInteger(minor)||minor<0) throw new Error('Invalid USD cents');
  return formatMoney(minor,currency,locale);
}
export function editableAmount(minor:number,currency:Currency) { if(currency!=='USD'||!Number.isSafeInteger(minor)||minor<0)throw new Error('invalidMoney');const scale=100;return `${Math.trunc(minor/scale)}.${String(minor%scale).padStart(2,'0')}`; }
export const validReference=(value:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export function parseRevision(value:string) { const text=normalizeDigits(value); if(!/^[1-9]\d{0,8}$/.test(text)) throw new Error('invalidReference'); return Number(text); }
