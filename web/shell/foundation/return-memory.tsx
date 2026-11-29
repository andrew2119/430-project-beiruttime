'use client';
/* The return memory: going back lands where the page was left, like a shop.
 *
 * The recorder (return-recorder.tsx) names every history entry and notes where the
 * content frame stood in it. On Back and Forward the place is set again once the
 * destination is showing, carries no loading frame or placeholder, and is tall enough:
 * at once, and never later than RESTORE_BOUND, so a slow page is left where it is
 * instead of jumping late. A newly opened page starts at the top; a window opening over
 * the page with its own address, or closing back to it (window-entry.ts), leaves the
 * page where it stands.
 *
 * A list that scrolls inside its own box and is named to keep its place
 * (`data-bt-keep-place`) is kept the same way: its place is set in the same restore
 * once the box is there and long enough, within the same bound; the frame's own place
 * and timing do not wait on it.
 *
 * The shared back control (back-control.tsx) calls `goBack`: history back when the
 * previous entry is its destination, otherwise the destination's last-used address at
 * its saved place. `arrivedByReturn` tells a page whether the entry it shows was
 * reached by Back, Forward or the back control.
 *
 * The arrival mark: `data-arrival` on <html> says how the page that draws next was
 * reached, and that page's parts are played to match as they enter the frame, before
 * they paint.
 * - "return" (the back control, the browser's Back and Forward) fades the page in as
 *   one piece: its own entry motions finish on the spot, a loading frame standing in
 *   for it shows at once with no fade, and a part that enters inside the faded page
 *   later moves with it instead of fading again.
 * - "within" (a move inside a section) finishes only the page header's own entry, so
 *   the header stays still while the tabs' highlight slides over from the tab pressed
 *   (packages/ui/src/header-tabs.tsx reads the same mark).
 * The activated control names its kind with `data-arrive`. A link opened elsewhere (a
 * modified or non-primary click) leaves the page as it is, and a key press never arms
 * an arrival. A history step `goBack` did not take is the browser's own Back or
 * Forward: a return. The mark holds until the page reached has arrived: its route has
 * committed and nothing loading is left standing in for it (RESTORE_BOUND at most).
 *
 * The fade itself is the stylesheet's (`[data-bt-return]`, web/styles/page-header.css):
 * this file only marks the part and takes the mark off once the fade has run. */
import { useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  address,
  currentStamp,
  getDisplayed,
  isKeptBox,
  keptBoxes,
  noteCurrent,
  notePosition,
  readVisits,
  setDisplayed,
  setRecordingPaused,
  takeNavigation,
  tray,
  writeVisit,
  type Places,
} from './return-recorder';
import { isWindowEntry } from './window-entry';

export { readVisits, type Visit } from './return-recorder';

/** How long a restore waits for its page before giving up, in milliseconds. */
export const RESTORE_BOUND = 1500;
/** A restore stops at the first sign the person is moving the page themselves. */
const INTENT = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

type Arrival = { key: string | null; kind: 'open' | 'traverse' | 'return'; top?: number; places?: Places };
type ArrivalWaiter = { resolve: (returned: boolean) => void; timer: ReturnType<typeof setTimeout> };
/** A back destination: its path, and whether its sub-pages (tabs) count as it. */
export type BackTarget = { href: string; nested?: boolean };
type Router = { push(href: string, options?: { scroll?: boolean }): void };

let arrival: Arrival | null = null;
let returning: { href: string; top: number; places?: Places } | null = null;
let stopRestore: (() => void) | null = null;
let resumeAfterIntent: (() => void) | null = null;
let booted = false;
let arrivals: MutationObserver | null = null;
let arrivalTimer = 0;
let arrivalFrame = 0;
/** `goBack` has gone back through history: the step that follows is its own. */
let ownStep = false;
/** The shown entry is a window's over its page (window-entry.ts). */
let windowShown = false;
/** The parts a return has faded in: what enters inside one moves with it. */
let faded = new WeakSet<Element>();
const arrivalWaiters = new Map<string, Set<ArrivalWaiter>>();

const pathOf = (href: string) => href.split('?')[0];
const prefersReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The page header's card, which a move within a section leaves still. */
const HEADER = '.bt-header-panel';
/** What stands in while a page loads: a route's loading frame, or a part waiting on its data. */
export const LOADING = '[aria-busy="true"]:not(button), .bt-skeleton, .bt-page-wait';
/** The attribute the stylesheet fades a returning part in on. */
const RETURN = 'data-bt-return';

