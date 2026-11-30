import assert from 'node:assert/strict';
import { test } from 'vitest';
import { mountHistoryScroll, SCROLL_RESTORE_LIMIT_MS } from '../lib/page-speed/history-scroll';

function fixture() {
  const box = {dataset: {btScrollKey: 'results'}, scrollTop: 0, scrollHeight: 900, clientHeight: 100};
  let waiting = false, hasBox = true;
  const tray = Object.assign(new EventTarget(), {
    isConnected: true, scrollTop: 0, scrollHeight: 1_500, clientHeight: 400,
    querySelector: () => waiting ? {} : null,
    querySelectorAll: () => hasBox ? [box] : [],
  });
  const view = Object.assign(new EventTarget(), {document: {hidden: false}});
  const entries = [{url: new URL('https://market.test/en/inbox'), state: {tree: 'first'}}];
  let index = 0, tick = 0, at = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, {until: number; run: () => void}>();
  const set = (state: unknown, next?: string | URL | null) => ({url: new URL(next ?? entries[index].url.href, entries[index].url), state: state as {tree: string}});
  const history = {
    scrollRestoration: 'auto', get state() {return entries[index].state;},
    pushState(state: unknown, unused: string, url?: string | URL | null) {void unused;const entry = set(state, url);entries.splice(++index, Infinity, entry);},
    replaceState(state: unknown, unused: string, url?: string | URL | null) {void unused;entries[index] = set(state, url);},
  };
  const originalPush = history.pushState;
  Object.defineProperties(view, {
    history: {value: history}, location: {get: () => entries[index].url},
    requestAnimationFrame: {value: (run: FrameRequestCallback) => {frames.set(++tick, run);return tick;}},
    cancelAnimationFrame: {value: (id: number) => frames.delete(id)},
    setTimeout: {value: (run: () => void, ms: number) => {timers.set(++tick, {until: at + ms, run});return tick;}},
    clearTimeout: {value: (id: number) => timers.delete(id)},
  });
  const subject = mountHistoryScroll(tray as unknown as HTMLElement, view as unknown as Window);
  subject.commit('/inbox');
  const frame = (ms = 16) => {
    at += ms;
    for (const [id, timer] of [...timers]) if (timer.until <= at) {timers.delete(id);timer.run();}
    const due = [...frames.keys()];
    for (const id of due) {const run = frames.get(id);frames.delete(id);run?.(at);}
  };
  const scroll = (top: number, inner: number) => {tray.scrollTop = top;box.scrollTop = inner;tray.dispatchEvent(new Event('scroll'));};
  const traverse = (step: number, path?: string) => {
    index += step;view.dispatchEvent(new Event('popstate'));if (path) subject.commit(path);
  };
  return {view, tray, box, history, subject, frame, traverse, scroll, frames,
    loading(value: boolean) {waiting = value;}, list(value: boolean) {hasBox = value;}, originalPush};
}

test('restores only the traversed entry and waits for the matching tray and inner list', () => {
  const x = fixture();
  x.scroll(470, 230);
  x.history.pushState({tree: 'detail'}, '', '/en/questions');x.subject.commit('/questions');
  assert.equal(x.tray.scrollTop, 0);
  x.scroll(110, 10);
  x.loading(true);x.list(false);x.traverse(-1, '/inbox');
  x.frame();assert.equal(x.tray.scrollTop, 110);
  x.loading(false);x.tray.scrollHeight = 500;x.frame();assert.equal(x.tray.scrollTop, 110);
  x.tray.scrollHeight = 1_500;x.frame();assert.equal(x.tray.scrollTop, 470);
  x.list(true);x.frame();assert.equal(x.box.scrollTop, 230);
  assert.equal(x.history.state.tree, 'first');
  x.traverse(1, '/questions');x.frame();assert.equal(x.tray.scrollTop, 110);
  x.subject.stop();assert.equal(x.history.scrollRestoration, 'auto');assert.equal(x.history.pushState, x.originalPush);
});

test('locale and filter replaces keep the entry; same-path history pushes are separate', () => {
  const x = fixture();
  const key = x.history.state;
  x.scroll(290, 56);
  x.history.replaceState({tree: 'translated'}, '', '/ar/inbox?tab=unread');x.frame();
  assert.equal(x.tray.scrollTop, 290);assert.equal(x.history.state.tree, 'translated');
  x.history.pushState({tree: 'second'}, '', '/ar/inbox?tab=all');x.frame();
  assert.notEqual(x.history.state, key);
  x.scroll(90, 20);
  x.traverse(-1);x.frame();x.frame();assert.equal(x.tray.scrollTop, 290);assert.equal(x.box.scrollTop, 56);
  x.traverse(1);x.frame();x.frame();assert.equal(x.tray.scrollTop, 90);
  x.subject.stop();
});

test('real input after popstate but before commit prevents any delayed scroll write', () => {
  const x = fixture();
  x.scroll(470, 230);
  x.history.pushState({tree: 'detail'}, '', '/en/questions');x.subject.commit('/questions');
  x.traverse(-1);
  x.view.dispatchEvent(new Event('wheel'));
  x.tray.scrollTop = 35;
  x.subject.commit('/inbox');x.frame();
  assert.equal(x.tray.scrollTop, 35);
  assert.equal(x.frames.size, 0);
  x.subject.stop();
});

test('a fresh navigation cannot consume an interrupted traversal from another entry', () => {
  const x = fixture();
  x.scroll(470, 230);
  x.history.pushState({tree: 'detail'}, '', '/en/questions');x.subject.commit('/questions');
  x.scroll(110, 12);x.traverse(-1);
  x.view.dispatchEvent(new Event('pointerdown'));
  x.history.pushState({tree: 'about'}, '', '/en/about');
  x.subject.commit('/inbox');assert.equal(x.tray.scrollTop, 110);
  x.subject.commit('/about');x.frame();assert.equal(x.tray.scrollTop, 0);
  x.subject.stop();
});

test('input, maximum wait and access changes each stop a pending restore', () => {
  for (const stop of ['input', 'expiry', 'access']) {
    const x = fixture();
    x.scroll(400, 30);
    x.history.pushState({tree: 'detail'}, '', '/en/questions');x.subject.commit('/questions');
    x.loading(true);x.traverse(-1, '/inbox');x.frame();
    if (stop === 'input') x.view.dispatchEvent(new Event('wheel'));
    else if (stop === 'expiry') x.frame(SCROLL_RESTORE_LIMIT_MS);
    else x.view.dispatchEvent(new Event('bt:access-change'));
    x.loading(false);x.frame();
    assert.equal(x.tray.scrollTop, 0, stop);assert.equal(x.frames.size, 0, stop);
    x.subject.stop();
  }
});
