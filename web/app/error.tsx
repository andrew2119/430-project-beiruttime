'use client';

import { Button } from '@beirut-time/ui/foundation';
import { RecoveryFace } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { usePageTitle } from '@/shell/foundation/page-title';
import { messages } from '@/lib/i18n';

export default function ErrorPage({error, reset}: {error: Error & {digest?: string}; reset: () => void}) {
  const locale = useLocale(), t = messages(locale);
  usePageTitle(t.errorTitle, locale);
  return <RecoveryFace kind="error" title={t.errorTitle} body={locale === 'ar' ? 'تعذّر عرض هذه الصفحة. حاول فتحها من جديد.' : 'This page could not be shown. Try opening it again.'}>
    {error.digest && <p className="bt-recovery-detail">{locale === 'ar' ? 'المرجع: ' : 'Reference: '}<bdi>{error.digest}</bdi></p>}
    <Button variant="outline" onClick={reset}>{t.retry}</Button>
  </RecoveryFace>;
}
