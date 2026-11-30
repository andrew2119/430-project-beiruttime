'use client';
import {useEffect, useRef, useState} from 'react';
import {recipientRead, type Result, type RecipientScope} from './read';
import {ChallengeExpired, recipientWrite, requestChallenge, submitRecipient, verifyChallenge, type Challenge, type Destination} from './challenge';
import {Button, Card, Input, Label, Radio, SectionState} from '@beirut-time/ui';
import {PageHeader} from '@/shell/page-header';
import {PageFrame, usePageRead} from './page-boundary';
import {useLocale} from '@/shell/locale-context';
import {refreshSession, signInHref, useSession, useSessionState} from '@/features/identity/session';
import {ApiError} from '@/lib/api/client';

const copy = {
 en: {title: 'Payout recipient', description: 'Simulated wallets only. Pending transfers keep their original recipient.',
  reference: 'Simulated wallet reference', method: 'Recipient method', whish: 'Whish Money', omt: 'OMT Pay',
  inbox: 'Open simulated wallet inbox in a new tab', request: 'Send wallet code', ready: 'Enter the code from the selected wallet, your password and the code from your authenticator.',
  password: 'Your password', factor: 'Authenticator code', wallet: 'Wallet code', save: 'Verify and save',
  edit: 'Change wallet details', wrong: 'Verification was refused. Check the password and both codes.',
  expired: 'The verification expired. Request a new wallet code.', retry: 'Resolve the same operation',
  unavailable: 'The service is unavailable. No change is confirmed.', pending: 'Change pending',
  saved: 'Recipient saved', denied: 'Current wallet or payout access denied', empty: 'No recipient saved',
  loading: 'Loading', signIn: 'Sign in to manage your recipient', restore: 'Session unavailable',
  restoreRetry: 'Retry session', load: 'Reload current recipient'},
 ar: {title: 'مستلم العائدات', description: 'المحافظ التجريبية فقط. تحتفظ التحويلات المعلقة بالمستلم الأصلي.',
  reference: 'مرجع المحفظة التجريبية', method: 'طريقة الاستلام', whish: 'ويش موني', omt: 'أو إم تي باي',
  inbox: 'افتح صندوق المحفظة التجريبية في تبويب جديد', request: 'أرسل رمز المحفظة', ready: 'أدخل رمز المحفظة المحددة وكلمة المرور ورمز تطبيق المصادقة.',
  password: 'كلمة المرور', factor: 'رمز تطبيق المصادقة', wallet: 'رمز المحفظة', save: 'تحقق واحفظ',
  edit: 'غيّر تفاصيل المحفظة', wrong: 'تم رفض التحقق. تحقق من كلمة المرور والرمزين.',
  expired: 'انتهت صلاحية التحقق. اطلب رمزاً جديداً للمحفظة.', retry: 'استعلم عن العملية نفسها',
  unavailable: 'الخدمة غير متاحة. لم يتم تأكيد أي تغيير.', pending: 'التغيير معلق',
  saved: 'تم حفظ المستلم', denied: 'تم رفض الوصول إلى المحفظة أو العائدات', empty: 'لا يوجد مستلم محفوظ',
  loading: 'جار التحميل', signIn: 'سجّل الدخول لإدارة مستلم العائدات', restore: 'الجلسة غير متاحة',
  restoreRetry: 'أعد محاولة الجلسة', load: 'أعد تحميل المستلم الحالي'},
};
type State = 'ready' | 'wrong' | 'expired' | 'unavailable' | 'pending' | 'saved' | 'denied' | 'empty' | 'loading';

export default function RecipientPage() {
 const session = useSession();
 const sessionState = useSessionState();
 const actor = session?.principal.actor;
 const organization = actor?.organization_id ?? null;
 return <RecipientForm key={`${session?.access_fingerprint ?? 'signed-out'}:${organization ?? 'personal'}`}
  owner={session?.access_fingerprint} subject={organization ?? actor?.subject_id} organization={organization} sessionState={sessionState}/>;
}

