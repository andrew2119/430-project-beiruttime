import { useSyncExternalStore } from 'react';
import sampleList from '@contracts/contracts-identity/accounts/sample-accounts.v1.json';

/** Each sample role's start page. */
const starts = {
  buyer: '/watches',
  seller: '/seller/verification',
  staff: '/business',
  operator: '/operations/dashboard',
  rival: '/watches',
  approver: '/business/customizations',
  'brand-staff': '/services',
} as const;
export type SampleRole = keyof typeof starts;
/** The demo seed's two sample sets: `demo` for the class, `click-test` for rehearsals. */
export const sampleSets = ['demo', 'click-test'] as const;
/** A fresh story run's set: `run-` and eight hex digits, made by `startStoryRun` (features/lab/run.ts). */
export type RunSet = `run-${string}`;
export type SampleSet = typeof sampleSets[number] | RunSet;
const runPattern = /^run-[0-9a-f]{8}$/;
type Listed = { set: string; role: string; email: string; account_id: string };
const listed = new Map((sampleList.accounts as Listed[]).map(entry => [`${entry.set}:${entry.role}`, entry.email]));
/** The account one set's tab holds for a role. A sample role holds its account from the one
 * sample list that Identity also enforces (packages/contracts-identity/accounts/sample-accounts.v1.json);
 * every listed account is a demo seed account, and a role the list does not name has no address
 * and no link. The Operator tab is the site's own operator account, which Identity alone names
 * from its settings, so the page never knows its address: `site` is true and `email` is null. */
export function sampleTab(set: SampleSet, role: SampleRole): { email: string | null; site: boolean; start: string } {
  if (role === 'operator') return { email: null, site: true, start: starts[role] };
  if (runPattern.test(set)) return { email: ['buyer', 'seller', 'rival', 'staff'].includes(role) ? `${role}.${set}@example.test` : null, site: false, start: starts[role] };
  return { email: listed.get(`${set}:${role}`) ?? null, site: false, start: starts[role] };
}
/** The four demo tabs in storyline order, then the backup. */
export const primaryRoles = ['buyer', 'seller', 'staff', 'operator'] as const satisfies readonly SampleRole[];
export const backupRoles = ['rival'] as const satisfies readonly SampleRole[];
/** The made-up shop staff a sample tab may hold, listed for the demo set only: the brand approver and the brand assessor, whom the Lab's
 * brand steps sign in as, because a run's shop staff are not members of the brand. The kit shows their cards under the backups, for the demo set only. */
export const staffRoles = ['approver', 'brand-staff'] as const satisfies readonly SampleRole[];
/** The cards under the kit's Backups heading: the rival bidder, and for the demo set the brand approver and assessor the Lab's brand steps open. */
export const backupCards = (set: SampleSet): readonly SampleRole[] => [...backupRoles, ...(set === 'demo' ? staffRoles : [])];
const keyPattern = /^[A-Za-z0-9_-]{32,200}$/;

export function sampleRole(value: string | null | undefined): SampleRole | null {
  return value && Object.hasOwn(starts, value) ? value as SampleRole : null;
}
export function sampleSet(value: string | null | undefined): SampleSet | null {
  if (value && runPattern.test(value)) return value as RunSet;
  return sampleSets.find(set => set === value) ?? null;
}
/** A page on this site for a sample tab to open after it signs in, written without the locale:
 * one leading slash and then an ordinary path. Anything that could leave the site (a scheme,
 * `//host`, a backslash) or carry odd characters is refused. */
