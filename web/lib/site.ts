import type { Locale } from '@/lib/i18n';

/** The site's own name and one-line description, read by the page head and the install manifest alike. */
export const SITE_COPY: Readonly<Record<Locale, { name: string; description: string }>> = {
  en: { name: 'Beirut Time', description: 'Lebanon’s independent watch marketplace.' },
  ar: { name: 'بيروت تايم', description: 'سوق الساعات المستقل في لبنان.' },
};
