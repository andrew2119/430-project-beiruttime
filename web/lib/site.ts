import type { Locale } from '@/lib/i18n';

/**
 * The site's own name and one-line description for the install manifest and the page head.
 * Page titles spell the name out in full, because each title is read as written.
 */
export const SITE_COPY: Readonly<Record<Locale, { name: string; description: string }>> = {
  en: { name: 'Beirut Time', description: 'Lebanon’s independent watch marketplace.' },
  ar: { name: 'بيروت تايم', description: 'سوق الساعات المستقل في لبنان.' },
};
