import { formatMoney } from '@beirut-time/ui/foundation';
export function money(minor: number, locale: 'en' | 'ar') {
  const missing = locale === 'ar' ? 'غير متاح' : 'Unavailable';
  return minor < 0 ? missing : formatMoney(minor, 'USD', locale, missing);
}
