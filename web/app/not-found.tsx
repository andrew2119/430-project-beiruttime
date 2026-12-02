import { headers } from 'next/headers';
import { SearchX } from 'lucide-react';
import { ButtonLink, State } from '@beirut-time/ui/foundation';
import { messages } from '@/lib/i18n';

/** An address with no page stays inside the shell, in the page frame, and leads back to the person's own start. */
export default async function NotFound() {
  const locale = (await headers()).get('x-bt-locale') === 'ar' ? 'ar' : 'en', t = messages(locale);
  return <section className="bt-page"><div className="bt-page-body">
    <State icon={SearchX} headingLevel={1} title={t.notFound}><ButtonLink raised href={`/${locale}`}>{t.backHome}</ButtonLink></State>
  </div></section>;
}
