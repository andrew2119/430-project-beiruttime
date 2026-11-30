'use client';

import { ButtonLink, Card } from '@beirut-time/ui/foundation';
import { useSession, useSessionState } from '@/features/identity/session';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { copy } from './copy';
import { nextStep } from './next-step';
import './styles.css';

/** How a person with a watch starts selling it: the three steps, then the one
 * action that fits them. No action shows while the session is still answering,
 * so a signed-in person is never offered a sign-in that vanishes. */
export default function SellYourWatch() {
  const locale = useLocale(), t = copy[locale];
  const session = useSession(), state = useSessionState();
  const next = state === 'restoring' ? null : nextStep(state === 'authenticated' ? session : null);
  return <PageFrame>
    <PageHeader title={t.title} count={t.lead}/>
    <PageBody>
      <Card>
        <ol className="sell-steps" aria-label={t.how}>{t.steps.map(([title, body]) => <li key={title}><h2 className="bt-heading">{title}</h2><p className="bt-text">{body}</p></li>)}</ol>
        {next && <div className="sell-next"><ButtonLink raised href={`/${locale}${next.path}`}>{t[next.action]}</ButtonLink></div>}
      </Card>
      <p className="bt-text">{t.business}</p>
    </PageBody>
  </PageFrame>;
}
