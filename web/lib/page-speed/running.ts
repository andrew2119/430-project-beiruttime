'use client';

import { useSyncExternalStore } from 'react';

export const NATIVE_IDLE_LIMIT_MS = 2_000;

/** On browsers without idle callbacks, give load handlers their task first.
 * The bound also covers a document held open by a slow resource. */
export function waitForNativeIdle(view: Window, ready: () => void) {
  if (typeof view.requestIdleCallback === 'function') {
    view.requestIdleCallback(() => ready(), {timeout: NATIVE_IDLE_LIMIT_MS});
    return;
  }
  let finished = false, loadTask: number | undefined;
  const finish = () => {
    if (finished) return;
    finished = true;view.clearTimeout(limit);view.clearTimeout(loadTask);
    view.removeEventListener('load', afterLoad);
    ready();
  };
  const afterLoad = () => {loadTask = view.setTimeout(finish, 0);};
  const limit = view.setTimeout(finish, NATIVE_IDLE_LIMIT_MS);
  if (view.document.readyState === 'complete') afterLoad();
  else view.addEventListener('load', afterLoad, {once: true});
}

export function createNativePrefetchGate(schedule: (ready: () => void) => void) {
  let asked = false, idle = false, owned = false;
  const listeners = new Set<() => void>();
  const snapshot = () => idle && !owned;
  const update = (change: () => void) => {
    const previous = snapshot();change();
    if (previous !== snapshot()) listeners.forEach(listener => listener());
  };
  return {
    snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!asked) {
        asked = true;schedule(() => update(() => {idle = true;}));
      }
      return () => {listeners.delete(listener);};
    },
    takeOver(value: boolean) {update(() => {owned = value;});},
  };
}

const gate = createNativePrefetchGate(ready => waitForNativeIdle(window, ready));
export const setPageWarmingRunning = gate.takeOver;
export function useNativePagePrefetch() {
  return useSyncExternalStore(gate.subscribe, gate.snapshot, () => false);
}
