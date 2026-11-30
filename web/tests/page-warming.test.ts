import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryObserver } from '@tanstack/react-query';
import { createReadScope, type ReadScope } from '../lib/page-speed/scope';
import { createPageWarmer, startPageWarming, warmingAddress } from '../lib/page-speed/engine';
import { pageFor } from '../lib/page-speed/pages';
import { compileRouteRegistry } from '../lib/page-speed/route-registry';
import { FOREGROUND_QUIET_MS } from '../lib/page-speed/settle';
import { IDLE_FALLBACK_MS, PAGE_REQUEST_HELD_MS, POINTER_REST_MS } from '../lib/page-speed/policy';

import { foundationLinkFallback } from '../shell/foundation/page-registry';
import { createNativePrefetchGate, waitForNativeIdle, NATIVE_IDLE_LIMIT_MS } from '../lib/page-speed/running';

const answers = vi.hoisted(() => vi.fn(async (address: string, scope: ReadScope, live: () => boolean) => {void address;void scope;return live();}));
vi.mock('../lib/page-speed/pages', async () => ({...await vi.importActual('../lib/page-speed/pages'), warmPageAnswers: answers}));

class LinkPart extends EventTarget {
  isConnected = true;glance = true;own = false;
  attrs: Map<string, string>;
  constructor(href: string) {super();this.attrs = new Map([['href', href]]);}
  getAttribute(name: string) {return this.attrs.get(name) ?? null;}
  hasAttribute(name: string) {return this.attrs.has(name);}
  closest(selector: string) {
    return selector === 'a[href]' || selector === '[data-bt-glance]' && this.glance || selector === '[data-bt-glance="page"]' && this.own ? this : null;
  }
  contains(node: unknown) {return node === this;}
}
class Doc extends EventTarget {
  hidden = false;readyState = 'complete';location = {pathname: '/en/internal/page', search: ''};documentElement = {};
  activeElement: LinkPart | null = null;links: LinkPart[] = [];
  defaultView = Object.assign(new EventTarget(), {navigator: {onLine: true, connection: {saveData: false, effectiveType: '4g'}}});
  querySelectorAll(selector: string) {return selector === ':hover' ? [] : this.links;}
}
let intersect: (entries: {isIntersecting: boolean; target: LinkPart}[]) => void, mutate: () => void;
let scope: ReadScope, stopped: (() => void)[];
beforeEach(() => {
  vi.useFakeTimers();scope = createReadScope('review');stopped = [];answers.mockClear();
  vi.stubGlobal('Element', LinkPart);vi.stubGlobal('Node', LinkPart);vi.stubGlobal('PerformanceObserver', undefined);
  vi.stubGlobal('IntersectionObserver', class {constructor(run: typeof intersect) {intersect = run;}observe = vi.fn();unobserve = vi.fn();disconnect = vi.fn();});
  vi.stubGlobal('MutationObserver', class {constructor(run: typeof mutate) {mutate = run;}observe = vi.fn();disconnect = vi.fn();});
  vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 1));vi.stubGlobal('cancelIdleCallback', clearTimeout);
});
afterEach(() => {stopped.forEach(stop => stop());scope.clear();vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();});
function event(doc: Doc, type: string, target: LinkPart, values: Record<string, unknown> = {}) {
  const value = new Event(type);
  Object.defineProperties(value, Object.fromEntries(Object.entries({target, pointerType: 'mouse', button: 0, ...values}).map(([key, entry]) => [key, {value: entry}])));
  doc.dispatchEvent(value);
}
const visible = (...links: LinkPart[]) => intersect(links.map(target => ({target, isIntersecting: true})));
function start(doc: Doc, handoff?: () => void) {
  const prefetch = vi.fn<(href: string, options: {kind: string; onInvalidate: () => void}) => void>();
  const engine = startPageWarming({prefetch}, scope, doc as unknown as Document, handoff);
  stopped.push(engine.stop);
  return {engine, prefetch};
}

