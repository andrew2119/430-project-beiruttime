'use client';
import { useState } from 'react';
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
/** The rail's footer: who is here and their two quick switches, then the
 * account, language, install and sign-out rows at the compact footer size. */
export function ShellProfile({locale,path}: {locale:Locale;path:string}) {
  const session = useSession(), state = useSessionState(), t = SHELL_COPY[locale];
  const [pending,setPending] = useState(false), [revokeFailed,setRevokeFailed] = useState(false);
  const display = session?.account.display_name;
  const name = display?.trim() ? display : session ? t.account : state === 'restoring' ? t.restoring : t.visitor;
  const email = session?.account.email?.trim(), detail = email || t.browse;
  const here = shellPath(path);
  const settingsHere = here === '/settings', accountHere = here === '/account' || here.startsWith('/account/');
  return <div className="bt-shell-profile">
    <div className="bt-profile-identity"><Avatar name={name} label={name} size="compact"/><div className="bt-profile-copy"><p className="bt-profile-name">{name}</p><p className="bt-profile-detail" data-wrap={email ? undefined : ''}>{detail}</p></div>
      <ButtonLink href={`/${locale}/settings`} variant="ghost" size="icon" className="bt-profile-action" aria-label={t.settings} aria-current={settingsHere ? 'page' : undefined}><Settings aria-hidden="true"/></ButtonLink>
      <ThemeSwitch lightLabel={t.light} darkLabel={t.dark}/>
    </div>
    <DestinationLink href={`/${locale}/account`} label={session ? t.account : t.signIn} icon="account" active={accountHere} path={path} appearance="foot"/>
    <LocaleControl locale={locale}/>
    <ShellInstall locale={locale}/>
    {state === 'unavailable' && <State kind="error" headingLevel={3} title={t.unavailable} body={t.keepBrowsing}><Button variant="ghost" className="bt-destination bt-destination-foot" onClick={()=>void refreshSession().catch(()=>toast.error(t.unavailable))}><RotateCw className="bt-shell-foot-glyph" aria-hidden="true"/>{t.retry}</Button></State>}
    {(session || revokeFailed || pending) && <Button variant="ghost" className="bt-destination bt-destination-foot" busy={pending} onClick={async()=>{setPending(true);try {await signOut();setRevokeFailed(false);} catch {setRevokeFailed(true);toast.error(t.signOutError);} finally {setPending(false);}}}><LogOut className="bt-shell-foot-glyph" aria-hidden="true"/>{t.signOut}</Button>}
  </div>;
}
