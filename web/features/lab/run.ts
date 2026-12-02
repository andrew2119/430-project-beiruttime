import { useSyncExternalStore } from 'react';
import { ApiError, request } from '@/lib/api/client';
import type { RunSet } from '@/features/identity/sample-accounts';
import { readLabKey } from './key';

const runs = '/api/web/v1/identity/v1/demo-entry/runs';
const runName = 'bt-lab-run';
const changed = 'bt:lab-run';

/** The records one story run owns, so a run's steps open its own watches and never another's. */
export type RunIds = {
  auctionWatch: string;
  buyNowWatch: string;
  offerWatch: string;
  rivalWatch: string;
  staffBusiness: string;
};
export type StoryRun = { set: RunSet; ids: RunIds };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const idKeys: (keyof RunIds)[] = ['auctionWatch', 'buyNowWatch', 'offerWatch', 'rivalWatch', 'staffBusiness'];
/** A run only in the right shape: a run set and every id a lowercase uuid. Anything else is no run. */
export function storyRun(value: unknown): StoryRun | null {
  const run = value as { set?: unknown; ids?: Record<string, unknown> } | null;
  if (!run || typeof run.set !== 'string' || !/^run-[0-9a-f]{8}$/.test(run.set) || !run.ids) return null;
  if (!idKeys.every(name => typeof run.ids![name] === 'string' && uuid.test(run.ids![name] as string))) return null;
  return { set: run.set as RunSet, ids: Object.fromEntries(idKeys.map(name => [name, run.ids![name]])) as RunIds };
}

let seen: { raw: string | null; run: StoryRun | null } = { raw: null, run: null };
/** The kept run as stored right now, for a click handler. */
export function readStoryRun(): StoryRun | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(runName); } catch { /* No storage: no run is kept. */ }
  if (raw !== seen.raw) {
    let run: StoryRun | null = null;
    try { run = raw ? storyRun(JSON.parse(raw)) : null; } catch { run = null; }
    seen = { raw, run };
  }
  return seen.run;
}
function subscribe(notify: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === null || event.key === runName) notify(); };
  window.addEventListener('storage', storage);
  window.addEventListener(changed, notify);
  return () => { window.removeEventListener('storage', storage); window.removeEventListener(changed, notify); };
}
/** The kept run, for a view: null on the server. */
export function useStoryRun(): StoryRun | null {
  return useSyncExternalStore(subscribe, readStoryRun, () => null);
}
/** Goes back to the shared demo set. */
export function forgetStoryRun(): void {
  try { localStorage.removeItem(runName); } catch { /* Nothing was kept. */ }
  window.dispatchEvent(new Event(changed));
}

const sessions = '/api/web/v1/identity/v1/demo-entry/sessions';
const setupPath = (set: string, business: string) => `/api/web/v1/catalog/v1/demo-runs/${set}/watches?organization_id=${business}`;
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
/** How long one setup call may take (it makes four listings with photos), and how often a call that found
 * the setup still going is repeated. */
export const setupDeadlineMs = 60000;
export const setupTries = 8;

/** Starts the story from its beginning: asks the demo for a fresh set of sample people and a business, signs
 * in that run's own staff, and has the demo make the run's four sample watches, with the kit key. Keeps the
 * answer for every tab of this browser. Nothing earlier is erased. The key travels in request bodies only,
 * never in an address, and is never shown or logged. The staff sign-in is used for the one setup call and
 * dropped; it is not this tab's own sign-in. Throws the server's own error (a 429 for too many runs, a 409 or
 * 503 that did not clear). Null when no key is kept, or when the demo does not yet answer with the run's
 * records; nothing is kept then, and the next press makes a fresh run. */
export async function startStoryRun(): Promise<StoryRun | null> {
  const key = readLabKey();
  if (!key) return null;
  const json = { 'Content-Type': 'application/json' };
  const started = await request<{ set?: unknown; business?: unknown }>(runs, { method: 'POST', headers: json, body: JSON.stringify({ key }) });
  const { set, business } = started;
  if (typeof set !== 'string' || !/^run-[0-9a-f]{8}$/.test(set) || typeof business !== 'string' || !uuid.test(business)) return null;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const slot = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const staff = await request<{ access_token?: string }>(sessions, {
    method: 'POST', headers: { ...json, 'X-BT-Session-Slot': slot }, body: JSON.stringify({ set, role: 'staff', key }),
  });
  if (!staff.access_token) return null;
  let watches: unknown = null;
  for (let attempt = 1; ; attempt++) {
    try {
      watches = await request<unknown>(setupPath(set, business), {
        method: 'POST', headers: { Authorization: `Bearer ${staff.access_token}` }, deadlineMs: setupDeadlineMs,
      });
      break;
    } catch (error) {
      // Setup still going, or a service a moment away: ask again, the call is safe to repeat.
      const again = error instanceof ApiError && (error.status === 409 || error.status === 503);
      if (!again || attempt >= setupTries) throw error;
      await pause(2000);
    }
  }
  const run = storyRun({ set, ids: { ...(watches as object), staffBusiness: business } });
  if (!run) return null;
  try { localStorage.setItem(runName, JSON.stringify(run)); } catch { return null; }
  window.dispatchEvent(new Event(changed));
  return run;
}
