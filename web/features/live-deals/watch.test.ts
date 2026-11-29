import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Shelf, Source } from './sources';
import type { Fresh, Row, Seen } from './tracking';
import { createWatch, keepWatching } from './watch';

const deal = { kind: 'job', businessId: 'b' } as const;
const source = (id: string, rows: () => Row[] = () => []) => {
  const read = vi.fn(async () => rows());
  return { id, read } satisfies Source;
};
const start = (sources: Source[], shelves: Shelf[] = [], visible = () => true, seen: Seen = {}) => {
  const heard: Fresh[][] = [], save = vi.fn(), stop = new AbortController();
  const watch = createWatch({ sources, shelves, seen, signal: stop.signal, visible, save, announce: fresh => { heard.push(fresh); } });
  return { watch, heard, save, stop, seen };
};

describe('one pass', () => {
  it('records on the first read and announces what arrives afterwards', async () => {
    const rows: Row[] = [{ key: 'a', state: 'open', deal }];
    const { watch, heard, save } = start([source('offers', () => rows)]);
    await watch.pass(true);
    expect(heard).toEqual([]);
    rows.unshift({ key: 'b', state: 'open', deal });
    await watch.pass(false);
    expect(heard.map(fresh => fresh.map(row => row.key))).toEqual([['b']]);
    expect(save).toHaveBeenCalledTimes(2);
  });
  it('announces a few records of one read, the newest last, and the rest on the next', async () => {
    let rows: Row[] = [];
    const { watch, heard } = start([source('offers', () => rows)]);
    await watch.pass(true);
    rows = ['e', 'd', 'c', 'b', 'a'].map(key => ({ key, state: 'open', deal }));
    for (let turn = 0; turn < 3; turn++) await watch.pass(false);
    expect(heard.map(fresh => fresh.map(row => row.key))).toEqual([['a', 'b', 'c'], ['d', 'e']]);
  });
  it('ends a pass only when its news is written, and does not rest a source whose news failed', async () => {
    let rows: Row[] = [], fail: (error: Error) => void = () => {};
    const offers = source('offers', () => rows);
    const announce = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    const watch = createWatch({
      sources: [offers], shelves: [], seen: {}, signal: new AbortController().signal, visible: () => true, save: () => {}, announce,
    });
    await watch.pass(true);
    rows = [{ key: 'a', state: 'open', deal }];
    let ended = false;
    const pass = watch.pass(false).then(() => { ended = true; });
    await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(1));
    expect(ended).toBe(false);
    fail(new Error('could not write'));
    await pass;
    await watch.pass(false);
    expect(offers.read).toHaveBeenCalledTimes(3);
  });
  it('lets a hidden tab record new sources only, then reads everything when it is opened', async () => {
    let open = false;
    const offers = source('offers');
    const { watch } = start([offers], [], () => open);
    await watch.pass(true);
    await watch.pass(false);
    expect(offers.read).toHaveBeenCalledTimes(1);
    open = true;
    await watch.pass(true);
    expect(offers.read).toHaveBeenCalledTimes(2);
  });
  it('rests a refused source and goes on reading the others', async () => {
    const refused = { id: 'jobs', read: vi.fn(async (): Promise<Row[]> => { throw Object.assign(new Error('no'), { status: 403 }); }) };
    const offers = source('offers');
    const { watch } = start([refused, offers]);
    for (let turn = 0; turn < 20; turn++) await watch.pass(false);
    expect(refused.read).toHaveBeenCalledTimes(1);
    expect(offers.read).toHaveBeenCalledTimes(20);
    await watch.pass(false);
    expect(refused.read).toHaveBeenCalledTimes(2);
  });
  it('backs off further after each failure', async () => {
    const failing = { id: 'offers', read: vi.fn(async (): Promise<Row[]> => { throw Object.assign(new Error('down'), { status: 503 }); }) };
    const { watch } = start([failing]);
    const readOn: number[] = [];
    for (let turn = 1; turn <= 20; turn++) {
      const before = failing.read.mock.calls.length;
      await watch.pass(false);
      if (failing.read.mock.calls.length > before) readOn.push(turn);
    }
    expect(readOn).toEqual([1, 3, 7, 15]);
  });
  it('reads every watch once, then a few per pass in turn', async () => {
    const watches = Array.from({ length: 20 }, (_, at) => source(`stock:${at}`));
    const list = vi.fn(async () => watches);
    const { watch } = start([], [{ id: 'stock', list }]);
    await watch.pass(true);
    expect(watches.every(item => item.read.mock.calls.length === 1)).toBe(true);
    for (let turn = 0; turn < 5; turn++) await watch.pass(false);
    expect(watches.map(item => item.read.mock.calls.length).reduce((sum, calls) => sum + calls)).toBe(20 + 5 * 8);
    expect(watches.every(item => item.read.mock.calls.length === 3)).toBe(true);
    expect(list).toHaveBeenCalledTimes(2);
  });
  it('reads at most four sources at a time', async () => {
    let running = 0, most = 0;
    const slow = Array.from({ length: 11 }, (_, at) => ({
      id: `s${at}`, read: async (): Promise<Row[]> => { most = Math.max(most, ++running); await Promise.resolve(); running--; return []; },
    }));
    await start(slow).watch.pass(true);
    expect(most).toBe(4);
  });
  it('writes nothing once the tab has stopped watching', async () => {
    const offers = source('offers');
    const { watch, save, stop, seen } = start([offers]);
    offers.read.mockImplementationOnce(async () => { stop.abort(); return []; });
    await watch.pass(true);
    expect(save).not.toHaveBeenCalled();
    expect(seen).toEqual({});
  });
});

describe('the rhythm', () => {
  afterEach(() => vi.useRealTimers());
  const page = () => {
    const target = new EventTarget();
    const state = { visibilityState: 'visible' as DocumentVisibilityState };
    return Object.assign(state, {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      change(next: DocumentVisibilityState) { state.visibilityState = next; target.dispatchEvent(new Event('visibilitychange')); },
    });
  };
  it('reads in full at once, again after each pause, and in full on return to the tab', async () => {
    vi.useFakeTimers();
    const pass = vi.fn<(full: boolean) => Promise<void>>(async () => {}), stop = new AbortController(), tab = page();
    keepWatching(pass, { signal: stop.signal, page: tab, pause: 3000 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(pass.mock.calls).toEqual([[true], [false]]);
    tab.change('hidden');
    tab.change('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(pass.mock.calls.at(-1)).toEqual([true]);
    stop.abort();
    tab.change('visible');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pass).toHaveBeenCalledTimes(3);
  });
  it('never runs two passes together, and keeps a return that happened meanwhile', async () => {
    vi.useFakeTimers();
    let finish = () => {};
    const pass = vi.fn<(full: boolean) => Promise<void>>(() => new Promise<void>(resolve => { finish = resolve; })), tab = page();
    const stop = new AbortController();
    keepWatching(pass, { signal: stop.signal, page: tab, pause: 3000 });
    tab.change('visible');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pass).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(pass.mock.calls).toEqual([[true], [true]]);
    stop.abort();
    finish();
  });
});