export function samplePagePath(value: string | null | undefined): string | null {
  return value && /^\/(?!\/)[A-Za-z0-9\-._~!$&'()*+,;=:@%/?]*$/.test(value) ? value : null;
}
/** Reads `#set=<set>&role=<role>&k=<key>&next=<path>`. The fragment never reaches the server; the caller strips it. */
export function sampleFragment(hash: string): { set: SampleSet | null; role: SampleRole | null; key: string | null; next: string | null } {
  const values = new URLSearchParams(hash.replace(/^#/, ''));
  const key = values.get('k');
  return { set: sampleSet(values.get('set')), role: sampleRole(values.get('role')), key: key && keyPattern.test(key) ? key : null, next: samplePagePath(values.get('next')) };
}
/** Whether a key has the shape Identity hands out; it says nothing of whether Identity accepts it. */
export function sampleKeyShape(value: string | null | undefined): value is string {
  return Boolean(value && keyPattern.test(value));
}
/** One sample tab's address. The key, when the kit holds one, travels only in the fragment, and
 * so does the page the tab opens after it signs in in place of its role's start page. */
export function sampleTabHref(locale: 'en' | 'ar', set: SampleSet, role: SampleRole, key: string | null, next?: string | null) {
  const values = new URLSearchParams({ set, role });
  if (key) values.set('k', key);
  const page = samplePagePath(next);
  if (page) values.set('next', page);
  return `/${locale}/sample-tabs#${values}`;
}

// A sample tab notes its set and role in its own session storage, so it still shows its
// own status after a sign-out. Neither is a credential. Its key waits there too, only
// until the tab signs in, so reloading a tab that could not sign in tries again on its own.
// Session storage belongs to this one tab and ends when it closes: the kit opens each tab
// with noopener, so no other tab gets a copy (only the browser's own Duplicate tab copies it).
const heldName = 'bt-sample-tab';
const heldKeyName = 'bt-sample-entry-key';
export type HeldSampleTab = { set: SampleSet; role: SampleRole; key: string | null };
function readHeld(raw: string | null): HeldSampleTab | null {
  const [set, role, extra] = (raw ?? '').split(':');
  const held = { set: sampleSet(set), role: sampleRole(role) };
  if (!held.set || !held.role || extra !== undefined) return null;
  let key: string | null = null;
  try { key = sessionStorage.getItem(heldKeyName); } catch { /* No storage: nothing is held. */ }
  return { set: held.set, role: held.role, key: key && keyPattern.test(key) ? key : null };
}
function heldValue() {
  try { return sessionStorage.getItem(heldName); } catch { return null; }
}
/** The sample tab this tab holds, with its key while it has not signed in yet. */
export function heldSampleTab(): HeldSampleTab | null {
  return readHeld(heldValue());
}
/** Notes that this tab is the sample tab for one set and role, with its key if it has one. */
export function holdSampleTab(set: SampleSet, role: SampleRole, key: string | null) {
  try {
    sessionStorage.setItem(heldName, `${set}:${role}`);
    if (key && keyPattern.test(key)) sessionStorage.setItem(heldKeyName, key);
    else sessionStorage.removeItem(heldKeyName);
  } catch { /* No storage: the tab cannot hold its slot either, so openSessionSlot fails and it cannot sign in. */ }
}
/** Forgets that this tab is a sample tab, with any key it still held: the tab goes on as an
 * ordinary one and no longer answers for that person. */
export function releaseSampleTab() {
  try { sessionStorage.removeItem(heldName); sessionStorage.removeItem(heldKeyName); } catch { /* Nothing was held. */ }
}
// The kit page notes the set its link named the same way, so drawing the page again (the site does
// once a sign-in is restored, after the link has left the address bar) or reloading it keeps the
// set. A set is not a credential and opens nothing by itself.
const kitName = 'bt-sample-kit';
/** Notes the set the kit link named in this tab. */
export function holdSampleKit(set: SampleSet) {
  try { sessionStorage.setItem(kitName, set); } catch { /* No storage: a redraw shows the kit without its set. */ }
}
/** The set this tab's kit link named, if it opened one. */
export function heldSampleKit(): SampleSet | null {
  try { return sampleSet(sessionStorage.getItem(kitName)); } catch { return null; }
}
/** Forgets this tab's key: once it has signed in, or once Identity says the key is not valid. */
export function dropSampleKey() {
  try { sessionStorage.removeItem(heldKeyName); } catch { /* Nothing was held. */ }
}
const unchanging = () => () => undefined;
/** The sample tab this tab holds, for a view: null on the server and in every ordinary tab. */
export function useHeldSampleTab(): HeldSampleTab | null {
  return readHeld(useSyncExternalStore(unchanging, heldValue, () => null));
}
