'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Card, State } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { ApiError } from '@/lib/api/client';
import { keepLabKey, readLabKey, useLabKey } from '@/features/lab/key';
import { goToSeat } from '@/features/lab/seats';
import { backupRoles, dropSampleKey, heldSampleKit, heldSampleTab, holdSampleKit, holdSampleTab, primaryRoles, sampleFragment, sampleTab, type SampleRole, type SampleSet } from './sample-accounts';
import { enterSampleSession, openSessionSlot } from './session';
import { ErrorNotice, useIdentityCopy } from './shared';
import './rebuilt.css';

type Entry = { mode: 'kit'; set: SampleSet | null; key: string | null }
  | { mode: 'tab'; set: SampleSet; role: SampleRole; key: string | null; next: string | null; slot: Promise<string> };
type TabEntry = Extract<Entry, { mode: 'tab' }>;
type Outcome = { notice: Notice | null; error: unknown; reload: boolean };

/** The sample tab this page load opened, until it has signed in. The site draws the whole page
 * again once the sign-in arrives; that drawing finds no link in the address, so it takes this tab
 * back instead of reading what the tab holds. Without it the second drawing would open a new slot,
 * signing the first sign-in out, sign in again and send the tab to its role's start page instead
 * of the page it was opened for. A new link starts over, and a reload starts with nothing here. */
let opened: TabEntry | null = null;
/** Each sample tab's one sign-in: what to show when it fails, or null once it signed in or had no key. */
const signIns = new WeakMap<TabEntry, Promise<Outcome | null>>();

/** The demo kit page (`/sample-tabs#set=<set>`, optionally with `&k=<key>`) and each sample
 * tab it opens (`/sample-tabs#set=<set>&role=<role>`, optionally with `&next=<path>`, the page
 * it opens after signing in in place of its role's start page). Ordinary tabs and other pages never
 * get a slot. The kit names no set by default, so it never opens an account by accident.
 * A reloaded sample tab that has not signed in yet tries again with what it holds. */
export default function SampleTabsView() {
  const { t } = useIdentityCopy();
  const [entry, setEntry] = useState<Entry | null>(null);
  const read = useRef(false);
  // Runs before any passive effect, so a fresh sample tab holds its slot before the
  // shell first restores a sign-in. The fragment is stripped from the address bar.
  useLayoutEffect(() => {
    if (read.current) return;
    read.current = true;
    // Drawn again with no link in the address, the page takes back the tab this load opened.
    const drawn = !window.location.hash && opened ? opened : readEntry();
    opened = drawn.mode === 'tab' ? drawn : null;
    setEntry(drawn);
  }, []);
  const title = entry?.mode === 'tab' ? t[`sample_${entry.role}`] : t.sampleTitle;
  return <PageFrame><PageHeader lead={t.sampleEyebrow} title={title} count={t.sampleOnly}/>
    <PageBody>{entry === null ? <State kind="loading" title={t.sampleTitle} body={t.working}/>
      : entry.mode === 'kit' ? <SampleKit set={entry.set} demoKey={entry.key}/>
      : <SampleTab tab={entry}/>}</PageBody>
  </PageFrame>;
}

/** What the address and this tab's own storage name: a sample tab, or the kit. The link is
 * stripped from the address bar once read. */
function readEntry(): Entry {
  const bare = !window.location.hash;
  const { set, role, key, next } = sampleFragment(window.location.hash);
  if (!bare) window.history.replaceState(null, '', window.location.pathname);
  if (set && role) holdSampleTab(set, role, key);
  // Any demo link with the kit key (the kit link or a role link from it) gives the key to the
  // Lab, so every step button works even in a browser that never opened the kit link.
  if (key) keepLabKey(key);
  // The kit link's set is noted too, so the page drawn again once a sign-in is restored keeps it.
  if (set && !role) holdSampleKit(set);
  // A reload finds no fragment: a tab still holding its key has not signed in, so it tries again.
  const held = bare ? heldSampleTab() : null;
  const tab = set && role ? { set, role, key, next } : held?.key ? { ...held, next: null } : null;
  // Drawn again with no link in the address, the kit shows the set its link named in this tab.
  return tab ? { mode: 'tab', ...tab, slot: openSessionSlot() } : { mode: 'kit', set: set ?? (bare ? heldSampleKit() : null), key };
}

function SampleKit({ set, demoKey: linked }: { set: SampleSet | null; demoKey: string | null }) {
  const { locale, t } = useIdentityCopy();
  // A reload finds no fragment: the key the link handed over is still kept in this browser.
  const kept = useLabKey();
  const demoKey = linked ?? kept;
  if (set === null) return <div className="account-stack" data-sample-kit="">
    <p>{t.sampleIntro}</p><p role="status">{t.sampleNoSet}</p>
  </div>;
  const card = (role: SampleRole) => {
    const { email, site, start } = sampleTab(set, role);
    // A role the sample list does not name for this set gets no link, and a kit without
    // the key opens no tabs: a tab signs in only with the key. The Operator card shows no
    // address: Identity alone knows which account the site's operator link opens.
    // The address with the key is built only at the click, so no link on the page carries it,
    // and a person whose tab is already open gets that tab again rather than a second sign-in.
    const open = demoKey && <span data-sample-open={role}><Button raised onClick={() => void goToSeat(locale, { set, role }, start, linked ?? readLabKey())}>
      {t.sampleOpen}
    </Button></span>;
    return <Card key={role}><h2>{t[`sample_${role}`]}</h2>
      {site ? <><p>{t.sampleOperatorAccount}</p>{open}</>
        : email === null ? <p role="status">{t.sample_account_unavailable}</p> : <><p><bdi>{email}</bdi></p>{open}</>}</Card>;
  };
  return <div className="account-stack" data-sample-kit={set}>
    <p>{t.sampleIntro}</p><p>{t[set === 'demo' ? 'sampleSetDemo' : 'sampleSetClickTest']}</p>
    <p role="status">{demoKey ? t.sampleKeyHeld : t.sampleNoKey}</p>
    <div className="account-grid">{primaryRoles.map(card)}</div>
    <h2>{t.sampleBackups}</h2><div className="account-grid">{backupRoles.map(card)}</div>
  </div>;
}

