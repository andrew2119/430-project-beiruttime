'use client';

import {useEffect, useRef, useState} from 'react';
import {Button, Card, Input, Label, Radio, SectionState} from '@beirut-time/ui';
import {authenticatedRequest, useSession} from '@/features/identity/session';
import {request} from '@/lib/api/client';
import {PageHeader} from '@/shell/page-header';
import {useLocale} from '@/shell/locale-context';
import {PageFrame} from './page-boundary';

type Method = 'whish' | 'omt';
type Wallet = {method: Method; reference: string; wallet_access_token: string};
type Item = {challenge_id: string; expires_at: string; code: string};
const root = '/api/web/v1/orders/v1/simulated-wallets';
const referencePattern = /^synthetic_[a-zA-Z0-9_-]{1,64}$/;
const tokenPattern = /^[A-Za-z0-9_-]{40,64}$/;
const labels = {
 en: {title: 'Simulated wallet', description: 'For Beirut Time simulated transfers only. This is not a real payment account.',
  method: 'Wallet provider', whish: 'Whish Money', omt: 'OMT Pay', create: 'Enrol a new simulated wallet',
  signIn: 'Sign in to enrol. Opening an existing inbox only requires its wallet credential.',
  reference: 'Wallet reference', credential: 'Wallet inbox credential', show: 'Open wallet inbox',
  keep: 'Save the wallet reference and credential somewhere private. The credential is shown only once.',
  forget: 'Close inbox and clear credentials', unavailable: 'Could not open the simulated wallet. Check the wallet details and try again.',
  empty: 'No unexpired payout confirmation codes', code: 'Payout confirmation code', expires: 'Expires at', recipient: 'Manage payout recipient'},
 ar: {title: 'المحفظة التجريبية', description: 'للتحويلات التجريبية في بيروت تايم فقط. ليست حساب دفع حقيقياً.',
  method: 'مزود المحفظة', whish: 'ويش موني', omt: 'أو إم تي باي', create: 'سجّل محفظة تجريبية جديدة',
  signIn: 'سجّل الدخول لإنشاء محفظة. فتح صندوق محفظة موجودة يتطلّب مفتاحها فقط.',
  reference: 'مرجع المحفظة', credential: 'مفتاح صندوق المحفظة', show: 'افتح صندوق المحفظة',
  keep: 'احتفظ بمرجع المحفظة ومفتاحها في مكان خاص. يظهر المفتاح مرة واحدة فقط.',
  forget: 'أغلق الصندوق وامسح المفتاح', unavailable: 'تعذّر فتح المحفظة التجريبية. تحقّق من التفاصيل وحاول مجدداً.',
  empty: 'لا توجد رموز تأكيد سارية للعائدات', code: 'رمز تأكيد العائدات', expires: 'تنتهي الصلاحية في', recipient: 'إدارة مستلم العائدات'},
};

