'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { PageHeader, PageFrame, PageBody } from '@/shell/foundation/page';
import './rebuilt.css';
import { useRouter } from 'next/navigation';
import { Button, ButtonLink, Card, Fold, Input, MiddleTruncate, Segmented, StatusBadge, useMountFocus } from '@beirut-time/ui/foundation';
import { KeyRound, LogIn, UserPlus } from 'lucide-react';

const MODE_ICONS={signin:<LogIn className="bt-directional"/>,register:<UserPlus/>,recovery:<KeyRound/>};
import { request, ApiError } from '@/lib/api/client';
import { discoveryApi } from '@/features/discovery/api';
import { ContactDetailsPanel } from '@/features/business/contacts';
import { sellerApplicationRead } from './reads';
import { usePageRead } from '@/lib/page-speed/read';
import { beginSession, accountApi, landingPath, refreshSession, safeReturnPath, signOut, useSession, useSessionState } from './session';
import type { Session } from '@contracts/contracts-identity/accounts';
import { ErrorNotice, useIdentityCopy } from './shared';
import { useHeldSampleTab } from './sample-accounts';
import { SampleTabSignedOut } from './sample-tabs';

type Mode = 'signin' | 'register' | 'recovery' | 'reset';
/** A watch or checkout return address: `listing` names the public listing when the address carries one. */
export type Reserve = { listing?: string };
const textLink = 'font-semibold text-primary-ink underline underline-offset-4';
const submitLabel = { signin:'signinSubmit', register:'registerSubmit', recovery:'recoverySubmit', reset:'resetSubmit' } as const;
const listingId = /^[A-Za-z0-9_-]{1,64}$/;
/** The address that has just registered here. Publishing a new session remounts the whole page, so the
 * first-visit greeting cannot live in component state. It is dropped once the greeted page is left. */
let signedUp: string | null = null;
let welcomed = 0;
const sameAddress = (value: string) => value.trim().toLowerCase();
/** Reads a watch or checkout return address so the sign-in page can name what the person is reserving. */
export function reserveFrom(next: string | null): Reserve | undefined {
  // Only an address that signing in will really return to is named.
  const address = new URL(safeReturnPath(next), 'https://return.invalid');
  const path = address.pathname;
  const watch = /^\/watches\/([^/]+)$/.exec(path)?.[1];
  if (watch) return listingId.test(watch) ? { listing: watch } : {};
  if (path !== '/checkout') return undefined;
  const id = address.searchParams.get('listing_id');
  return id && listingId.test(id) ? { listing: id } : {};
}
export default function AccountView({ initialMode = 'signin' }: { initialMode?: Mode }) {
  const session = useSession();
  const sessionState = useSessionState();
  const {locale} = useIdentityCopy();
  const router = useRouter();
  const [revokeFailed,setRevokeFailed] = useState(false);
  const [revoking,setRevoking] = useState(false);
  const [watch,setWatch] = useState<string|null>(null);
  const [entry,setEntry] = useState<{mode:Mode|null; reserve?:Reserve}>({mode:null});
  useEffect(()=>{
    let alive = true;
    queueMicrotask(()=>{
      if(!alive) return;
      const address = new URL(window.location.href).searchParams;
      setEntry({mode: address.get('mode') === 'register' ? 'register' : null, reserve: reserveFrom(address.get('next'))});
    });
    return ()=>{alive = false;};
  },[]);
  const reserve = entry.reserve, listing = reserve?.listing;
  useEffect(()=>{
    if(!listing) return;
    const abort = new AbortController();
    discoveryApi.detail(listing, abort.signal).then(detail=>setWatch(detail.title || `${detail.brand} ${detail.model}`), ()=>undefined);
    return ()=>abort.abort();
  },[listing]);
  async function revoke() {
    setRevoking(true); signedUp = null;
    try {await signOut();setRevokeFailed(false);}
    catch {setRevokeFailed(true);}
    finally {setRevoking(false);}
  }
  function authenticated(signed: Session | null) {
    // A named next page wins; otherwise a returning person opens on their own start page.
    const asked = new URL(window.location.href).searchParams.get('next');
    const next = asked ? safeReturnPath(asked) : signed ? landingPath(signed) : '/account';
    if(next !== '/account') router.push(`/${locale}${next}`);
  }
  // Nobody signed in is one standing: the sign-in check settling keeps what a visitor chose and typed.
  const access = JSON.stringify([session?.account.id, session?.access_fingerprint, session ? sessionState : 'visitor', entry.mode]);
  return <AccountContent key={access} initialMode={entry.mode ?? initialMode} session={session} sessionState={sessionState} revokeFailed={revokeFailed} revoking={revoking} revoke={revoke} authenticated={authenticated} reserve={reserve ? {watch} : undefined}/>;
}

