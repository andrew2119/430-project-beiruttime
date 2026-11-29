import { formatMoney, formatNumber } from '@beirut-time/ui/foundation';
export function formatMinor(minor: number, currency: 'USD' | 'LBP', locale: 'en' | 'ar', minorUnits = 'minor units') {
  if (!Number.isSafeInteger(minor) || minor < 0 || (currency !== 'USD' && currency !== 'LBP')) throw new RangeError('Invalid indicative amount');
  if (currency === 'LBP') return `${formatNumber(minor, locale)} LBP · ${minorUnits}`;
  return formatMoney(minor, 'USD', locale);
}
