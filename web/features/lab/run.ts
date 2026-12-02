import { useSyncExternalStore } from 'react';
import { request } from '@/lib/api/client';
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

/** Starts the story from its beginning: asks the demo for a fresh set of sample people and starting
 * records, with the kit key, and keeps the answer for every tab of this browser. Nothing earlier is
 * erased. The key travels in the request body only, never in an address, and is never shown or logged.
 * Null when no key is kept, or when the demo does not yet answer with the run's records. */
export async function startStoryRun(): Promise<StoryRun | null> {
  const key = readLabKey();
  if (!key) return null;
  const answer = await request<unknown>(runs, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
  const run = storyRun(answer);
  if (!run) return null;
  try { localStorage.setItem(runName, JSON.stringify(run)); } catch { return null; }
  window.dispatchEvent(new Event(changed));
  return run;
}