/** Set the frame to `top`, and each kept box to its place in `places`, once the page can
 *  show them, within RESTORE_BOUND. The first look waits one frame, behind the shell's
 *  own move to the top for a new route, and the place is held for one frame more, so a
 *  script that resets the frame meanwhile does not win. */
function restore(top: number, firstPage = false, places: Places = {}) {
  stopRestore?.();
  resumeAfterIntent?.();
  const box = tray();
  if (!box) return;
  // The kept boxes still to set, by name: only those left away from their top.
  let lists = Object.entries(places).filter(([, place]) => place > 0);
  let trayDone = top <= 0;
  if (trayDone) {
    box.scrollTop = 0;
    if (!lists.length) {
      notePosition(0);
      return;
    }
  }
  const started = performance.now();
  const initialTop = box.scrollTop;
  let frame = 0;
  let held = false;
  let active = true;
  const stop = (resume: boolean) => {
    if (!active) return;
    active = false;
    cancelAnimationFrame(frame);
    for (const type of INTENT) removeEventListener(type, onIntent, true);
    if (resume) setRecordingPaused(false);
    if (stopRestore === stopNormally) stopRestore = null;
  };
  const stopNormally = () => stop(true);
  const onIntent = () => {
    stop(false);
    const intentTop = box.scrollTop;
    // The person's own move, of the frame or of a kept box (heard on the way down), is recorded again.
    const onScroll = (event: Event) => {
      if (event.target === box ? box.scrollTop === intentTop : !isKeptBox(event.target)) return;
      resume();
      noteCurrent();
    };
    const resume = () => {
      if (resumeAfterIntent !== resume) return;
      box.removeEventListener('scroll', onScroll, { capture: true });
      resumeAfterIntent = null;
      setRecordingPaused(false);
    };
    resumeAfterIntent?.();
    resumeAfterIntent = resume;
    box.addEventListener('scroll', onScroll, { passive: true, capture: true });
  };
  const step = () => {
    const box = tray();
    if (!box || performance.now() - started > RESTORE_BOUND) return stopNormally();
    // Focus scrolls without a key or pointer event. On a first page it is newer than the
    // saved place.
    if (firstPage && !trayDone && box.scrollTop !== initialTop) {
      stopNormally();
      notePosition(box.scrollTop);
      return;
    }
    if (trayDone && !lists.length) {
      // Held for one frame: set again if something put the frame back meanwhile.
      if (top > 0 && Math.abs(box.scrollTop - top) > 1) box.scrollTop = top;
      if (held) {
        stopNormally();
        notePosition(box.scrollTop);
        return;
      }
      held = true;
      frame = requestAnimationFrame(step);
      return;
    }
    if (!box.querySelector(LOADING)) {
      const trayReady = !trayDone && box.scrollHeight - box.clientHeight >= top - 1;
      const kept = lists.length ? keptBoxes(box) : null;
      // A kept box is ready once it is there and long enough for its place.
      const ready = lists.filter(([name, place]) => {
        const list = kept?.get(name);
        return !!list && list.scrollHeight - list.clientHeight >= place - 1;
      });
      // Parts that entered in this same task play as reached first.
      if (trayReady || ready.length) settleArrivals();
      if (trayReady) {
        box.scrollTop = top;
        trayDone = true;
      }
      for (const [name, place] of ready) kept!.get(name)!.scrollTop = place;
      lists = lists.filter((entry) => !ready.includes(entry));
    }
    frame = requestAnimationFrame(step);
  };
  stopRestore = stopNormally;
  setRecordingPaused(true);
  for (const type of INTENT) addEventListener(type, onIntent, { capture: true, passive: true });
  // After every effect of this commit has run, so the frame is asked for after the shell's.
  queueMicrotask(() => { if (active) frame = requestAnimationFrame(step); });
}

function restoreVisit(key: string, href: string, firstPage = false) {
  const visit = readVisits().get(key);
  if (visit && visit.h === href) restore(visit.t, firstPage, visit.x);
}