function AccountContent({initialMode, session, sessionState, revokeFailed, revoking, revoke, authenticated, reserve}: {initialMode:Mode; session:ReturnType<typeof useSession>; sessionState:ReturnType<typeof useSessionState>; revokeFailed:boolean; revoking:boolean; revoke:()=>Promise<void>; authenticated:(signed:Session|null)=>void; reserve?:{watch:string|null}}) {
  const { locale, t } = useIdentityCopy();
  // A sample tab signs in only from its link and Identity refuses a typed sign-in there,
  // so signed out it shows its own status instead of the password form.
  const sample = useHeldSampleTab();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [message, setMessage] = useState<''|'recoverySent'|'passwordChanged'>('');
  const operation = useRef<{ body: string; key: string; endpoint: string; authorization?: string } | null>(null);
  // A finished sign-in or sign-up draws the heading afresh, and that new heading takes focus.
  const [arrived,setArrived] = useState(0), focusHeading = useMountFocus<HTMLHeadingElement>(arrived > 0);
  const [unresolved, setUnresolved] = useState(false);
  useEffect(()=>()=>{ operation.current=null; },[]);
  const firstVisit = !!session && !!signedUp && signedUp === sameAddress(session.account.email);
  useEffect(()=>{
    // While the visitor is on the way back to another page, the greeting is kept for the account page.
    if(!firstVisit || safeReturnPath(new URL(window.location.href).searchParams.get('next')) !== '/account') return;
    welcomed++;
    // A remount greets again within the same turn; only leaving the page drops the greeting.
    return ()=>{ welcomed--; setTimeout(()=>{ if(!welcomed) signedUp=null; },0); };
  },[firstVisit]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending || unresolved) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const values: Record<string, string> = {};
    for (const [key,value] of data) if (typeof value === 'string') values[key] = value;
    if (values.password && (values.password.length > 128 || (mode !== 'signin' && values.password.length < 12))) { setError(new Error()); return; }
    const endpoint = mode === 'signin' ? 'login' : mode;
    if (mode === 'reset' && !values.token) values.token = window.location.hash.slice(1);
    if(mode==='recovery') values.locale=locale;
    if (!operation.current) operation.current = { body: JSON.stringify(values), key: crypto.randomUUID(), endpoint };
    await send(form);
  }
  async function send(form?: HTMLFormElement) {
    const saved = operation.current;
    if (!saved || pending) return;
    const {body,key,endpoint,authorization} = saved;
    setPending(true); setError(null); setMessage('');
    try {
      if (endpoint === 'login' || endpoint === 'register') {
        signedUp = endpoint === 'register' ? sameAddress(String(JSON.parse(body).email ?? '')) : null;
        const signed = await beginSession(endpoint, body, key);
        // A new account stays here for its first greeting; a returning person opens on their own start page.
        authenticated(endpoint === 'login' ? signed : null);}
      else if(endpoint==='password' && unresolved) {
        try {await request(`${accountApi}/password`, {method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key,Authorization:authorization!},body});}
        catch (failure) {
          if(failure instanceof ApiError && failure.code==='invalid_credentials') throw failure;
          await request(`${accountApi}/reset`, {method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({...JSON.parse(body),action:'password_receipt',authorization})});}
      }
      else await request(`${accountApi}/${endpoint}`, { method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key,...(authorization?{Authorization:authorization}:{})},body });
      if(operation.current !== saved) return;
      form?.reset(); operation.current = null;setUnresolved(false);
      if (endpoint === 'recovery') setMessage('recoverySent');
      else if (endpoint === 'reset' || endpoint === 'password') { setMode('signin'); setMessage('passwordChanged'); window.history.replaceState(null,'',window.location.pathname); if(endpoint==='password') await signOut().catch(()=>undefined); }
      else setArrived(count=>count+1);
    } catch (failure) {
      if(endpoint === 'login' || endpoint === 'register') signedUp = null;
      if(operation.current !== saved) return;
      if(failure instanceof ApiError && failure.status>=400 && failure.status<500 && ![408,429].includes(failure.status)
          && (endpoint!=='password' || failure.code==='invalid_credentials' || !unresolved && failure.status!==401)) {operation.current=null;setUnresolved(false);} else setUnresolved(true);
      setError(failure);
    }
    finally { setPending(false); }
  }
  async function logout() {
    operation.current=null;setUnresolved(false);
    setPending(true); setError(null); setMode('signin');
    await revoke();
    setPending(false);
  }
  async function password(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending || unresolved) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const nextPassword = String(data.get('new_password') ?? '');
    if (nextPassword.length < 12 || nextPassword.length > 128) { setError(new Error()); return; }
    let fresh;
    try {fresh=await refreshSession();if(!fresh) throw new Error();} catch(failure) {setError(failure);return;}
    if (!operation.current) operation.current = {endpoint:'password',key:crypto.randomUUID(),
      authorization:`Bearer ${fresh.access_token}`,
      body:JSON.stringify({current_password:data.get('current_password'),new_password:data.get('new_password')})};
    await send(form);
  }
  const reserving = !session && reserve;
  const title = session ? (firstVisit ? t.welcomeNew : t.welcome)
    : reserving ? (reserve.watch ? t.reserveTitle.replace('{watch}', reserve.watch) : t.reserveGeneric) : t.title;
  const creating = mode === 'register' || mode === 'reset';

  return <PageFrame><noscript><p className="identity-demo">{t.javascriptRequired}</p></noscript><PageHeader title={title} count={reserving ? t.reserveIntro : t.intro}/>
    <PageBody><div className="account-grid"><div className="account-stack">
      <Card><h2 key={arrived} ref={focusHeading} tabIndex={-1}>{session ? t.profile : sample ? t[`sample_${sample.role}`] : t[mode]}</h2><div className="account-stack">
        {sessionState === 'restoring' && <p role="status">{t.loading}</p>}
        {sessionState === 'unavailable' && <div className="account-feedback" role="alert"><p>{t.unavailable}</p><Button raised variant="outline" onClick={()=>{setError(null);void refreshSession().catch(setError);}}>{t.retry}</Button></div>}
        {session ? <div className="account-stack"><p>{session.account.display_name}</p><p><MiddleTruncate text={session.account.email} kind="email"/></p><div className="account-actions"><SellerOffer key={session.access_fingerprint} fingerprint={session.access_fingerprint}/></div><p><Link className={textLink} href={`/${locale}/consent`}>{t.consentLink}</Link></p><Button raised variant="outline" disabled={pending || revoking} onClick={logout}>{t.signout}</Button></div> : sample ? sessionState === 'signed-out' && <SampleTabSignedOut set={sample.set} role={sample.role}/> : <>
          <div className="identity-tabs" inert={pending}><Segmented locale={locale} disabled={pending} value={mode} label={t.profile} options={(['signin','register','recovery'] as const).map(value=>({value,label:t[value],icon:MODE_ICONS[value]}))} onValueChange={value=>{setMode(value as Mode);setError(null);setMessage('');}}/></div>
          {mode==='recovery' && <p className="identity-muted">{t.recoveryIntro}</p>}
          <form key={mode} method="post" onSubmit={submit} className="account-form" aria-busy={pending}>
            {mode==='register' && <Input label={t.name} name="display_name" autoComplete="name" required/>}
            {mode!=='reset' && <Input label={t.email} name="email" type="email" autoComplete="email" required/>}
            {mode==='reset' && <Input label={t.token} name="token" type="password" autoComplete="off"/>}
            {mode!=='recovery' && <Input label={mode==='reset'?t.newPassword:t.password} name="password" type="password" autoComplete={mode==='signin'?'current-password':'new-password'} hint={creating ? t.passwordHint : undefined} required/>}
            <Button raised type="submit" disabled={pending}>{pending?t.working:t[submitLabel[mode]]}</Button>
            {mode==='register' && <p className="identity-muted">{t.termsLead} <Link className={textLink} href={`/${locale}/help#help-terms`}>{t.termsLink}</Link></p>}
          </form>
        </>}
        <ErrorNotice error={error}/>{unresolved&&<Button raised disabled={pending} onClick={()=>void send()}>{t.retry}</Button>}{message&&<p className="account-feedback" role="status">{t[message]}</p>}
        {revokeFailed&&<div className="account-feedback" role="alert"><p>{t.logoutFailed}</p><Button raised disabled={pending || revoking} onClick={logout}>{t.signout}</Button></div>}
      </div></Card>
      {session&&!sample&&<SecurityCard><form method="post" onSubmit={password} className="account-form"><input type="hidden" autoComplete="username" value={session.account.email} readOnly/><Input label={t.currentPassword} type="password" name="current_password" autoComplete="current-password" required/><Input label={t.newPassword} type="password" name="new_password" autoComplete="new-password" hint={t.passwordHint} required/><Button raised type="submit" disabled={pending}>{pending?t.working:t.resetSubmit}</Button></form></SecurityCard>}
      {session&&<ContactSection intro={sample?t.contactsSample:t.contactsIntro} readOnly={!!sample}/>}
    </div><aside className="account-stack">{session&&<Card><p className="eyebrow">{t.privacy}</p><h2>{t.privateSelling}</h2><p>{t.privateIntro}</p><p>{t.privacyBody}</p></Card>}{!session&&<p><Link className={textLink} href={`/${locale}/account/data`}>{t.yourData}</Link></p>}<div className="identity-demo">{t.demo}</div></aside></div>
  </PageBody></PageFrame>;
}

