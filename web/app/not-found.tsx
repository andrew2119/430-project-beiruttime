import { ButtonLink } from '@beirut-time/ui/foundation';
import { messages } from '@/lib/i18n';
import { getLocale } from '@/shell/locale';
import { BoundaryTitle, RecoveryFace } from '@/shell/foundation/page';

export default async function NotFound() {
  const locale = await getLocale(), t = messages(locale);
  return <><BoundaryTitle title={t.notFound} locale={locale}/>
    <RecoveryFace kind="not-found" title={t.notFound} body={locale === 'ar' ? 'قد تكون الصفحة نُقلت أو لم تعد متاحة.' : 'It may have moved or may no longer be available.'}>
      <ButtonLink prefetch={false} variant="outline" href={`/${locale}`}>{t.backHome}</ButtonLink>
    </RecoveryFace>
  </>;
}