function SampleTab({ tab }: { tab: TabEntry }) {
  const { set, role, key: demoKey, next } = tab;
  const { locale, t } = useIdentityCopy();
  const router = useRouter();
  const { email, site, start: page } = sampleTab(set, role);
  const reachable = site || email !== null;
  const [entering, setEntering] = useState(Boolean(demoKey && reachable));
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(false);
  const start = `/${locale}${next ?? page}`;
  useEffect(() => {
    let shown = true;
    void signInOnce(tab, reachable, () => router.replace(start)).then(outcome => {
      if (!shown || !outcome) return;
      setNotice(outcome.notice);
      setError(outcome.error);
      setReload(outcome.reload);
      setEntering(false);
    });
    return () => { shown = false; };
  }, [reachable, router, start, tab]);
  if (entering) return <State kind="loading" title={t.sampleEntering} body={t.sampleEnteringBody}/>;
  return <Card><SampleStatus set={set} role={role}>
    {notice ? <p role="status">{t[notice]}</p> : !demoKey && <p role="status">{t.sampleTabNoKey}</p>}
    <ErrorNotice error={error}/>
    {reload && <p role="status">{t.sampleReload}</p>}
  </SampleStatus></Card>;
}

/** Signs one sample tab in, once: a page drawn again for the same tab waits for the same sign-in. */
function signInOnce(tab: TabEntry, reachable: boolean, go: () => void) {
  let run = signIns.get(tab);
  if (!run) {
    run = signIn(tab, reachable, go);
    signIns.set(tab, run);
  }
  return run;
}

async function signIn(tab: TabEntry, reachable: boolean, go: () => void): Promise<Outcome | null> {
  const { set, role, key: demoKey, slot } = tab;
  try {
    await slot;
    if (!demoKey || !reachable) return null;
    await enterSampleSession(set, role, demoKey);
    dropSampleKey();
    if (opened === tab) opened = null;
    go();
    return null;
  } catch (failure) {
    // The switch off answers 404. There is no password to fall back to: the seed
    // gives no sample account a usable one, and Identity refuses typed sign-in here.
    // A key Identity calls not valid is forgotten; any other key stays in this tab's
    // own storage, so reloading the tab tries again without the kit. A temporary failure
    // that outlasted the quiet retries is no error to show: the tab just says to reload.
    // An account that is not ready (the seed has not run, or the site names no operator
    // account) is a plain status too, and the tab keeps its key so a reload tries again.
    if (failure instanceof ApiError && failure.code === 'demo_entry_refused') dropSampleKey();
    if (failure instanceof ApiError && failure.status === 404) return { notice: 'sampleSwitchOff', error: null, reload: false };
    if (failure instanceof ApiError && failure.status === 409 && isNotReady(failure.code)) return { notice: failure.code, error: null, reload: false };
    const again = heldSampleTab()?.key === demoKey;
    const temporary = !(failure instanceof ApiError) || failure.status === 503;
    return { notice: null, error: again && temporary ? null : failure, reload: again };
  }
}

type Notice = 'sampleSwitchOff' | 'sample_account_unavailable' | 'operator_link_unavailable';
function isNotReady(code: string): code is 'sample_account_unavailable' | 'operator_link_unavailable' {
  return code === 'sample_account_unavailable' || code === 'operator_link_unavailable';
}

/** What a sample tab shows when it is not signed in: its account and one plain status line.
 * The Operator tab names no address, only that it is the site's own operator account. */
function SampleStatus({ set, role, signedOut = false, children }: { set: SampleSet; role: SampleRole; signedOut?: boolean; children: React.ReactNode }) {
  const { t } = useIdentityCopy();
  const { email, site } = sampleTab(set, role);
  const marker = signedOut ? { 'data-sample-signed-out': role } : { 'data-sample-tab': role };
  return <div className="account-stack" {...marker} data-sample-set={set}>
    {site ? <><p>{t.sampleOperatorAccount}</p>{children}</>
      : email === null ? <p role="status">{t.sample_account_unavailable}</p> : <><p><bdi>{email}</bdi></p>{children}</>}
  </div>;
}

/** A signed-out sample tab's status, shown on the account page instead of the password form:
 * a sample tab signs in only from its link, and Identity refuses a typed sign-in there. */
export function SampleTabSignedOut({ set, role }: { set: SampleSet; role: SampleRole }) {
  const { t } = useIdentityCopy();
  return <SampleStatus set={set} role={role} signedOut><p role="status">{t.sampleSignedOut}</p></SampleStatus>;
}
