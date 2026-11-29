'use client';
/* The return memory's recorder: it names every history entry and notes where the page
 * stood in it. Loaded with the shell, ahead of the memory itself (return-memory.tsx),
 * so no entry and no scroll is missed while the memory loads.
 *
 * The site scrolls inside the content frame (`main#main-content`), not the window, so
 * the browser's own scroll restoration never applies. Each history entry carries a
 * stamp in its state: a push stamps a new key that also names the entry before it, a
 * replace keeps the entry's key. The app router writes every entry through
 * `history.pushState`/`replaceState` at call time, so one wrapper sees them all; it
 * spreads the state it is given, so every other writer's fields stay as they were.
 *
 * Places live in memory only, never in storage: a reload starts at the top, and a
 * change of who is signed in (`bt:access-change`) forgets them all. */
import { useLayoutEffect } from 'react';

const STAMP = 'btEntry';
/** How many entries' places are kept; the oldest go first. */
const REMEMBERED = 60;
/** A place is written this long after the last scroll. */
const WRITE_DELAY = 200;

type Stamp = { k: string; b: string | null };
/** Kept boxes' places by name, only those away from their top. */
export type Places = Record<string, number>;
/** An entry's address, the frame's place, when it was written, and its kept boxes. */
export type Visit = { h: string; t: number; s: number; x?: Places };
type Displayed = { key: string; href: string };
type Navigation = { key: string; href: string };
type Pending = { key: string; href: string; top: number; places?: Places };

const visits = new Map<string, Visit>();
let displayed: Displayed | null = null;
let navigation: Navigation | null = null;
let pending: Pending | null = null;
let writeTimer: ReturnType<typeof setTimeout> | undefined;
let installed = false;
let recordingPaused = false;
let sequence = 0;

/** The content frame the site scrolls in. */
export const tray = () => document.querySelector<HTMLElement>('main#main-content');
export const address = (url: URL | Location) => url.pathname + url.search;

/** A list that scrolls inside its own box on the page and is named to keep its place
 *  (`data-bt-keep-place="<name>"`): its place is saved with the frame's, for the same
 *  history entry. */
const KEPT = '[data-bt-keep-place]';
export const isKeptBox = (target: EventTarget | null): target is HTMLElement =>
  target instanceof HTMLElement && target.matches(KEPT);
/** The frame's kept boxes by name; a name used twice keeps its first box. */
export function keptBoxes(box: HTMLElement | null = tray()) {
  const boxes = new Map<string, HTMLElement>();
  for (const kept of box?.querySelectorAll<HTMLElement>(KEPT) ?? []) {
    const name = kept.dataset.btKeepPlace;
    if (name && !boxes.has(name)) boxes.set(name, kept);
  }
  return boxes;
}
function keptPlaces(): Places | undefined {
  let places: Places | undefined;
  for (const [name, kept] of keptBoxes()) if (kept.scrollTop > 0) (places ??= {})[name] = Math.round(kept.scrollTop);
  return places;
}
const newKey = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

function stampOf(state: unknown): Stamp | null {
  const stamp = state && typeof state === 'object' ? (state as Record<string, unknown>)[STAMP] : null;
  return stamp && typeof (stamp as Stamp).k === 'string' ? (stamp as Stamp) : null;
}

export const currentStamp = () => stampOf(history.state);
export const getDisplayed = () => displayed;
export const setDisplayed = (value: Displayed | null) => { displayed = value; };
export const setRecordingPaused = (paused: boolean) => { recordingPaused = paused; };
/** The navigation that wrote this entry, once: a push, or a replace to a new path. */
export function takeNavigation(key: string) {
  if (navigation?.key !== key) return null;
  const value = navigation;
  navigation = null;
  return value;
}

/** Every remembered entry, newest last. */
export const readVisits = (): ReadonlyMap<string, Visit> => visits;

/** Forget every place: the person signed in or out. */
export function forgetVisits() {
  clearTimeout(writeTimer);
  pending = null;
  visits.clear();
}

export function writeVisit() {
  clearTimeout(writeTimer);
  if (!pending) return;
  visits.delete(pending.key);
  visits.set(pending.key, { h: pending.href, t: pending.top, s: Date.now() * 1000 + (sequence++ % 1000), ...(pending.places ? { x: pending.places } : {}) });
  pending = null;
  for (const key of visits.keys()) {
    if (visits.size <= REMEMBERED) break;
    visits.delete(key);
  }
}

export function notePosition(top: number) {
  if (!displayed || recordingPaused) return;
  if (pending && pending.key !== displayed.key) writeVisit();
  pending = { ...displayed, top: Math.round(top), places: keptPlaces() };
  clearTimeout(writeTimer);
  writeTimer = setTimeout(writeVisit, WRITE_DELAY);
}

export function noteCurrent() {
  const box = tray();
  if (box && displayed && currentStamp()?.k === displayed.key) notePosition(box.scrollTop);
}

function stamped(push: boolean, data: unknown, url?: string | URL | null) {
  writeVisit();
  const state: Record<string, unknown> = data && typeof data === 'object' ? { ...(data as object) } : {};
  const from = currentStamp();
  const target = url == null ? null : new URL(url, location.href);
  if (push) {
    const stamp: Stamp = { k: newKey(), b: from?.k ?? null };
    navigation = { key: stamp.k, href: target ? address(target) : address(location) };
    state[STAMP] = stamp;
  } else {
    const stamp = stampOf(data) ?? from ?? { k: newKey(), b: null };
    if (target && target.pathname !== location.pathname) navigation = { key: stamp.k, href: address(target) };
    state[STAMP] = stamp;
  }
  return state;
}

function install() {
  if (installed) return;
  installed = true;
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = history[method];
    history[method] = function (this: History, data: unknown, unused: string, url?: string | URL | null) {
      return original.call(this, stamped(method === 'pushState', data, url), unused, url);
    };
  }
}

/** Mounted once in the shell (through return-memory-loader.tsx). */
export function ReturnRecorder() {
  useLayoutEffect(() => {
    install();
    let stamp = currentStamp();
    if (!stamp) {
      history.replaceState(history.state, '');
      stamp = currentStamp();
    }
    if (stamp) displayed = { key: stamp.k, href: address(location) };
    const box = tray();
    const hidden = () => { if (document.visibilityState === 'hidden') writeVisit(); };
    const traversed = () => { writeVisit(); navigation = null; };
    // A box's scroll does not bubble: the frame hears its kept boxes on the way down.
    const keptScroll = (event: Event) => { if (event.target !== box && isKeptBox(event.target)) noteCurrent(); };
    box?.addEventListener('scroll', noteCurrent, { passive: true });
    box?.addEventListener('scroll', keptScroll, { passive: true, capture: true });
    document.addEventListener('click', noteCurrent, true);
    document.addEventListener('visibilitychange', hidden);
    addEventListener('popstate', traversed);
    addEventListener('pagehide', writeVisit);
    addEventListener('bt:access-change', forgetVisits);
    return () => {
      box?.removeEventListener('scroll', noteCurrent);
      box?.removeEventListener('scroll', keptScroll, { capture: true });
      document.removeEventListener('click', noteCurrent, true);
      document.removeEventListener('visibilitychange', hidden);
      removeEventListener('popstate', traversed);
      removeEventListener('pagehide', writeVisit);
      removeEventListener('bt:access-change', forgetVisits);
      writeVisit();
      displayed = null;
    };
  }, []);
  return null;
}
