'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Card, Input, State, StatusBadge } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useSession } from '@/features/identity/session';
import { SessionPrompt } from '@/features/identity/shared';
import { GuestWall } from '@/features/pricing/shared';
import { usePageRead } from '@/lib/page-speed/read';
import { optionsFor } from '@/lib/page-speed/definition';
import { usePageReadScope } from '@/lib/page-speed/provider';
import { ApiError } from '@/lib/api/client';
import type { TwoFactorResult } from '@contracts/contracts-identity/two-factor/current';
import '../identity/rebuilt.css';
import { COPY } from './copy';
import { statusRead, submitFactor, type FactorCommand, type Status } from './transport';

export default function SecurityView() {
  const session = useSession(), locale = useLocale(), t = COPY[locale];
  return <PageFrame><PageHeader title={t.title} lead={t.lead}/><PageBody>
    {session ? <SecurityForm key={session.access_fingerprint} fingerprint={session.access_fingerprint}/> :
      <GuestWall next="/account/security" purpose="security"><Card><SessionPrompt next="/account/security"/></Card></GuestWall>}
  </PageBody></PageFrame>;
}

function SecurityForm({fingerprint}: {fingerprint: string}) {
  const locale = useLocale(), t = COPY[locale];
  const settings = statusRead(fingerprint), scope = usePageReadScope();
  const status = usePageRead(settings);
  const [password, setPassword] = useState(''), [code, setCode] = useState('');
  const [result, setResult] = useState<TwoFactorResult | null>(null);
  const [message, setMessage] = useState<keyof typeof COPY.en | null>(null);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [pending, setPending] = useState<FactorCommand | null>(null);
  const flight = useRef(false);
  // Unmount fences late results; the mounted form survives locale changes.
  const generation = useRef(0);
  useEffect(()=>()=>{ generation.current++; }, []);
  const accessDenied = status.error instanceof ApiError && [401, 403].includes(status.error.status);
  useEffect(()=>{
    if (accessDenied) generation.current++;
  }, [accessDenied]);
  if (accessDenied && !denied) {
    setResult(null); setPassword(''); setCode(''); setPending(null);
    setMessage(null); setBusy(false); setDenied(true);
  }
  const state = result?.state ?? status.data?.state;
  // A revision only moves forward, so the newest one known is the current one.
  const revision = Math.max(result?.revision ?? 0, status.data?.revision ?? 0);
  // The setup key and the recovery codes are shown once, so nothing here may clear them.
  const showingPrivate = !!(result?.secret || result?.recovery_codes);
  /** Only the public status is kept for later visits; the setup key and the codes never leave this form. */
  async function keep(answer: Status) {
    const filter = {queryKey: optionsFor(scope, settings).queryKey, exact: true};
    // A reading begun before the answer must not put the older settings back.
    await scope.client.cancelQueries(filter);
    scope.client.setQueryData<Status>(filter.queryKey, held => held && held.revision < answer.revision ? answer : held);
    void scope.client.invalidateQueries(filter);
  }
  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (denied || accessDenied || flight.current || !status.data || (!pending && (state === 'pending' || state === 'enabled'))) return;
    // A confirmation names the revision of the key on screen, so a newer setup can never answer for it.
    const setup = state === 'enrolling' && result?.secret ? result : null;
    const command = pending ?? {
      schema_version: 1, operation_id: crypto.randomUUID(), expected_revision: setup?.revision ?? revision,
      kind: setup ? 'confirm' : 'enroll',
      ...(setup ? {proof: code} : {current_password: password}),
    } satisfies FactorCommand;
    setPending(command); flight.current = true;
    const token = ++generation.current;
    setBusy(true); setMessage(null);
    try {
      const answer = await submitFactor(command, fingerprint);
      // Kept even when the page has since been left, so a later visit never names an older revision.
      if (answer.state === 'enrolling' || answer.state === 'enabled') await keep({schema_version: 1, revision: answer.revision, state: answer.state});
      if (token !== generation.current) return;
      if (answer.state === 'pending') {
        setMessage('pending');
      } else {
        setResult(answer); setPending(null); setPassword(''); setCode('');
      }
    } catch (error) {
      if (token !== generation.current) return;
      if (error instanceof ApiError && [401, 403].includes(error.status)) {
        generation.current++;
        setResult(null); setPassword(''); setCode(''); setPending(null);
        setMessage(null); setBusy(false); setDenied(true);
      } else if (error instanceof ApiError && (error.code === 'expired' || (command.kind === 'confirm' && error.code === 'stale_revision'))) {
        // The setup window has closed or the settings moved on, so the key on screen can no longer be confirmed.
        setResult(null); setPending(null); setCode('');
        setMessage(error.code === 'expired' ? 'expired' : 'stale');
        await status.refetch();
      } else if (error instanceof ApiError && [409, 422, 429].includes(error.status)) {
        if (error.status !== 429) setPending(null);
        // A conflict on a new setup means the one begun earlier has not run out yet.
        setMessage(error.status === 429 ? 'limited' : error.status === 422 ? command.kind === 'enroll' ? 'wrongPassword' : 'wrongCode' :
          command.kind === 'enroll' && error.code === 'conflict' ? 'early' : 'stale');
      } else setMessage('pending');
    } finally { flight.current = false; if (token === generation.current) setBusy(false); }
  }
  function refresh() {
    setResult(null); setMessage(null); void status.refetch();
  }
  if (denied || accessDenied) return <State kind="error" title={t.title} body={t.denied}/>;
  if (!status.data) return <State kind={status.isError ? 'error' : 'loading'} title={t.title} body={status.isError ? t.unavailable : t.loading}>
    {status.isError && <Button raised onClick={()=>void status.refetch()}>{t.retry}</Button>}
  </State>;
  return <div className="account-stack" data-page-answer>
    <Card><div className="account-stack">
      {state === 'pending' ? <><h2>{t.recovery}</h2><p>{t.pendingReset}</p></> : state === 'enabled' ? <>
        <p role="status"><StatusBadge tone="success">{t.enabled}</StatusBadge></p>
        <p>{result?.recovery_codes ? t.codes : t.enabledBody}</p>
        {result?.recovery_codes ? <>
          <ul className="grid gap-2 font-mono break-all">{result.recovery_codes.map(value=><li key={value}><bdi dir="ltr">{value}</bdi></li>)}</ul>
          <div className="account-actions"><Button raised onClick={()=>setResult({...result, recovery_codes: undefined})}>{t.done}</Button></div>
        </> : null}
      </> : <>
        <h2>{t.empty}</h2>
        {message && <p className="account-feedback" role="alert">{t[message]}</p>}
        {state === 'enrolling' && !result?.secret && !pending && message !== 'expired' && message !== 'early' && <p>{t.resume}</p>}
        <form className="account-form" onSubmit={event=>void send(event)} aria-busy={busy}>
          {result?.secret ? <><p>{t.enrolling}</p><Input label={t.secret} value={result.secret} readOnly dir="ltr"/>
            <Input label={t.confirmCode} value={code} onValueChange={setCode} inputMode="numeric" autoComplete="one-time-code" required disabled={busy || !!pending}/></> :
            <Input label={t.password} value={password} onValueChange={setPassword} type="password" autoComplete="current-password" required disabled={busy || !!pending}/>}
          <div className="account-actions"><Button raised type="submit" busy={busy}>{pending ? t.retry : result?.secret ? t.confirm : t.enroll}</Button></div>
        </form>
      </>}
      {!showingPrivate && <div className="account-actions"><Button raised variant="outline" disabled={busy || !!pending} onClick={refresh}>{t.refresh}</Button></div>}
    </div></Card>
    {state === 'enabled' && <Card><div className="account-stack"><h2>{t.recovery}</h2><p>{t.recoveryBody}</p><p>{t.supportUnavailable}</p></div></Card>}
  </div>;
}
