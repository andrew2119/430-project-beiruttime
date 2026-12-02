import { useSyncExternalStore } from 'react';
import { ApiError } from '@/lib/api/client';
import { holdSampleTab, releaseSampleTab, sampleSet, type SampleSet } from '@/features/identity/sample-accounts';
import { currentSessionSlot, enterSampleSession, openSessionSlot, resumeSessionSlot } from '@/features/identity/session';
import { readLabKey } from './key';
import { readProgress, setAt, stepPath } from './progress';
import { guest, type LabStep, type StepPerson } from './types';

/** One-tab presenter mode. The kit link opens the Lab in this mode; the tab then walks the story
 * as each person in turn without ever opening another tab.
 *
 * The demo lets each sample person enter a limited number of times (twenty per set and role in
 * fifteen minutes, one spent for every new slot). So a person enters ONCE per tab: the slot
 * they were given is kept here, and every later swap to that person takes the tab back to that
 * slot, where the ordinary refresh restores the session. Back, a jump and a reload spend nothing.
 * Only slot names are kept, in this tab's session storage: never the kit key, never a credential. */
const modeName = 'bt-presenter';
const slotsName = 'bt-presenter-slots';
const changed = 'bt:presenter';
const guestId = 'guest';

/** The sample set the presenter walks, or null when this tab is not in presenter mode. */
export function presenterSet(): SampleSet | null {
  try { return sampleSet(sessionStorage.getItem(modeName)); } catch { return null; }
}
export function startPresenter(set: SampleSet) {
  try { sessionStorage.setItem(modeName, set); } catch { return; }
  window.dispatchEvent(new Event(changed));
}
export function stopPresenter() {
  try { sessionStorage.removeItem(modeName); sessionStorage.removeItem(slotsName); } catch { /* Nothing was kept. */ }
  window.dispatchEvent(new Event(changed));
}
function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  return () => window.removeEventListener(changed, notify);
}
export function usePresenterSet(): SampleSet | null {
  return useSyncExternalStore(subscribe, presenterSet, () => null);
}

function readSlots(): Record<string, string> {
  try {
    const value = JSON.parse(sessionStorage.getItem(slotsName) ?? 'null') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, string> : {};
  } catch { return {}; }
}
function keepSlot(id: string, slot: string) {
  try { sessionStorage.setItem(slotsName, JSON.stringify({ ...readSlots(), [id]: slot })); } catch { /* No storage: the next swap enters again. */ }
}
function forgetSlot(id: string) {
  const rest = readSlots();
  delete rest[id];
  try { sessionStorage.setItem(slotsName, JSON.stringify(rest)); } catch { /* Nothing was kept. */ }
}

/** How a swap ended. `no-key`: the kit link was never opened in this browser; `refused`: the
 * demo turned the entry away; `failed`: it could not be reached. */
export type SwapOutcome = 'ok' | 'no-key' | 'refused' | 'failed';

let swapping: Promise<unknown> = Promise.resolve();

/** Makes this tab the given person: the person's kept slot when this tab has one, else one new
 * slot and one entry. A guest gets a slot with nobody in it. No other person is signed out. */
export function swapTo(person: StepPerson, set: SampleSet): Promise<SwapOutcome> {
  const run = swapping.catch(() => undefined).then(() => swap(person, set));
  swapping = run;
  return run;
}

async function swap(person: StepPerson, set: SampleSet): Promise<SwapOutcome> {
  const id = person === guest ? guestId : `${set}:${person.role}`;
  const kept = readSlots()[id];
  if (kept && kept === currentSessionSlot()) { holdOrRelease(person, set); return 'ok'; }
  if (kept) {
    const session = await resumeSessionSlot(kept);
    if (session || person === guest) { holdOrRelease(person, set); return 'ok'; }
    forgetSlot(id);
  }
  if (person === guest) {
    keepSlot(id, await openSessionSlot({ keepPrevious: true }));
    releaseSampleTab();
    return 'ok';
  }
  const key = readLabKey();
  if (!key) return 'no-key';
  const slot = await openSessionSlot({ keepPrevious: true });
  try {
    await enterSampleSession(set, person.role, key);
  } catch (error) {
    return error instanceof ApiError && (error.status === 429 || error.status === 401 || error.status === 409) ? 'refused' : 'failed';
  }
  keepSlot(id, slot);
  holdOrRelease(person, set);
  return 'ok';
}

function holdOrRelease(person: StepPerson, set: SampleSet) {
  if (person === guest) releaseSampleTab();
  else holdSampleTab(set, person.role, null);
}

/** The step's page in this tab's set. */
export function pageOf(step: LabStep): string {
  return stepPath(step, readProgress());
}

/** Stands the presenter at a step: remembers the place first (so a reload resumes there), makes
 * the tab the step's person, then asks the caller to open the page. */
export async function standAt(steps: readonly LabStep[], index: number, set: SampleSet, open: (path: string) => void): Promise<SwapOutcome> {
  const step = steps[index];
  if (!step) return 'failed';
  setAt(index);
  const outcome = await swapTo(step.sample, set);
  if (outcome === 'ok') open(pageOf(step));
  return outcome;
}
