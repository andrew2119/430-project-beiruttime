import { useSyncExternalStore } from 'react';
import type { LabStep } from './types';

/** Presenting mode is the presenter's own view of the tour: any step, in any order, shown as a
 * picture of its screen. It keeps its own state under its own storage key and never touches the
 * real tour progress, and nothing in it is sent to the server. */
const presentingName = 'bt-lab-presenting';
const changed = 'bt:lab-presenting';

export type Presenting = { on: boolean; at: number };
const blank: Presenting = { on: false, at: 0 };

function parse(raw: string | null): Presenting {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<Presenting> | null;
    if (!value || typeof value !== 'object') return blank;
    const at = typeof value.at === 'number' && Number.isInteger(value.at) && value.at >= 0 ? value.at : 0;
    return { on: value.on === true, at };
  } catch {
    return blank;
  }
}

let cachedRaw: string | null | undefined;
let cached: Presenting = blank;
function read(): Presenting {
  let raw: string | null = null;
  try { raw = localStorage.getItem(presentingName); } catch { /* No storage: presenting starts afresh in each tab. */ }
  if (raw !== cachedRaw) { cachedRaw = raw; cached = parse(raw); }
  return cached;
}
function write(next: Presenting) {
  try { localStorage.setItem(presentingName, JSON.stringify(next)); } catch { /* No storage: nothing to share. */ }
  window.dispatchEvent(new Event(changed));
}
function subscribe(notify: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === null || event.key === presentingName) notify(); };
  window.addEventListener('storage', storage);
  window.addEventListener(changed, notify);
  return () => { window.removeEventListener('storage', storage); window.removeEventListener(changed, notify); };
}

export function readPresenting(): Presenting {
  return read();
}

export function usePresenting(): Presenting {
  return useSyncExternalStore(subscribe, read, () => blank);
}

/** Turns presenting mode on or off. It opens on the step it last showed. */
export function setPresenting(on: boolean) {
  write({ ...read(), on });
}

/** Shows step `at` (counting from 0), kept inside the tour. */
export function showStep(steps: readonly LabStep[], at: number) {
  write({ ...read(), at: Math.min(Math.max(at, 0), steps.length - 1) });
}

export function nextStep(steps: readonly LabStep[]) { showStep(steps, read().at + 1); }
export function backStep(steps: readonly LabStep[]) { showStep(steps, read().at - 1); }

/** The picture of a step's screen, as it looks once every earlier step is done. */
export function mockPath(at: number): string {
  return `/lab-mock/step-${String(at + 1).padStart(2, '0')}.jpg`;
}