/** Offers the private seller application, or the seller workspace once the application is approved.
 * Neither is offered before the application has been read; a failed read leaves a plain way to private selling. */
function SellerOffer({ fingerprint }: { fingerprint: string }) {
  const { locale, t } = useIdentityCopy();
  const { data, error } = usePageRead(sellerApplicationRead(fingerprint));
  if (!data && !error) return null;
  const approved = data?.application?.status === 'approved';
  return <>{approved && <StatusBadge tone="success">{t.approved}</StatusBadge>}<ButtonLink raised variant={data ? 'default' : 'outline'} href={`/${locale}${approved ? '/seller/dashboard' : '/seller/verification'}`}>{approved ? t.openWorkspace : data ? t.apply : t.privateSelling}</ButtonLink></>;
}

/** Brings the reader to the part of this page their address names. Such a part is drawn after the
 * session is restored, later than the browser's own jump to the address. */
function useArrival(id: string, arrive?: () => void) {
  const opening = useRef(arrive);
  useEffect(()=>{
    if(window.location.hash !== `#${id}`) return;
    let alive = true;
    queueMicrotask(()=>{
      if(!alive) return;
      opening.current?.();
      // A reader who acted while this page was arriving keeps their place.
      if(!document.documentElement?.hasAttribute('data-reader-moved')) document.getElementById(id)?.scrollIntoView?.();
    });
    return ()=>{alive = false;};
  },[id]);
}

/** My contact details, which other pages link to by its address. */
function ContactSection({ intro, readOnly }: { intro: string; readOnly?: boolean }) {
  const { t } = useIdentityCopy();
  useArrival('contact-details');
  return <section id="contact-details" aria-labelledby="contact-details-title" className="account-stack"><h2 id="contact-details-title">{t.contactsTitle}</h2><p className="identity-muted">{intro}</p><ContactDetailsPanel readOnly={readOnly}/></section>;
}

/** Security: the two-factor page link and the change-password form behind its own button. */
function SecurityCard({ children }: { children: ReactNode }) {
  const { locale, t } = useIdentityCopy();
  const [open, setOpen] = useState(false);
  useArrival('change-password', ()=>setOpen(true));
  return <section id="security" aria-labelledby="security-title"><Card><h2 id="security-title">{t.security}</h2>
    <p><Link className={textLink} href={`/${locale}/account/security`}>{t.twoFactor}</Link></p>
    <div id="change-password"><Fold label={t.changePassword} open={open} onOpenChange={setOpen}>{children}</Fold></div>
    <p><Link className={textLink} href={`/${locale}/account/data`}>{t.yourData}</Link></p></Card></section>;
}
