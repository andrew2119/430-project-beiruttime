import type { Locale } from '@/lib/i18n';

/** The site shows businesses it has no tie to, and says so under every page. */
const COPY = {
  en: 'Student course project demo. Not affiliated with any business shown.',
  ar: 'عرض تجريبي لمشروع طلابي ضمن مقرر دراسي. لا صلة له بأي نشاط تجاري معروض.',
} as const;

export function DemoSiteNotice({ locale }: { locale: Locale }) {
  return <footer className="bt-micro bt-demo-footer">{COPY[locale]}</footer>;
}
