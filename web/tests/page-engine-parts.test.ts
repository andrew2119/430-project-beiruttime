import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InfiniteQueryObserver, QueryClient, QueryObserver, type InfiniteData, type QueryKey } from '@tanstack/react-query';
import { watchSettle } from '../lib/page-speed/settle';
import { glanceArea, watchGlanceAreas } from '../lib/page-speed/areas';
import { onViewShown, viewShown } from '../lib/page-speed/shown';
import { definePagedRead, pagedOptionsFor } from '../lib/page-speed/definition';
import { warmPagedRead } from '../lib/page-speed/paged';
import { createReadScope, type ReadScope } from '../lib/page-speed/scope';
import { SETTLE_MS } from '../lib/page-speed/policy';
import { BACKGROUND_LOAD } from '../lib/background-load';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {resolve = done;});
  return {promise, resolve};
}

describe('the page on screen settling', () => {
  let client: QueryClient, arrivals: ((list: {getEntries: () => {startTime: number; duration: number}[]}) => void) | null;
  let view: EventTarget, doc: {readyState: string; defaultView: EventTarget};
  const now = () => Date.now();
  const settle = () => watchSettle(client, {now, doc: doc as unknown as Document});
  const arrive = (end: number) => arrivals?.({getEntries: () => [{startTime: end - 10, duration: 10}]});
  beforeEach(() => {
    vi.useFakeTimers();
    client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    view = new EventTarget();
    doc = {readyState: 'complete', defaultView: view};
    arrivals = null;
    vi.stubGlobal('PerformanceObserver', class {
      constructor(run: typeof arrivals) {arrivals = run;}
      observe() {}
      disconnect() {arrivals = null;}
    });
  });
  afterEach(() => {client.clear();vi.useRealTimers();vi.unstubAllGlobals();});

  it('waits for the document to finish loading, then one quiet window', () => {
    doc.readyState = 'loading';
    const watch = settle(), run = vi.fn();
    watch.after(run);
    vi.advanceTimersByTime(SETTLE_MS * 2);
    expect(run).not.toHaveBeenCalled();
    view.dispatchEvent(new Event('load'));
    vi.advanceTimersByTime(SETTLE_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it('runs once nothing has arrived for the window, and at once after it', () => {
    const watch = settle(), first = vi.fn(), later = vi.fn();
    watch.after(first);
    vi.advanceTimersByTime(SETTLE_MS - 1);
    expect(first).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first).toHaveBeenCalledTimes(1);
    watch.after(later);
    expect(later).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it('waits while a read the page shows is on the way, and counts the window from its answer', async () => {
    const answer = deferred<number>();
    const page = new QueryObserver(client, {queryKey: ['page'], queryFn: () => answer.promise});
    const release = page.subscribe(() => {});
    const watch = settle(), run = vi.fn();
    watch.after(run);
    vi.advanceTimersByTime(SETTLE_MS * 5);
    expect(run).not.toHaveBeenCalled();
    answer.resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(SETTLE_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    release();
    watch.stop();
  });

  it('never waits for a background load or a warm nobody shows', async () => {
    const dock = new QueryObserver(client, {queryKey: ['dock'], queryFn: () => new Promise<number>(() => {}), meta: BACKGROUND_LOAD});
    const release = dock.subscribe(() => {});
    void client.prefetchQuery({queryKey: ['warm'], queryFn: () => new Promise<number>(() => {})});
    const watch = settle(), run = vi.fn();
    watch.after(run);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(run).toHaveBeenCalledTimes(1);
    release();
    watch.stop();
  });

  it('waits for a read the page shows even when a background viewer of it drew last', () => {
    const ask = () => new Promise<number>(() => {});
    const page = new QueryObserver(client, {queryKey: ['shared'], queryFn: ask});
    const dock = new QueryObserver(client, {queryKey: ['shared'], queryFn: ask, meta: BACKGROUND_LOAD});
    const releasePage = page.subscribe(() => {}), releaseDock = dock.subscribe(() => {});
    const watch = settle(), run = vi.fn();
    watch.after(run);
    vi.advanceTimersByTime(SETTLE_MS * 5);
    expect(run).not.toHaveBeenCalled();
    releasePage();
    vi.advanceTimersByTime(SETTLE_MS);
    expect(run).toHaveBeenCalledTimes(1);
    releaseDock();
    watch.stop();
  });

  it('waits again for whatever still arrives over the network', () => {
    const watch = settle(), run = vi.fn();
    watch.after(run);
    vi.advanceTimersByTime(SETTLE_MS - 100);
    arrive(now());
    vi.advanceTimersByTime(SETTLE_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it('runs nothing it was told to drop, and nothing once stopped', () => {
    const watch = settle(), dropped = vi.fn(), stopped = vi.fn();
    watch.after(dropped)();
    watch.after(stopped);
    watch.stop();
    vi.advanceTimersByTime(SETTLE_MS * 2);
    expect(dropped).not.toHaveBeenCalled();
    expect(stopped).not.toHaveBeenCalled();
    expect(arrivals).toBeNull();
  });

  it('still settles where the browser keeps no resource timings', () => {
    vi.stubGlobal('PerformanceObserver', undefined);
    const watch = settle(), run = vi.fn();
    watch.after(run);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(run).toHaveBeenCalledTimes(1);
    watch.stop();
  });
});

describe('glance areas', () => {
  const area = () => ({}) as Element;
  it('shows the watcher an area drawn before it started', () => {
    const early = area(), release = glanceArea(early)!;
    const watch = watchGlanceAreas(() => {});
    expect(watch.areas.has(early)).toBe(true);
    release();
    watch.stop();
  });

  it('tells the watcher when an area is drawn later, and when one is taken away', () => {
    const changed = vi.fn(), watch = watchGlanceAreas(changed), later = area();
    const release = glanceArea(later)!;
    expect(changed).toHaveBeenCalledTimes(1);
    expect(watch.areas.has(later)).toBe(true);
    release();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(watch.areas.has(later)).toBe(false);
    watch.stop();
  });

  it('takes nothing for a missing element', () => {
    const changed = vi.fn(), watch = watchGlanceAreas(changed);
    expect(glanceArea(null)).toBeUndefined();
    expect(changed).not.toHaveBeenCalled();
    watch.stop();
  });

  it('stops telling a watcher that has stopped, and keeps the newer one', () => {
    const older = vi.fn(), first = watchGlanceAreas(older);
    const newer = vi.fn(), second = watchGlanceAreas(newer);
    first.stop();
    const release = glanceArea(area())!;
    expect(older).not.toHaveBeenCalled();
    expect(newer).toHaveBeenCalledTimes(1);
    second.stop();
    release();
    expect(newer).toHaveBeenCalledTimes(1);
  });
});

describe('the view-shown signal', () => {
  it('does nothing when nobody is listening', () => {
    expect(() => viewShown()).not.toThrow();
  });

  it('reaches the listener once for each view shown, until it lets go', () => {
    const run = vi.fn(), release = onViewShown(run);
    viewShown();
    viewShown();
    expect(run).toHaveBeenCalledTimes(2);
    release();
    viewShown();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps the newer listener when an older one lets go late', () => {
    const older = vi.fn(), newer = vi.fn();
    const releaseOlder = onViewShown(older);
    const releaseNewer = onViewShown(newer);
    releaseOlder();
    viewShown();
    expect(older).not.toHaveBeenCalled();
    expect(newer).toHaveBeenCalledTimes(1);
    releaseNewer();
  });
});

describe('a paged read', () => {
  type Page = {items: string[]; next?: number};
  let scope: ReadScope;
  const pages: Record<string, Page[]> = {one: [{items: ['a'], next: 1}, {items: ['b']}], two: [{items: ['c']}]};
  const ask = vi.fn(async (_signal: AbortSignal, page: number, filter: string) => pages[filter][page]);
  const read = definePagedRead({key: (filter: string) => ['listing', filter], ask, first: 0, next: (page: Page) => page.next, warm: 'safe'});
  beforeEach(() => {scope = createReadScope('person:a');ask.mockClear();});
  afterEach(() => scope.clear());

  function observe(filter: string) {
    return new InfiniteQueryObserver<Page, Error, InfiniteData<Page, number>, QueryKey, number>(scope.client, pagedOptionsFor(scope, read(filter)));
  }

  it('asked ahead, holds the first page the list draws, and the next page waits for the list', async () => {
    expect(await warmPagedRead(scope, read('one'))).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
    const list = observe('one'), release = list.subscribe(() => {});
    expect(list.getCurrentResult().data?.pages).toEqual([pages.one[0]]);
    expect(list.getCurrentResult().hasNextPage).toBe(true);
    await list.fetchNextPage();
    expect(list.getCurrentResult().data?.pages).toEqual(pages.one);
    expect(list.getCurrentResult().hasNextPage).toBe(false);
    expect(ask).toHaveBeenCalledTimes(2);
    release();
  });

  it('is not asked ahead twice while its first page is held', async () => {
    await warmPagedRead(scope, read('one'));
    await warmPagedRead(scope, read('one'));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks nothing ahead once the scope has closed', async () => {
    scope.clear();
    expect(await warmPagedRead(scope, read('one'))).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
});
