'use client';

import { ButtonLink, Card } from '@beirut-time/ui/foundation';
import { messages } from '@/lib/i18n';
import { useLocale } from '../locale-context';
import { PageFrame, PageHeader, PageBody } from '@/shell/foundation/page';
import { usePageTitle } from './page-title';

export function AboutPage() {
  const locale = useLocale(), t = messages(locale);
  usePageTitle(locale === 'ar' ? 'عن بيروت تايم' : 'About', locale);
  return <PageFrame><PageHeader title={t.promiseTitle}/><PageBody><div data-page-answer=""><Card>
    <p className="bt-text">{t.promise1Body}</p><p className="bt-text">{t.promise2Body}</p><p className="bt-text">{t.promise3Body}</p>
    <ButtonLink prefetch={false} href={`/${locale}`}>{t.backHome}</ButtonLink>
  </Card></div></PageBody></PageFrame>;
}
