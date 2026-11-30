import { useSyncExternalStore } from 'react';
import type { Deal } from '@/features/live-deals/tracking';
import type { LabAction } from './signal';
import { guest, type LabStep, type SampleSeat } from './types';

/** Tour progress lives in this browser's local storage, so every sample tab of one browser
 * shares it: a tick in the seller's tab shows in the buyer's tab through the storage event.
 * It holds step ids only, never a person, a record or a key. */
const progressName = 'bt-lab-progress';
/** Same-tab writes do not fire the storage event, so the store sends its own. */
const changed = 'bt:lab-progress';

export type Progress = { done: readonly string[]; hidden: boolean };
const blank: Progress = { done: [], hidden: false };

function parse(raw: string | null): Progress {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<Progress> | null;
    if (!value || typeof value !== 'object') return blank;
    const done = Array.isArray(value.done) ? value.done.filter((id): id is string => typeof id === 'string') : [];
    return { done, hidden: value.hidden === true };
  } catch {
    return blank;
  }
}

let cachedRaw: string | null | undefined;
let cached: Progress = blank;
function read(): Progress {
  let raw: string | null = null;
  try { raw = localStorage.getItem(progressName); } catch { /* No storage: the tour starts afresh in each tab. */ }
  if (raw !== cachedRaw) { cachedRaw = raw; cached = parse(raw); }
  return cached;
}
function write(next: Progress) {
  try { localStorage.setItem(progressName, JSON.stringify(next)); } catch { /* No storage: nothing to share. */ }
  window.dispatchEvent(new Event(changed));
}
function subscribe(notify: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === null || event.key === progressName) notify(); };
  window.addEventListener('storage', storage);
  window.addEventListener(changed, notify);
  return () => { window.removeEventListener('storage', storage); window.removeEventListener(changed, notify); };
}

/** The shared progress as stored right now, for event handlers that run between renders. */
export function readProgress(): Progress {
  return read();
}

/** The shared progress, for a view: blank on the server. */
export function useProgress(): Progress {
  return useSyncExternalStore(subscribe, read, () => blank);
}

/** The step to do now: the first one not done, or null once every step is done. */
export function currentStep(steps: readonly LabStep[], progress: Progress): LabStep | null {
  return steps.find(step => !progress.done.includes(step.id)) ?? null;
}

/** Ticks one step done. Steps tick in order, so only the current step can tick. */
export function tick(steps: readonly LabStep[], id: string) {
  const progress = read();
  if (currentStep(steps, progress)?.id !== id) return;
  write({ ...progress, done: [...progress.done, id] });
}

/** Starts the tour again from step one, with the panel open. */
export function restart() {
  write(blank);
}

/** Opens or closes the "How to try it" panel in every tab. */
export function setHidden(hidden: boolean) {
  write({ ...read(), hidden });
}

/** The page path without its locale prefix: `/ar/offers/7` reads `/offers/7`. */
export function barePath(pathname: string): string {
  const bare = pathname.replace(/^\/(en|ar)(?=\/|$)/, '');
  return bare === '' ? '/' : bare;
}

/** Whether this tab may tick a step: a sample tab ticks only the steps of its own person,
 * and an ordinary tab (the presenter's) ticks any. A step with no sign-in ticks in any tab. */
export function seatFits(step: LabStep, held: SampleSeat | null): boolean {
  const want = step.sample;
  return held === null || want === guest || (held.set === want.set && held.role === want.role);
}

/** Whether reaching this page does the step. */
export function routeDoes(step: LabStep, path: string): boolean {
  if (step.done.kind !== 'route') return false;
  const want = step.done.path;
  return step.done.prefix ? path === want || path.startsWith(want.endsWith('/') ? want : `${want}/`) : path === want;
}

/** Whether a pop-up of this kind does the step. */
export function popupDoes(step: LabStep, kind: Deal['kind']): boolean {
  return step.done.kind === 'popup' && step.done.deal === kind;
}

/** Whether the site confirming this action does the step. */
export function actionDoes(step: LabStep, action: LabAction): boolean {
  return step.done.kind === 'action' && step.done.action === action;
}
