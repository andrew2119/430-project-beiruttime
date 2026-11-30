import type { Locale } from '@beirut-time/i18n';
import { Button, ButtonLink, Card } from '@beirut-time/ui/foundation';
import { emailCopy } from './email-copy';

/** The inbox's way to its sample emails. It waits while an inbox change is unsettled, so that leaving
 * the page does not lose the way to retry it. */
export function EmailNoticesCard({locale,blocked}:{locale:Locale;blocked:boolean}) {
  const words=emailCopy[locale];
  return <Card><section className="l22-inbox-notice" aria-labelledby="inbox-email"><h2 id="inbox-email" className="bt-heading">{words.title}</h2><p className="bt-text">{words.linkBody}</p><div className="l22-inbox-actions">{blocked?<Button raised variant="outline" disabled>{words.link}</Button>:<ButtonLink raised href={`/${locale}/inbox/email`} variant="outline">{words.link}</ButtonLink>}</div></section></Card>;
}