function navigationType() {
  try {
    return (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type;
  } catch {
    return undefined;
  }
}

function resolveArrival(key: string) {
  const waiters = arrivalWaiters.get(key);
  if (!waiters) return;
  arrivalWaiters.delete(key);
  const returned = arrival?.key === key && arrival.kind !== 'open';
  for (const waiter of waiters) {
    clearTimeout(waiter.timer);
    waiter.resolve(returned);
  }
}

/** The frame shows a committed route: decide where it should stand. Back and Forward
 *  are recognised here rather than on popstate, because the router draws the
 *  destination inside its own popstate listener, before any later one: an entry that is
 *  neither the one shown nor the one just pushed or replaced was reached by Back or
 *  Forward. */
export function arrive() {
  const box = tray();
  if (!box) return;
  stopRestore?.();
  resumeAfterIntent?.();
  writeVisit();
  const stamp = currentStamp();
  if (!stamp) return;
  const href = address(location);
  const displayed = getDisplayed();
  const remount = !displayed;
  const sameEntry = displayed?.key === stamp.k;
  const samePage = sameEntry && pathOf(displayed!.href) === location.pathname;
  const navigation = takeNavigation(stamp.k);
  // A window opening over the page or closing back to it: the page stays, and its place.
  const overPage = !remount && (windowShown || isWindowEntry());
  windowShown = isWindowEntry();
  if (!remount && !sameEntry && !navigation && arrival?.key !== stamp.k) arrival = { key: stamp.k, kind: 'traverse' };
  let came = arrival?.key === stamp.k ? arrival : null;
  if (navigation?.key === stamp.k) {
    const back = returning?.href === navigation.href ? returning : null;
    returning = null;
    came = { key: stamp.k, kind: back ? 'return' : 'open', top: back?.top, places: back?.places };
    arrival = came;
  }
  setDisplayed({ key: stamp.k, href });
  if (!booted) {
    // The document's first page: a back or forward that loaded the document again
    // returns to this entry's place if this document saw it; a reload starts fresh.
    booted = true;
    if (navigation) {
      if (came?.kind === 'return') restore(came.top ?? 0, false, came.places);
      else if (!samePage && !overPage) box.scrollTop = 0;
    } else {
      arrival = { key: stamp.k, kind: navigationType() === 'back_forward' ? 'traverse' : 'open' };
      // The memory loads after the page shows: keep any place the person or focus has
      // already moved the frame to.
      if (!box.scrollTop) restoreVisit(stamp.k, href, true);
    }
  } else if (came?.kind === 'traverse') {
    restoreVisit(stamp.k, href);
  } else if (came?.kind === 'return') {
    restore(came.top ?? 0, false, came.places);
  } else if (!remount && !samePage && !overPage) {
    box.scrollTop = 0;
  }
  if (!stopRestore) notePosition(box.scrollTop);
  resolveArrival(stamp.k);
  finishArrivalWindow();
}

/** Go back to `target`: history back when the previous entry is the target, otherwise
 *  its last-used address (tab and filters included), set to the place it was left at. */
export function goBack(router: Router, target: BackTarget) {
  noteCurrent();
  writeVisit();
  const visits = readVisits();
  const before = currentStamp()?.b;
  const previous = before ? visits.get(before) : undefined;
  if (previous && reaches(previous.h, target)) {
    ownStep = true;
    history.back();
    return;
  }
  const last = [...visits.values()].filter((visit) => reaches(visit.h, target)).sort((a, b) => b.s - a.s)[0];
  const href = last?.h ?? target.href;
  returning = { href, top: last?.t ?? 0, places: last?.x };
  router.push(href, { scroll: false });
}

function reaches(href: string, { href: base, nested }: BackTarget) {
  const path = pathOf(href);
  return path === base || (!!nested && path.startsWith(`${base}/`));
}

const ARRIVE = ['keydown', 'click'] as const;

function closeArrivalWindow() {
  settleArrivals();
  arrivals?.disconnect();
  arrivals = null;
  clearTimeout(arrivalTimer);
  cancelAnimationFrame(arrivalFrame);
  arrivalTimer = 0;
  arrivalFrame = 0;
  delete document.documentElement.dataset.arrival;
  faded = new WeakSet();
}

/** Arm (or, with null, clear) the arrival mark for the page that draws next. */
export function markArrival(kind: string | null) {
  closeArrivalWindow();
  if (!kind) return;
  document.documentElement.dataset.arrival = kind;
  arrivalTimer = window.setTimeout(closeArrivalWindow, RESTORE_BOUND);
  const box = tray();
  if (!box || typeof box.getAnimations !== 'function') return;
  arrivals = new MutationObserver(playArrivals);
  arrivals.observe(box, { childList: true, subtree: true });
}

function playArrivals(records: MutationRecord[]) {
  const kind = document.documentElement.dataset.arrival;
  for (const record of records) for (const node of record.addedNodes) if (kind && node instanceof HTMLElement) arriveAs(node, kind);
}

function finishArrivalWindow() {
  if (!document.documentElement.dataset.arrival) return;
  cancelAnimationFrame(arrivalFrame);
  let clearFrame = false;
  const check = () => {
    settleArrivals();
    if (tray()?.querySelector(LOADING)) clearFrame = false;
    else if (clearFrame) return closeArrivalWindow();
    else clearFrame = true;
    arrivalFrame = requestAnimationFrame(check);
  };
  arrivalFrame = requestAnimationFrame(check);
}

/** Play the parts that entered since the observer last ran, now. */
function settleArrivals() {
  if (arrivals) playArrivals(arrivals.takeRecords());
}

/** The part's own fade has run: its mark comes off, so nothing replays it. */
function unmark(event: AnimationEvent) {
  const part = event.currentTarget as HTMLElement;
  if (event.target !== part) return;
  part.removeAttribute(RETURN);
  part.removeEventListener('animationend', unmark);
  part.removeEventListener('animationcancel', unmark);
}

/** Play an entering part as its page was reached: called before it first paints. */
export function arriveAs(part: HTMLElement, kind: string) {
  for (const animation of part.getAnimations({ subtree: true })) {
    const target = (animation.effect as KeyframeEffect | null)?.target;
    if (typeof CSSAnimation === 'undefined' || !(animation instanceof CSSAnimation) || !target) continue;
    if (animation.effect!.getComputedTiming().endTime === Infinity) continue;
    if (kind === 'return' || target.closest(HEADER)) animation.finish();
  }
  if (kind !== 'return' || prefersReduced()) return;
  // A placeholder (a skeleton, or a frame of them with no words yet) shows at once, and
  // a part entering the page already fading in is part of that piece.
  if (part.matches(LOADING) || (part.querySelector(LOADING) && !part.textContent?.trim())) return;
  for (let piece = part.parentElement; piece; piece = piece.parentElement) if (faded.has(piece)) return;
  faded.add(part);
  part.addEventListener('animationend', unmark);
  part.addEventListener('animationcancel', unmark);
  part.setAttribute(RETURN, '');
}

function onPress(event: Event) {
  ownStep = false;
  if (event instanceof KeyboardEvent) {
    markArrival(null);
    return;
  }
  const target = event.target instanceof Element ? event.target.closest('[data-arrive]') : null;
  const click = event as MouseEvent;
  // The browser opens the link elsewhere: nothing arrives here.
  if (target instanceof HTMLAnchorElement && (click.button || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey)) return;
  markArrival(target?.getAttribute('data-arrive') ?? null);
}

function onHistoryStep() {
  if (!ownStep) markArrival('return');
  ownStep = false;
}
function onNavigate(event: Event) {
  if ((event as Event & { navigationType?: string }).navigationType === 'traverse') onHistoryStep();
}
/** The Navigation API, where the browser has one. */
const steps = () => (globalThis as { navigation?: EventTarget }).navigation;

/** Resolve whether the shown entry arrived by Back, Forward or the back control. */
export function arrivedByReturn(): Promise<boolean> {
  const key = currentStamp()?.k;
  if (!key) return Promise.resolve(false);
  if (arrival?.key === key) return Promise.resolve(arrival.kind !== 'open');
  return new Promise((resolve) => {
    const waiter: ArrivalWaiter = {
      resolve,
      timer: setTimeout(() => {
        const waiters = arrivalWaiters.get(key);
        waiters?.delete(waiter);
        if (!waiters?.size) arrivalWaiters.delete(key);
        resolve(false);
      }, RESTORE_BOUND),
    };
    const waiters = arrivalWaiters.get(key) ?? new Set();
    waiters.add(waiter);
    arrivalWaiters.set(key, waiters);
  });
}

export const currentEntryKey = () => currentStamp()?.k ?? null;

/** Mounted once in the shell (through return-memory-loader.tsx). */
export function ReturnMemory() {
  const pathname = usePathname();
  const search = useSearchParams().toString();

  useEffect(arrive, [pathname, search]);
  useEffect(() => {
    // Capture on the window: ahead of every page handler, so the mark is down before
    // the destination draws. Back and Forward are heard from the Navigation API where
    // there is one, since Chromium draws the destination before popstate reaches any
    // listener.
    for (const type of ARRIVE) addEventListener(type, onPress, true);
    const traversals = steps();
    if (traversals) traversals.addEventListener('navigate', onNavigate);
    else addEventListener('popstate', onHistoryStep, true);
    return () => {
      for (const type of ARRIVE) removeEventListener(type, onPress, true);
      if (traversals) traversals.removeEventListener('navigate', onNavigate);
      else removeEventListener('popstate', onHistoryStep, true);
      markArrival(null);
    };
  }, []);
  useEffect(() => () => {
    stopRestore?.();
    resumeAfterIntent?.();
  }, []);
  return null;
}