it('matches literals before parameters, canonicalizes query order and rejects ambiguous addresses', () => {
  const match = compileRouteRegistry([
    {route: '/watches/[id]', mode: 'safe-first-read', read: 'watch', query: ['view', 'mode']},
    {route: '/watches/hidden', mode: 'off'},
    {route: '/account', mode: 'on-open'},
  ]);
  expect(match('/ar/watches/hidden')?.entry.mode).toBe('off');
  expect(match('/ar/watches/hidden?view=other')).toBeNull();
  expect(match('/ar/watches/AB-3/?view=grid&mode=one')).toMatchObject({locale: 'ar', params: {id: 'AB-3'}, address: '/ar/watches/AB-3?mode=one&view=grid'});
  expect(match('/en/account')?.entry.mode).toBe('on-open');
  for (const invalid of ['/watches/a?extra=one', '/watches/a?view=one&view=two', '/watches/%2fa', '/watches/%zz', '/watches/..', '/watches/a#row', '//market.test/watches/a']) expect(match(invalid)).toBeNull();
  expect(() => compileRouteRegistry([{route: '/watches/[...rest]', mode: 'static'}])).toThrow();
  expect(() => compileRouteRegistry([{route: '/watches/[id]', mode: 'off'}, {route: '/watches/[name]', mode: 'off'}])).toThrow();
});

it('does not expose native prefetch before first idle, and schedules the browser gate once', () => {
  let ready!: () => void;
  const schedule = vi.fn((run: () => void) => {ready = run;});
  const gate = createNativePrefetchGate(schedule), notify = vi.fn();
  const a = gate.subscribe(notify), b = gate.subscribe(() => {});
  expect(schedule).toHaveBeenCalledOnce();expect(gate.snapshot()).toBe(false);expect(notify).not.toHaveBeenCalled();
  ready();expect(gate.snapshot()).toBe(true);expect(notify).toHaveBeenCalledOnce();
  gate.takeOver(true);expect(gate.snapshot()).toBe(false);
  gate.takeOver(false);expect(gate.snapshot()).toBe(true);
  a();b();
});

it('without native idle, waits for the task after load or the bounded timer', () => {
  const view = () => Object.assign(new EventTarget(), {document: {readyState: 'loading'}, setTimeout, clearTimeout});
  const early = view(), ready = vi.fn();
  waitForNativeIdle(early as unknown as Window, ready);
  early.dispatchEvent(new Event('load'));expect(ready).not.toHaveBeenCalled();
  vi.advanceTimersByTime(0);expect(ready).toHaveBeenCalledOnce();
  const behind = view(), bounded = vi.fn();
  waitForNativeIdle(behind as unknown as Window, bounded);
  vi.advanceTimersByTime(NATIVE_IDLE_LIMIT_MS - 1);expect(bounded).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);expect(bounded).toHaveBeenCalledOnce();
  behind.dispatchEvent(new Event('load'));vi.advanceTimersByTime(1);expect(bounded).toHaveBeenCalledOnce();
});

it('keeps native fallback for an admitted parameterized link until the initial idle takeover', () => {
  const admitted = compileRouteRegistry([{route:'/market/[id]',mode:'static'},{route:'/market/held',mode:'off'}]);
  expect(foundationLinkFallback('/ar/market/123', admitted)).toBe(true);
  expect(foundationLinkFallback('/ar/market/held', admitted)).toBe(false);
  const doc = new Doc(), link = new LinkPart('/ar/internal/components'), handoff = vi.fn();doc.links = [link];
  const {engine} = start(doc, handoff);visible(link);expect(handoff).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);expect(handoff).toHaveBeenCalledOnce();
  engine.stop();handoff.mockClear();vi.stubGlobal('IntersectionObserver', undefined);
  start(doc, handoff);vi.advanceTimersByTime(FOREGROUND_QUIET_MS);expect(handoff).not.toHaveBeenCalled();
});

