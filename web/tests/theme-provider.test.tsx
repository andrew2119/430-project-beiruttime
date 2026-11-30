import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { ThemeProvider, useTheme } from '../shell/theme-provider';
import { changeTheme } from '../lib/theme-transition';
import { pageThemeColor } from '../lib/brand';
/* eslint react-hooks/globals: "error" */

const css = readFileSync(new URL('../styles/bt-motion.css', import.meta.url), 'utf8');
let controls: ReturnType<typeof useTheme>;
let root: HTMLElement, meta: HTMLMetaElement;
let attrs: Map<string, string>, callbacks: Array<() => void>;
let frames: Array<{finish: () => void; reject: (error: Error) => void; finished: Promise<void>; skipTransition: ReturnType<typeof vi.fn>}>;
// eslint-disable-next-line react-hooks/globals -- Read control handlers from the server snapshot.
function Capture() {controls = useTheme();return null;}

beforeEach(() => {
  attrs = new Map();callbacks = [];frames = [];
  root = {dataset: {theme: 'light'}, setAttribute: (name: string, value: string) => attrs.set(name, value), removeAttribute: (name: string) => attrs.delete(name)} as unknown as HTMLElement;
  let media = true;
  meta = {content: '#eef2f7', hasAttribute: () => media, removeAttribute: () => {media = false;}} as unknown as HTMLMetaElement;
  vi.stubGlobal('document', {documentElement: root, querySelectorAll: () => [meta], cookie: '', startViewTransition: (update: () => void) => {
    callbacks.push(update);
    let finish!: () => void, reject!: (error: Error) => void;
    const finished = new Promise<void>((resolve, fail) => {finish = resolve;reject = fail;});
    const frame = {finished, finish, reject, skipTransition: vi.fn()};frames.push(frame);return frame;
  }});
  vi.stubGlobal('window', {location: {protocol: 'https:'}, matchMedia: () => ({matches: false})});
  vi.stubGlobal('getComputedStyle', () => ({getPropertyValue: (name: string) => css.match(new RegExp(`${name}:\\s*([^;]+)`))?.[1] ?? ''}));
  renderToStaticMarkup(<ThemeProvider initialTheme="light"><Capture/></ThemeProvider>);
});
afterEach(async () => {
  for (const frame of frames) frame.finish();
  await Promise.allSettled(frames.map(frame => frame.finished));await Promise.resolve();await Promise.resolve();
  vi.unstubAllGlobals();
});

it('commits theme, browser bar and cookie atomically without snapshot support', () => {
  Object.defineProperty(document, 'startViewTransition', {value: undefined});
  controls.cycleTheme();
  expect(callbacks).toHaveLength(0);
  expect(root.dataset.theme).toBe('dark');expect(meta.content).toBe(pageThemeColor('dark'));
  expect(meta.hasAttribute('media')).toBe(false);expect(document.cookie).toContain('bt-theme=dark');expect(document.cookie).toContain('Secure');
});
it('a cold explicit picker choice starts the same snapshot without pointer warmup', () => {
  controls.selectTheme('dark');
  expect(callbacks).toHaveLength(1);expect(root.dataset.theme).toBe('light');
  callbacks[0]();expect(root.dataset.theme).toBe('dark');expect(meta.content).toBe(pageThemeColor('dark'));
});
it('the picker can select the still-painted preference and cancel a pending different choice', () => {
  controls.selectTheme('dark');controls.selectTheme('light');
  expect(frames[0].skipTransition).toHaveBeenCalledOnce();expect(callbacks).toHaveLength(1);
  callbacks[0]();expect(root.dataset.theme).toBe('light');expect(meta.content).toBe(pageThemeColor('light'));
});
it('a newer instant request cancels an old snapshot and its late callback', () => {
  changeTheme('dark', controls.applyTheme, true);
  expect(attrs.has('data-bt-theme-transition')).toBe(true);
  changeTheme('light', controls.applyTheme, false);
  expect(frames[0].skipTransition).toHaveBeenCalledOnce();
  callbacks[0]();
  expect(root.dataset.theme).toBe('light');expect(meta.content).toBe(pageThemeColor('light'));
  expect(attrs.has('data-bt-theme-transition')).toBe(false);
});
it('falls back to the same preference when a snapshot is rejected before updating', async () => {
  changeTheme('dark', controls.applyTheme, true);
  frames[0].reject(new Error('Snapshot ended'));
  await frames[0].finished.catch(() => {});await Promise.resolve();await Promise.resolve();
  expect(root.dataset.theme).toBe('dark');expect(meta.content).toBe(pageThemeColor('dark'));
  expect(attrs.has('data-bt-theme-transition')).toBe(false);
});
