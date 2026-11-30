'use client';
import { Button, ButtonLink, State } from '@beirut-time/ui/foundation';
import { PageLoading } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { refreshSession, signInHref, type useSessionState } from '@/features/identity/session';
import { copy } from './copy';

type Props = {
  page: 'cleaning' | 'fit' | 'enlargement' | 'reduction' | 'appointments';
  signedIn: boolean;
  sessionState: ReturnType<typeof useSessionState>;
  /** The address to come back to after signing in, without the language prefix. */
  returnTo: string;
};

function ChooseBusiness({quiet = false}: {quiet?: boolean}) {
  const locale = useLocale();
  return <ButtonLink raised variant={quiet ? 'outline' : 'default'} href={`/${locale}/services?purpose=servicing`}>{copy[locale].choose}</ButtonLink>;
}

/** A customer's care work starts with a business they choose, or with a request they already opened. */
export function CareLinks() {
  const locale = useLocale();
  return <><ChooseBusiness/><ButtonLink raised variant="outline" href={`/${locale}/custom-requests`}>{copy[locale].requests}</ButtonLink></>;
}

/** The saved business does not list this service on its public profile. */
export function CareNotOffered({page}: {page: 'cleaning' | 'fit' | 'enlargement'}) {
  const t = copy[useLocale()].notOffered[page];
  return <State title={t.title} body={t.body}><ChooseBusiness/></State>;
}

/** What a care page shows until it has both a signed-in customer and a request to open. */
export function CareStart({page, signedIn, sessionState, returnTo}: Props) {
  const locale = useLocale(), t = copy[locale];
  if (signedIn) return <State title={t.startTitle} body={t[page].startBody}><CareLinks/></State>;
  if (sessionState === 'restoring') return <PageLoading label={t.checking}/>;
  if (sessionState === 'unavailable') return <State kind="error" title={t.unavailableTitle} body={t.unavailableBody}>
    <Button raised onClick={() => void refreshSession().catch(() => {})}>{t.retry}</Button>
  </State>;
  return <State title={t[page].signInTitle} body={t.signInBody}>
    <ButtonLink raised href={signInHref(returnTo, locale)}>{t.signIn}</ButtonLink><ChooseBusiness quiet/>
  </State>;
}