it('requests full payload once, renews code without reads, and fences late scope changes', () => {
  const doc = new Doc(), {prefetch} = start(doc);
  let now = 0;
  const warmer = createPageWarmer({prefetch}, scope, () => now, answers);
  const address = '/en/internal/page?data=one';
  warmer.warm(address);warmer.warm(address);
  expect(prefetch).toHaveBeenCalledOnce();expect(prefetch.mock.calls[0][1].kind).toBe('full');
  const late = answers.mock.calls[0][2];
  prefetch.mock.calls[0][1].onInvalidate();warmer.warm(address, false);
  now = PAGE_REQUEST_HELD_MS;warmer.warm(address, false);
  expect(prefetch).toHaveBeenCalledTimes(3);expect(answers).toHaveBeenCalledTimes(2);
  scope.clear();warmer.warm('/ar/internal/components');expect(prefetch).toHaveBeenCalledTimes(3);expect(late()).toBe(false);
  warmer.stop();
});

it('prioritizes on-page glance payloads but holds spare reads behind real foreground activity', async () => {
  const doc = new Doc();
  const links = Array.from({length: 5}, (_, page) => new LinkPart(`/ar/internal/page?data=one&page=${page}`));
  links[4].own = true;doc.links = links;
  let finish!: (answer: number) => void;
  const foreground = new QueryObserver(scope.client, {queryKey: ['foreground'], queryFn: () => new Promise<number>(resolve => {finish = resolve;})});
  const release = foreground.subscribe(() => {});
  const {prefetch} = start(doc);
  visible(...links);vi.advanceTimersByTime(1);
  expect(prefetch).toHaveBeenCalledTimes(4);expect(prefetch.mock.calls.at(-1)?.[0]).toBe('/ar/internal/page?data=one&page=4');
  vi.advanceTimersByTime(FOREGROUND_QUIET_MS);expect(prefetch).toHaveBeenCalledTimes(5);expect(answers).not.toHaveBeenCalled();
  finish(1);await Promise.resolve();await Promise.resolve();await Promise.resolve();
  expect(scope.client.isFetching()).toBe(0);
  vi.advanceTimersByTime(FOREGROUND_QUIET_MS);
  expect(answers).toHaveBeenCalledTimes(5);expect(answers.mock.calls[0][0]).toBe('/ar/internal/page?data=one&page=4');
  doc.hidden = true;doc.dispatchEvent(new Event('visibilitychange'));vi.advanceTimersByTime(PAGE_REQUEST_HELD_MS + 60_000);
  expect(prefetch).toHaveBeenCalledTimes(5);
  doc.hidden = false;doc.dispatchEvent(new Event('visibilitychange'));vi.advanceTimersByTime(2);
  expect(prefetch).toHaveBeenCalledTimes(10);expect(answers).toHaveBeenCalledTimes(5);
  release();
});

it('re-arms a visible glance after its first lease is lost, without rewarming the completed retry', async () => {
  const doc = new Doc(), link = new LinkPart('/ar/internal/page?data=one');doc.links = [link];
  let finishHop!: () => void, finishRead!: (value: number) => void;
  answers.mockImplementationOnce((_href, _scope, allowed) => new Promise(resolve => {finishHop = () => resolve(allowed());}));
  const {engine, prefetch} = start(doc);visible(link);vi.advanceTimersByTime(FOREGROUND_QUIET_MS);
  const allowed = answers.mock.calls[0][2];expect(allowed()).toBe(true);
  const query = new QueryObserver(scope.client, {queryKey:['new-active-read'], queryFn:() => new Promise<number>(resolve => {finishRead = resolve;})});
  const release = query.subscribe(()=>{});
  expect(allowed()).toBe(false);finishHop();
  await vi.advanceTimersByTimeAsync(100);expect(answers).toHaveBeenCalledOnce();
  finishRead(1);await vi.advanceTimersByTimeAsync(FOREGROUND_QUIET_MS - 1);expect(answers).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);expect(answers).toHaveBeenCalledTimes(2);expect(answers.mock.calls[1][2]()).toBe(true);
  engine.look();await vi.advanceTimersByTimeAsync(FOREGROUND_QUIET_MS + 1);
  expect(answers).toHaveBeenCalledTimes(2);expect(prefetch).toHaveBeenCalledOnce();release();
});

