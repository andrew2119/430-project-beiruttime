'use client';

import { useSyncExternalStore } from 'react';

export const FIRST_IDLE_MS = 2_000;

let running = false;
let idle = false;
let askedForIdle = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

/** Asks once per document for its first idle moment: the browser's idle callback or,
 * where there is none, the task after the document's load event, bounded by
 * FIRST_IDLE_MS. Until then, and until the engine takes over, links keep the
 * framework's own prefetch. */
export function waitForFirstIdle(view: Window, ready: () => void) {
  if (typeof view.requestIdleCallback === 'function') {
    view.requestIdleCallback(() => ready(), {timeout: FIRST_IDLE_MS});
    return;
  }
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    ready();
  };
  view.setTimeout(finish, FIRST_IDLE_MS);
  const afterLoad = () => view.setTimeout(finish, 0);
  if (view.document.readyState === 'complete') afterLoad();
  else view.addEventListener('load', afterLoad, {once: true});
}

function askForIdle() {
  if (askedForIdle || typeof window === 'undefined') return;
  askedForIdle = true;
  waitForFirstIdle(window, () => {
    idle = true;
    notify();
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {listeners.delete(listener);};
};
const subscribeAfterIdle = (listener: () => void) => {
  askForIdle();
  return subscribe(listener);
};
const runningSnapshot = () => running;
const prefetchSnapshot = () => idle && !running;
const serverSnapshot = () => false;

export function setPageWarmingRunning(next: boolean): void {
  if (running === next) return;
  running = next;
  notify();
}

/** True once the engine owns warming; a link the engine knows then drops its own prefetch. */
export function usePageWarmingRunning(): boolean {
  return useSyncExternalStore(subscribe, runningSnapshot, serverSnapshot);
}

/** True for links the engine does not take: after the first idle moment and while no engine runs. */
export function useNativePagePrefetch(): boolean {
  return useSyncExternalStore(subscribeAfterIdle, prefetchSnapshot, serverSnapshot);
}
