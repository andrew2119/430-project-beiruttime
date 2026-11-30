'use client';
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { LogOut, RotateCw, Settings } from 'lucide-react';
import { Avatar, Button, ButtonLink, State, toast } from '@beirut-time/ui/foundation';
import { refreshSession, signOut, useSession, useSessionState } from '@/features/identity/session';
import type { Locale } from '@/lib/i18n';
import { ShellInstall } from './install';
import { LocaleControl } from './locale-control';
import { ThemeSwitch } from '@/shell/theme-switch';
import { DestinationLink } from './destination';
import { SHELL_COPY } from './copy';
import { shellPath } from './path';
import { useBusinessName } from './navigation';
/** The rail's footer: who is here and their two quick switches, then the
 * account, language, install and sign-out rows at the compact footer size. */
export function ShellProfile({locale,path}: {locale:Locale;path:string}) {
  const session = useSession(), state = useSessionState(), t = SHELL_COPY[locale];
  const [pending,setPending] = useState(false), [revokeFailed,setRevokeFailed] = useState(false);
  const display = session?.account.display_name;
  const name = display?.trim() ? display : session ? t.account : state === 'restoring' ? t.restoring : t.visitor;
  // A dealer or brand member sees which business they work for; everyone else sees their email.
  const business = useBusinessName();
  const detail = business ? <bdi>{business}</bdi> : session?.account.email?.trim() || t.browse;
  const here = shellPath(path);
  const settingsHere = here === '/settings', accountHere = here === '/account' || here.startsWith('/account/');
  return <div className="bt-shell-profile">
    <div className="bt-profile-identity"><Avatar name={name} label={name} size="compact"/><div className="bt-profile-copy"><p className="bt-profile-name">{name}</p><p className="bt-profile-detail">{detail}</p></div>
      <ButtonLink raised href={`/${locale}/settings`} variant="outline" size="icon-sm" className="bt-profile-action" aria-label={t.settings} aria-current={settingsHere ? 'page' : undefined}><Settings aria-hidden="true"/></ButtonLink>
      <ThemeSwitch label={t.theme} lightLabel={t.light} darkLabel={t.dark} locale={locale}/>
    </div>
    <DestinationLink href={`/${locale}/account`} label={session ? t.account : t.signIn} icon="account" active={accountHere} path={path} appearance="foot"/>
    <LocaleControl locale={locale}/>
    <ShellInstall locale={locale}/>
    {state === 'unavailable' && <State kind="error" headingLevel={3} title={t.unavailable} body={t.keepBrowsing}><Button variant="ghost" className="bt-destination bt-destination-foot" onClick={()=>void refreshSession().catch(()=>toast.error(t.unavailable))}><RotateCw className="bt-shell-foot-glyph" aria-hidden="true"/>{t.retry}</Button></State>}
    {(session || revokeFailed || pending) && <Button variant="ghost" className="bt-destination bt-destination-foot" busy={pending} onClick={async()=>{setPending(true);try {await signOut();setRevokeFailed(false);} catch {setRevokeFailed(true);toast.error(t.signOutError);} finally {setPending(false);}}}><LogOut className="bt-shell-foot-glyph bt-directional" aria-hidden="true"/>{t.signOut}</Button>}
  </div>;
}
const TOPBAR_COPY = {en:{signIn:'Sign in'},ar:{signIn:'دخول'}} as const;
/** Sign in comes back to the same page with its filters. Only a settled visitor
 * sees it, so the address is read in the browser. */
function GuestSignIn({locale,path}: {locale:Locale;path:string}) {
  const query = useSearchParams().toString(), here = shellPath(path);
  return <ButtonLink href={`/${locale}/account?next=${encodeURIComponent(query ? `${here}?${query}` : here)}`} variant="outline" size="sm" className="bt-destination bt-shell-topbar-account">{TOPBAR_COPY[locale].signIn}</ButtonLink>;
}
/** The phone top bar's own way in: Sign in for a visitor, the person's avatar
 * to their account once signed in, and nothing while the session restores. */
export function ShellTopbarAccount({locale,path}: {locale:Locale;path:string}) {
  const session = useSession(), state = useSessionState(), t = SHELL_COPY[locale];
  if (state === 'signed-out') return <GuestSignIn locale={locale} path={path}/>;
  if (!session) return null;
  const display = session.account.display_name?.trim(), name = display || t.account;
  return <ButtonLink href={`/${locale}/account`} variant="ghost" size="icon" className="bt-destination bt-shell-topbar-account" aria-label={name} aria-current={shellPath(path) === '/account' ? 'page' : undefined}><Avatar name={name} label={name} size="compact"/></ButtonLink>;
}