it('an optional read import failure gets one local retry and does not claim the glance', async () => {
  const doc = new Doc(), link = new LinkPart('/ar/internal/page?data=one');doc.links = [link];
  answers.mockRejectedValueOnce(new Error('Unavailable')).mockRejectedValueOnce(new Error('Still unavailable'));
  const {engine, prefetch} = start(doc);visible(link);
  await vi.advanceTimersByTimeAsync(FOREGROUND_QUIET_MS + 1);
  expect(answers).toHaveBeenCalledTimes(2);expect(prefetch).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(FOREGROUND_QUIET_MS + 1);expect(answers).toHaveBeenCalledTimes(2);
  engine.look();await vi.advanceTimersByTimeAsync(FOREGROUND_QUIET_MS + 1);
  expect(answers).toHaveBeenCalledTimes(3);expect(prefetch).toHaveBeenCalledOnce();
});

it('reobserves a changed href and rejects detached, disabled, hidden and data-saving targets after dispatch', () => {
  const doc = new Doc(), link = new LinkPart('/ar/internal/page?data=one');doc.links = [link];
  start(doc);visible(link);vi.advanceTimersByTime(1);
  link.attrs.set('href', '/ar/internal/page?data=worst');mutate();
  vi.advanceTimersByTime(FOREGROUND_QUIET_MS);expect(answers).not.toHaveBeenCalled();
  visible(link);vi.advanceTimersByTime(1);
  expect(answers).toHaveBeenCalledOnce();expect(answers.mock.calls[0][0]).toBe('/ar/internal/page?data=worst');
  const current = answers.mock.calls[0][2];expect(current()).toBe(true);
  doc.hidden = true;expect(current()).toBe(false);doc.hidden = false;
  doc.defaultView.navigator.connection.saveData = true;expect(current()).toBe(false);doc.defaultView.navigator.connection.saveData = false;
  link.attrs.set('aria-disabled', 'true');expect(current()).toBe(false);link.attrs.delete('aria-disabled');
  link.isConnected = false;expect(current()).toBe(false);
});

it('requires mouse rest or direct intent, never delaying click, and cancels the idle fallback on stop', () => {
  const doc = new Doc(), link = new LinkPart('/ar/internal/page?data=one');doc.links = [link];
  vi.stubGlobal('requestIdleCallback', undefined);
  const {engine, prefetch} = start(doc);
  event(doc, 'pointerover', link);vi.advanceTimersByTime(POINTER_REST_MS - 1);expect(prefetch).not.toHaveBeenCalled();
  event(doc, 'pointerout', link);vi.advanceTimersByTime(1);expect(prefetch).not.toHaveBeenCalled();
  event(doc, 'pointerdown', link, {metaKey: true});expect(prefetch).not.toHaveBeenCalled();
  event(doc, 'focusin', link);expect(prefetch).toHaveBeenCalledOnce();expect(answers).toHaveBeenCalledOnce();
  event(doc, 'pointerdown', link, {pointerType: 'touch'});expect(answers).toHaveBeenCalledTimes(2);
  visible(link);vi.advanceTimersByTime(IDLE_FALLBACK_MS - 1);engine.stop();vi.advanceTimersByTime(2);
  expect(answers).toHaveBeenCalledTimes(2);
});

it('rejects external, inert, private, action-only and unknown destinations', () => {
  for (const path of ['/checkout', '/en/inbox', '/market', '/api/internal/page-data', '/internal/unknown', '//other.test/internal/page', 'https://other.test/internal/page', '/internal/page#section']) expect(pageFor(path)).toBeNull();
  expect(pageFor('/ar/internal/components')?.mode).toBe('static');
  const link = new LinkPart('/en/internal/page');
  const address = () => warmingAddress(link as unknown as Element);
  expect(address()).toBe('/en/internal/page');
  for (const [attr, value] of [['target', '_blank'], ['aria-disabled', 'true'], ['download', '']]) {link.attrs.set(attr, value);expect(address()).toBeNull();link.attrs.delete(attr);}
});
