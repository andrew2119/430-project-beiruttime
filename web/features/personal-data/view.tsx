'use client';
import Link from 'next/link';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button, Card, Input, State, StatusBadge, formatDateTime } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { useSession } from '@/features/identity/session';
import { SessionPrompt } from '@/features/identity/shared';
import { GuestWall } from '@/features/pricing/shared';
import { usePageRead } from '@/lib/page-speed/read';
import { optionsFor } from '@/lib/page-speed/definition';
import { usePageReadScope } from '@/lib/page-speed/provider';
import { ApiError } from '@/lib/api/client';
import '../identity/rebuilt.css';
import { COPY } from './copy';
import { openRecords, type RecordKind } from './obligations';
import { changeDeletion, deletionRead, identityExport, recordsRead } from './transport';

const textLink = 'font-semibold text-primary-ink underline underline-offset-4';

type Kind = RecordKind | 'requests';
/** The lists in the account part of the file, each of which may stop at its newest records. */
const ACCOUNT_LISTS = ['sessions', 'seller_evidence', 'business_memberships', 'access', 'security_history'] as const;
type Listed = Kind | typeof ACCOUNT_LISTS[number];
type Failure = 'wrongPassword' | 'limited' | 'failed';
const failure = (error: unknown): Failure => error instanceof ApiError && error.status === 422 && error.code === 'invalid_password' ? 'wrongPassword' :
  error instanceof ApiError && error.status === 429 ? 'limited' : 'failed';

export default function PersonalDataView() {
  const session = useSession(), locale = useLocale(), t = COPY[locale];
  return <PageFrame><PageHeader title={t.title} lead={t.lead}/><PageBody>
    {session?.account ? <MemberData key={session.access_fingerprint} fingerprint={session.access_fingerprint} accountId={session.account.id}/> :
      <GuestWall next="/account/data" purpose="data"><Card><SessionPrompt next="/account/data"/></Card></GuestWall>}
  </PageBody></PageFrame>;
}

function MemberData({fingerprint, accountId}: {fingerprint: string; accountId: string}) {
  return <div className="account-stack" data-page-answer>
    <Download fingerprint={fingerprint}/>
    <Stays fingerprint={fingerprint} accountId={accountId}/>
    <Deletion fingerprint={fingerprint}/>
  </div>;
}

/** A password and one button. The password leaves the field once it has been accepted. */
function Confirm({label, action, run}: {label: string; action: string; run: (password: string) => Promise<void>}) {
  const locale = useLocale(), t = COPY[locale];
  const [password, setPassword] = useState(''), [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setProblem(null);
    try { await run(password); setPassword(''); }
    catch (error) { setProblem(failure(error)); }
    finally { setBusy(false); }
  }
  return <form className="account-form" onSubmit={event => void submit(event)} aria-busy={busy}>
    <Input label={label} value={password} onValueChange={setPassword} type="password" autoComplete="current-password" required disabled={busy}/>
    {problem && <p className="account-feedback" role="alert">{t[problem]}</p>}
    <div className="account-actions"><Button raised type="submit" busy={busy}>{action}</Button></div>
  </form>;
}

function Section({id, title, children}: {id: string; title: string; children: ReactNode}) {
  return <section aria-labelledby={id}><Card><div className="account-stack"><h2 id={id} className="bt-heading">{title}</h2>{children}</div></Card></section>;
}

function Kinds({lead, kinds}: {lead: string; kinds: Listed[]}) {
  const locale = useLocale(), t = COPY[locale];
  return <p className="bt-text">{lead} {kinds.map(kind => t[kind]).join(locale === 'ar' ? '، ' : ', ')}</p>;
}

function Download({fingerprint}: {fingerprint: string}) {
  const locale = useLocale(), t = COPY[locale];
  const records = usePageRead(recordsRead(fingerprint));
  const [done, setDone] = useState<{missing: Kind[]; cut: Listed[]} | null>(null);
  async function run(password: string) {
    setDone(null);
    const identity = await identityExport(password, fingerprint);
    // Read again for the file, so it never carries an older answer.
    const {data, error} = await records.refetch();
    if (!data || error) throw error ?? new Error('unavailable');
    save({schema_version: 1, identity, orders: data.orders, offers: data.offers, bids: data.bids, brand_requests: data.requests});
    const kinds = ['orders', 'offers', 'bids', 'requests'] as const;
    setDone({
      missing: kinds.filter(kind => !data[kind].read),
      cut: [...ACCOUNT_LISTS.filter(name => (identity[name] as {truncated?: boolean} | undefined)?.truncated),
        ...kinds.filter(kind => { const list = data[kind]; return list.read && list.more; })],
    });
  }
  return <Section id="data-download" title={t.downloadTitle}>
    <p className="bt-text">{t.downloadBody}</p>
    <Confirm label={t.downloadPassword} action={t.download} run={run}/>
    {done && <div className="account-feedback" role="status"><p>{t.downloaded}</p>
      {done.missing.length > 0 && <Kinds lead={t.missing} kinds={done.missing}/>}
      {done.cut.length > 0 && <Kinds lead={t.cut} kinds={done.cut}/>}</div>}
  </Section>;
}

