import { QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BACKGROUND_LOAD } from '../lib/background-load';
import { PageWarmingMount } from '../lib/page-speed/mount';
import { ANSWER_FRESH_MS } from '../lib/page-speed/policy';
import { createReadScope, type ReadScope } from '../lib/page-speed/scope';

/* A view shown again refreshes what is on screen and no longer fresh: the reader who
 * leaves the tab and comes back later sees today's list, not the one they left. */

const state = vi.hoisted(() => ({
  effects: [] as (() => void | (() => void))[],
  scope: null as unknown as ReadScope,
  path: '/en/watches',
}));
vi.mock('react', async () => ({...await vi.importActual('react'),
  useEffect: (effect: () => void | (() => void)) => {state.effects.push(effect);},
  useRef: <T,>(current: T) => ({current}),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({prefetch: () => {}}),
  usePathname: () => state.path,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../shell/access-context', () => ({useAccessContext: () => ({fingerprint: null})}));
vi.mock('../lib/page-speed/provider', () => ({usePageReadScope: () => state.scope}));
vi.mock('../lib/page-speed/engine', () => ({startPageWarming: () => ({look: () => {}, stop: () => {}})}));

class Doc extends EventTarget {
  visibilityState: 'visible' | 'hidden' = 'visible';
  defaultView = new EventTarget();
  show(visible: boolean) {
    this.visibilityState = visible ? 'visible' : 'hidden';
    this.dispatchEvent(new Event('visibilitychange'));
  }
}
let doc: Doc, stops: (() => void)[];

beforeEach(() => {
  vi.useFakeTimers();
  state.effects = [];
  state.scope = createReadScope('page-shown-refresh');
  state.path = '/en/watches';
  doc = new Doc();
  vi.stubGlobal('document', doc);
  stops = [];
});
afterEach(() => {
  stops.forEach(stop => stop());
  state.scope.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A read shown on the page, as a view's own query shows it. */
function shown(name: string, meta?: Record<string, unknown>) {
  const ask = vi.fn(async () => name);
  const observer = new QueryObserver(state.scope.client, {queryKey: [name], queryFn: ask, meta});
  stops.push(observer.subscribe(() => {}));
  return ask;
}
/** Draws the mount and runs its effects, as the browser commits it. */
function mount() {
  PageWarmingMount();
  const cleanups = state.effects.splice(0).map(effect => effect());
  stops.push(() => cleanups.forEach(cleanup => cleanup?.()));
}
const settle = () => vi.advanceTimersByTimeAsync(10);

it('a tab shown again asks its stale shown page read once, and leaves a background load and a fresh read alone', async () => {
  mount();
  const list = shown('watches-list'), dock = shown('dock-count', BACKGROUND_LOAD);
  await settle();
  doc.show(false);
  await vi.advanceTimersByTimeAsync(ANSWER_FRESH_MS + 1);
  const fresh = shown('watch-detail');
  await settle();
  expect([list, dock, fresh].map(ask => ask.mock.calls.length)).toEqual([1, 1, 1]);
  doc.show(true);
  await settle();
  expect([list, dock, fresh].map(ask => ask.mock.calls.length)).toEqual([2, 1, 1]);
});

it('a hidden tab, or a page drawn fresh by the browser, asks nothing again', async () => {
  mount();
  const list = shown('watches-list');
  await settle();
  await vi.advanceTimersByTimeAsync(ANSWER_FRESH_MS + 1);
  doc.show(false);
  doc.defaultView.dispatchEvent(Object.assign(new Event('pageshow'), {persisted: false}));
  await settle();
  expect(list).toHaveBeenCalledOnce();
  doc.visibilityState = 'visible';
  doc.defaultView.dispatchEvent(Object.assign(new Event('pageshow'), {persisted: true}));
  await settle();
  expect(list).toHaveBeenCalledTimes(2);
});

it('stops listening once the mount is taken down', async () => {
  mount();
  const list = shown('watches-list');
  await settle();
  await vi.advanceTimersByTimeAsync(ANSWER_FRESH_MS + 1);
  stops.shift()!();
  doc.show(true);
  await settle();
  expect(list).toHaveBeenCalledOnce();
});
