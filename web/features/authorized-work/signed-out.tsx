'use client';
import { State, ButtonLink } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { signInHref, useSessionState } from '@/features/identity/session';
import { copyFor } from './words';

/** What a visitor without a sign-in sees: one sentence and a sign-in that returns to this page. */
export default function SignedOut({ next, body }: { next: string; body: string }) {
  const locale = useLocale(); const t = copyFor(locale);
  const state = useSessionState();
  if (state === 'restoring') return <State kind="loading" title={t.signIn} body={t.checking}/>;
  if (state === 'unavailable') return <State kind="error" title={t.signIn} body={t.sessionUnavailable}/>;
  return <State title={t.signIn} body={body}><ButtonLink raised href={signInHref(next, locale)}>{t.signIn}</ButtonLink></State>;
}
