import { formatMoney } from '@beirut-time/ui/foundation';
/** Format retained USD cents without rounding through a fractional number. */
export function formatUsdMinor(minor: number, locale: 'en' | 'ar'): string {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new RangeError('invalid_money');
  return formatMoney(minor, 'USD', locale);
}
