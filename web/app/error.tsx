'use client';
import { Button, State } from '@beirut-time/ui/foundation';
import { messages } from '@/lib/i18n';
import { useLocale } from '@/shell/locale-context';
import { usePageTitle } from '@/shell/foundation/page-title';

/** A page that failed to draw stays inside the shell, in the page frame, with one way forward. */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useLocale(), t = messages(locale);
  usePageTitle(t.errorTitle, locale);
  return <section className="bt-page"><div className="bt-page-body">
    <State kind="error" headingLevel={1} title={t.errorTitle} body={t.errorBody}><Button raised onClick={reset}>{t.retry}</Button></State>
  </div></section>;
}