export default function SimulatedWallet() {
 const locale = useLocale(), t = labels[locale], session = useSession();
 const [method, setMethod] = useState<Method>('whish'), [reference, setReference] = useState(''), [token, setToken] = useState('');
 const [created, setCreated] = useState<Wallet | null>(null), [items, setItems] = useState<Item[] | null>(null);
 const [failed, setFailed] = useState(false), [busy, setBusy] = useState(false);
 const generation = useRef(0), active = useRef(false);
 function clear() {
  generation.current++; active.current = false; setBusy(false); setCreated(null); setItems(null); setToken(''); setReference(''); setFailed(false);
 }
 useEffect(() => {
  window.addEventListener('bt:access-change', clear);
  return () => {generation.current++; window.removeEventListener('bt:access-change', clear);};
 }, []);
 async function run(work: (current: () => boolean) => Promise<void>) {
  if (active.current) return;
  const currentGeneration = ++generation.current;
  const current = () => generation.current === currentGeneration;
  active.current = true; setBusy(true); setFailed(false); setItems(null);
  try {await work(current);} catch {if (current()) setFailed(true);}
  finally {if (current()) {active.current = false; setBusy(false);}}
 }
 async function enroll() {
  if (!session) return;
  await run(async current => {
   setCreated(null);
   const wallet = await authenticatedRequest<Wallet>(root, {method: 'POST', accessFingerprint: session.access_fingerprint,
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({method})});
   if (wallet.method !== method || !referencePattern.test(wallet.reference) || !tokenPattern.test(wallet.wallet_access_token)) throw Error('wallet_unavailable');
   if (current()) {setCreated(wallet); setReference(wallet.reference); setToken(wallet.wallet_access_token);}
  });
 }
 async function readInbox() {
  if (!referencePattern.test(reference) || !tokenPattern.test(token)) return;
  await run(async current => {
   const response = await request<{method: Method; reference: string; items: Item[]}>(
    `${root}/${method}/${encodeURIComponent(reference)}/confirmations`, {headers: {Authorization: `Wallet ${token}`}});
   if (response.method !== method || response.reference !== reference || !Array.isArray(response.items) || response.items.length > 25
       || response.items.some(item => !/^[0-9]{6}$/.test(item.code) || !Number.isFinite(Date.parse(item.expires_at)))) throw Error('wallet_unavailable');
   if (current()) setItems(response.items.filter(item => Date.parse(item.expires_at) > Date.now()));
  });
 }
 return <PageFrame><PageHeader title={t.title} count={t.description}/><Card>
  <div dir={locale === 'ar' ? 'rtl' : 'ltr'} className="grid gap-4">
   <form className="grid gap-4" onSubmit={event => {event.preventDefault(); void readInbox();}}>
    <fieldset className="grid gap-2" disabled={busy}>
     <legend>{t.method}</legend>
     {(['whish','omt'] as const).map(value => <Radio key={value} name="wallet-method" value={value} checked={method === value}
      onChange={() => {clear(); setMethod(value);}}>{t[value]}</Radio>)}
     <Label htmlFor="wallet-reference">{t.reference}</Label>
     <Input id="wallet-reference" value={reference} dir="ltr" maxLength={74} autoComplete="off"
      onChange={event => {setItems(null); setReference(event.target.value);}}/>
     <Label htmlFor="wallet-inbox-key">{t.credential}</Label>
     <Input id="wallet-inbox-key" value={token} dir="ltr" type="password" maxLength={64} autoComplete="off"
      onChange={event => {setItems(null); setToken(event.target.value);}}/>
    </fieldset>
    <Button type="submit" disabled={busy || !referencePattern.test(reference) || !tokenPattern.test(token)}>{t.show}</Button>
   </form>
   {session ? <Button type="button" disabled={busy} onClick={() => void enroll()}>{t.create}</Button> : <p>{t.signIn}</p>}
   {created ? <div className="break-all"><p>{t.keep}</p><p>{t.reference}: <bdi>{created.reference}</bdi></p>
    <p>{t.credential}: <bdi>{created.wallet_access_token}</bdi></p></div> : null}
   <div role="status">{failed ? <SectionState title={t.unavailable}/> : items?.length === 0 ? <SectionState title={t.empty}/> : null}</div>
   {items?.length ? <ul className="grid gap-3">{items.map(item => <li key={item.challenge_id}>
    <p>{t.code}: <bdi>{item.code}</bdi></p><p>{t.expires} <time dateTime={item.expires_at}>{new Intl.DateTimeFormat(locale,
     {dateStyle:'short',timeStyle:'short',timeZone:'Asia/Beirut'}).format(new Date(item.expires_at))}</time></p></li>)}</ul> : null}
   <Button type="button" onClick={clear}>{t.forget}</Button>
   <a href={`/${locale}/seller/payout-recipient`}>{t.recipient}</a>
  </div>
 </Card></PageFrame>;
}