function save(document_: object) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(document_, null, 2)], {type: 'application/json'}));
  const link = document.createElement('a');
  link.href = url; link.download = 'beirut-time-my-data.json';
  document.body.append(link); link.click(); link.remove();
  // The browser reads the address after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function Stays({fingerprint, accountId}: {fingerprint: string; accountId: string}) {
  const locale = useLocale(), t = COPY[locale];
  const records = usePageRead(recordsRead(fingerprint));
  const found = records.data ? openRecords(records.data, accountId) : null;
  return <Section id="data-stays" title={t.stayTitle}>
    <p className="bt-text">{t.stayBody}</p>
    {!found ? <p className="bt-text" role="status">{records.isError ? t.failed : t.checking}</p> : <>
      {found.held.length > 0 && <ul className="grid gap-2">{found.held.map(item => <li key={item.key} className="bt-text">
        {t[item.state]} <Link className={textLink} href={`/${locale}${item.href}`}>{t.view}</Link></li>)}</ul>}
      {/* Nothing is called clear unless every list was read in full. */}
      {!found.held.length && !found.unread.length && !found.partial.length && <p className="bt-text" role="status">{t.nothingOpen}</p>}
      {found.unread.length > 0 && <Kinds lead={t.unread} kinds={found.unread}/>}
      {found.partial.length > 0 && <Kinds lead={t.partial} kinds={found.partial}/>}
    </>}
    {(records.isError || !!found?.unread.length) && <div className="account-actions"><Button raised variant="outline" onClick={() => void records.refetch()}>{t.again}</Button></div>}
    <ul className="grid gap-2"><li className="bt-text">{t.disputeRule}</li><li className="bt-text">{t.custodyRule}</li></ul>
  </Section>;
}

/** The latest deletion change from each signed-in page cache, kept across visits to this page. */
const latestChange = new WeakMap<object, Promise<unknown>>();

function Deletion({fingerprint}: {fingerprint: string}) {
  const locale = useLocale(), t = COPY[locale];
  const read = deletionRead(fingerprint), scope = usePageReadScope();
  const status = usePageRead(read);
  const state = status.data;
  const requested = state?.state === 'requested';
  const [before, after] = t.requestedOn.split('{date}');
  return <Section id="data-deletion" title={t.deleteTitle}>
    <p className="bt-text">{t.deleteBody}</p>
    {!state ? <State kind={status.isError ? 'error' : 'loading'} title={t.deleteTitle} body={status.isError ? t.unavailable : t.loading}>
      {status.isError && <Button raised onClick={() => void status.refetch()}>{t.retry}</Button>}
    </State> : <>
      {requested && state.requested_at && <div className="grid gap-2" role="status"><p><StatusBadge tone="warning">{t.requested}</StatusBadge></p>
        <p className="bt-text">{before}<time dateTime={state.requested_at}>{formatDateTime(state.requested_at, locale)}</time>{after}</p></div>}
      <Confirm key={state.state} label={t.deletePassword} action={requested ? t.withdraw : t.ask}
        run={password => {
          const action = requested ? 'withdraw' : 'request';
          async function change() {
            const answer = await changeDeletion({action, password}, fingerprint);
            const filter = {queryKey: optionsFor(scope, read).queryKey, exact: true};
            // A reading begun before the change must not replace its answer; the next one may.
            await scope.client.cancelQueries(filter);
            scope.client.setQueryData(filter.queryKey, answer);
            void scope.client.invalidateQueries(filter);
          }
          // Each change is sent after the one before it has answered, so an older answer never lands on a newer one.
          const turn = (latestChange.get(scope) ?? Promise.resolve()).then(change, change);
          latestChange.set(scope, turn);
          return turn;
        }}/>
    </>}
  </Section>;
}