function RecipientForm({owner, subject, organization, sessionState}: {owner?: string; subject?: string;
 organization: string | null; sessionState: ReturnType<typeof useSessionState>}) {
 const locale = useLocale(), t = copy[locale];
 const scope: RecipientScope | null = owner && subject ? {owner, subject, organization} : null;
 const {cache, read} = usePageRead(scope);
 const cached = read ? cache.getQueryData<Result>(read.queryKey) : null;
 const initial = cached?.state === 'succeeded' ? cached : null;
 const [current, setCurrent] = useState<Result | null>(initial);
 const [state, setState] = useState<State>(initial ? (initial.revision ? 'saved' : 'empty') : 'loading');
 const [reference, setReference] = useState('');
 const [method, setMethod] = useState<Destination['method']>('whish');
 const [binding, setBinding] = useState<Destination | null>(null);
 const [challenge, setChallenge] = useState<Challenge | null>(null);
 const [password, setPassword] = useState(''), [factor, setFactor] = useState(''), [wallet, setWallet] = useState('');
 const [operation, setOperation] = useState<ReturnType<typeof recipientWrite> | null>(null);
 const [busy, setBusy] = useState(false);
 const active = useRef(true), inflight = useRef(false);
 const clearCredentials = () => {setPassword(''); setFactor(''); setWallet('');};
 const clearChallenge = () => {clearCredentials(); setBinding(null); setChallenge(null);};
 useEffect(() => {
  active.current = true;
  const clear = () => {active.current = false; clearChallenge(); setReference(''); setCurrent(null); setOperation(null); setState('denied');};
  window.addEventListener('bt:access-change', clear);
  return () => {active.current = false; window.removeEventListener('bt:access-change', clear);};
 }, []);
 async function run(work: () => Promise<void>) {
  if (!active.current || inflight.current) return;
  inflight.current = true; setBusy(true);
  try {await work();} finally {inflight.current = false; if (active.current) setBusy(false);}
 }
 async function load(force = true) {
  if (!read) return;
  await run(async () => {
   try {
    const value = await cache.fetchQuery({...read, ...(force ? {staleTime: 0} : {})});
    if (!active.current) return;
    if (value.state !== 'succeeded') {setCurrent(null); setState(value.state === 'denied' ? 'denied' : 'unavailable'); return;}
    setCurrent(value); setState(value.revision ? 'saved' : 'empty');
   } catch {if (active.current) setState('unavailable');}
  });
 }
 useEffect(() => {
  const timer = setTimeout(() => void load(false), 0);
  return () => clearTimeout(timer);
  // The retained view refreshes once per selected scope.
  // eslint-disable-next-line react-hooks/exhaustive-deps
 }, [owner, subject, organization]);
 const canRequest = /^synthetic_[a-zA-Z0-9_-]{1,64}$/.test(reference);

 async function send() {
  if (!owner || !current || !canRequest) return;
  await run(async () => {
   const destination = binding ?? {operation_id: crypto.randomUUID(), subject_id: current.subject_id,
    organization_id: current.organization_id, expected_revision: current.revision, method, reference};
   setBinding(destination);
   try {
    const result = await requestChallenge(owner, destination);
    if (active.current) {setChallenge(result); setState('ready');}
   } catch (error) {
    if (!active.current) return;
    if (error instanceof ChallengeExpired) {clearChallenge(); setState('expired');}
    else if (error instanceof ApiError && [401, 403, 409].includes(error.status)) {clearChallenge(); setState('denied');}
    else setState('unavailable');
   }
  });
 }

 async function submit() {
  if (!owner || !current || (!operation && (!binding || !challenge))) return;
  await run(async () => {
   let op = operation;
   if (!op && binding && challenge) {
    try {
     const proof = await verifyChallenge(owner, challenge, {password, factor_code: factor, wallet_code: wallet});
     if (!active.current) return;
     op = recipientWrite(binding, proof);
     clearChallenge(); setOperation(op);
    } catch (error) {
     if (!active.current) return;
     if (error instanceof ChallengeExpired || (error instanceof ApiError && error.status === 409)) {
      clearChallenge(); setState('expired');
     } else if (error instanceof ApiError && error.status === 403) {clearCredentials(); setState('wrong');}
     else if (error instanceof ApiError && error.status === 401) {clearChallenge(); setState('denied');}
     else setState('unavailable');
     return;
    }
   }
   if (!op) return;
   setState('pending');
   try {
    const result = await submitRecipient(owner, organization, op, operation !== null);
    if (!active.current) return;
    if (result.schema_version !== 1 || result.subject_id !== current.subject_id || result.organization_id !== current.organization_id) throw Error();
    if (result.state === 'denied') {
     if (read) cache.removeQueries({queryKey: read.queryKey, exact: true});
     setOperation(null); setCurrent(null); setState('denied'); return;
    }
    if (result.operation_id !== op.id) throw Error();
    if (result.state === 'pending') return;
    if (result.revision !== current.revision + 1) throw Error();
    setOperation(null); setCurrent(result); setReference('');
    if (read) cache.setQueryData(read.queryKey, result);
    setState('saved');
   } catch (error) {
    if (!active.current) return;
    if (error instanceof ApiError && [401, 403].includes(error.status)) {
     setOperation(null); setCurrent(null); setState('denied');
    } else if (error instanceof ApiError && error.status === 409 && ['stale_revision', 'operation_conflict'].includes(error.code)) {
     setOperation(null); setCurrent(null); setState('unavailable');
    } else setState('pending');
   }
  });
 }

 if (!owner) return <PageFrame><PageHeader title={t.title} count={t.description}/><Card>
  <SectionState title={sessionState === 'restoring' ? t.loading : sessionState === 'signed-out' ? t.signIn : t.restore}/>
  {sessionState === 'signed-out' ? <a href={signInHref('/seller/payout-recipient', locale)}>{t.signIn}</a> :
   sessionState === 'unavailable' ? <Button type="button" onClick={() => void refreshSession().catch(() => {})}>{t.restoreRetry}</Button> : null}
 </Card></PageFrame>;
 return <PageFrame><PageHeader title={t.title} count={t.description}/><Card>
  <div dir={locale === 'ar' ? 'rtl' : 'ltr'} className="grid gap-4">
   <div role="status"><SectionState title={t[state]}/></div>
   {current?.revision && current.reference ? <p><bdi>{current.reference}</bdi></p> : null}
   <a href={`/${locale}/seller/simulated-wallet`} target="_blank" rel="noopener noreferrer">{t.inbox}</a>
   <Button type="button" disabled={busy || !!operation || !!binding} onClick={() => void load()}>{t.load}</Button>
   <form className="grid gap-4" onSubmit={event => {event.preventDefault(); void (challenge || operation ? submit() : send());}}>
    <fieldset className="grid gap-3" disabled={busy || !current || !!binding || !!operation}>
     <legend>{t.method}</legend>
     {(['whish', 'omt'] as const).map(value => <Radio key={value} name="recipient-method" value={value}
      checked={method === value} onChange={() => setMethod(value)}>{t[value]}</Radio>)}
     <Label htmlFor="recipient-reference">{t.reference}</Label>
     <Input id="recipient-reference" dir="ltr" value={reference} maxLength={74} pattern="synthetic_[a-zA-Z0-9_-]{1,64}" required
      autoComplete="off" onChange={event => setReference(event.target.value)}/>
    </fieldset>
    {challenge ? <fieldset className="grid gap-3" disabled={busy}>
     <Label htmlFor="recipient-password">{t.password}</Label>
     <Input id="recipient-password" value={password} type="password" autoComplete="current-password" maxLength={1024}
      required onChange={event => setPassword(event.target.value)}/>
     <Label htmlFor="recipient-factor">{t.factor}</Label>
     <Input id="recipient-factor" dir="ltr" value={factor} inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
      required autoComplete="off" onChange={event => setFactor(event.target.value)}/>
     <Label htmlFor="recipient-wallet">{t.wallet}</Label>
     <Input id="recipient-wallet" dir="ltr" value={wallet} inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
      required autoComplete="off" onChange={event => setWallet(event.target.value)}/>
    </fieldset> : null}
    <Button type="submit" disabled={busy || !current || (!operation && !challenge && !canRequest)}>
     {operation ? t.retry : challenge ? t.save : t.request}
    </Button>
    {binding && !operation ? <Button type="button" disabled={busy} onClick={() => {clearChallenge(); setState(current?.revision ? 'saved' : 'empty');}}>{t.edit}</Button> : null}
   </form>
  </div>
 </Card></PageFrame>;
}
