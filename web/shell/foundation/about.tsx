'use client';

import { ButtonLink, Card } from '@beirut-time/ui/foundation';
import { messages } from '@/lib/i18n';
import { useLocale } from '../locale-context';
import { PageFrame, PageHeader, PageBody } from '@/shell/foundation/page';
import { usePageTitle } from './page-title';
import { AnswerArrival } from '@/lib/page-speed/arrival';
import foundation from '@/registrations/L00';

export function AboutPage() {
  const locale = useLocale(), t = messages(locale);
  // The page is named as its navigation row is: a phone header holds a short name, never a sentence.
  const title = foundation.navigation.find(row => row.id === 'about')!.label[locale];
  usePageTitle(title, locale);
  return <PageFrame><PageHeader title={title}/><PageBody><AnswerArrival view="about"><Card className="bt-about">
    <h2 className="bt-heading">{t.promiseTitle}</h2>
    <p className="bt-text">{t.promise1Body}</p><p className="bt-text">{t.promise2Body}</p><p className="bt-text">{t.promise3Body}</p>
    <ButtonLink prefetch href={`/${locale}`}>{t.backHome}</ButtonLink>
  </Card></AnswerArrival></PageBody></PageFrame>;
}
