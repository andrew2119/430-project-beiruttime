'use client';
import { useLocale } from '@/shell/locale-context';
import { messages } from '@/lib/i18n';
import { Button } from '@/shell/primitives';
import { State } from '@beirut-time/ui/foundation';
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = messages(useLocale());
  return <State kind="error" headingLevel={1} title={t.errorTitle} body={t.errorBody}><Button chonk onClick={reset}>{t.retry}</Button></State>;
}
