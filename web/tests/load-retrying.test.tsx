import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { LocaleContext } from '../shell/locale-context';
import { PageHeader } from '../shell/foundation/page';
import { BACKGROUND_LOAD, pageLoadRetrying, useLoadRetrying } from '../lib/page-speed/read';

/* The header says "Still trying to reach the server" only while one of the page's own
 * loads is being retried: never on a first try or a slow first load, never for a load
 * the shell runs beside the page, and the line gives way once a retry answers or the
 * tries are spent. */

const state = vi.hoisted(() => ({ client: true }));
// The browser's read of the store, not the server's (which is always quiet).
vi.mock('react', async () => {
  const real = await vi.importActual<typeof import('react')>('react');
  return { ...real, useSyncExternalStore: (subscribe: unknown, get: () => unknown, server: () => unknown) => (state.client ? get() : server()) };
});
vi.mock('next/navigation', () => ({ usePathname: () => '/en/watches', useRouter: () => ({ push: vi.fn() }) }));

const stops: Array<() => void> = [];
beforeEach(() => { vi.useFakeTimers(); state.client = true; });
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); });

// Each step is read at a set point of the query library's own clock, so a busy machine
// can never skip the state a step means to read.
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const watch = (client: QueryClient, queryKey: string[], load: () => Promise<string>, extra: { retryDelay?: number; meta?: typeof BACKGROUND_LOAD } = {}) => {
  const observer = new QueryObserver(client, { queryKey, queryFn: load, retry: 2, retryDelay: extra.retryDelay ?? 40, meta: extra.meta });
  const stop = observer.subscribe(() => {});
  stops.push(stop);
  return stop;
};
const retrying = (client: QueryClient) => pageLoadRetrying(client.getQueryCache());
const header = (client: QueryClient, locale: 'en' | 'ar' = 'en') => renderToStaticMarkup(
  <QueryClientProvider client={client}><LocaleContext.Provider value={locale}><PageHeader title="Watches"/></LocaleContext.Provider></QueryClientProvider>);

describe('the still-trying line', () => {
  it('stays quiet on a first try, even a slow one', async () => {
    const client = new QueryClient();
    watch(client, ['page'], () => new Promise(resolve => setTimeout(() => resolve('ok'), 60)));
    await wait(30);
    expect(retrying(client)).toBe(false);
    expect(header(client)).not.toContain('bt-header-retry');
    await wait(60);
    expect(client.getQueryState(['page'])?.status).toBe('success');
    expect(retrying(client)).toBe(false);
  });

  it('shows while a failed load is tried again, and goes once the tries are spent', async () => {
    const client = new QueryClient();
    watch(client, ['page'], () => Promise.reject(new Error('unreachable')));
    await wait(20);
    expect(retrying(client)).toBe(true);
    const html = header(client);
    expect(html).toContain('<p class="bt-header-retry" role="status">Still trying to reach the server</p>');
    expect(header(client, 'ar')).toContain('ما زلنا نحاول الوصول إلى الخادم');
    await wait(200);
    expect(client.getQueryState(['page'])?.status).toBe('error');
    expect(retrying(client)).toBe(false);
    expect(header(client)).not.toContain('bt-header-retry');
  });

  it('gives way as soon as a retry answers', async () => {
    const client = new QueryClient();
    let calls = 0;
    watch(client, ['page'], () => (++calls === 1 ? Promise.reject(new Error('blip')) : Promise.resolve('ok')));
    await wait(20);
    expect(retrying(client)).toBe(true);
    await wait(80);
    expect(retrying(client)).toBe(false);
  });

  it('never shows for a load the shell runs beside a page that has loaded', async () => {
    const client = new QueryClient();
    watch(client, ['page'], () => Promise.resolve('ok'));
    watch(client, ['navigation', 'count'], () => Promise.reject(new Error('unreachable')), { meta: BACKGROUND_LOAD });
    await wait(20);
    expect(client.getQueryState(['page'])?.status).toBe('success');
    const count = client.getQueryState(['navigation', 'count']);
    expect([count?.data, count?.fetchStatus, count?.fetchFailureCount]).toEqual([undefined, 'fetching', 1]);
    expect(retrying(client)).toBe(false);
    expect(header(client)).not.toContain('bt-header-retry');
  });

  it('counts a shell load as the page\'s own while the page watches it too, and gives it back when the page stops', async () => {
    const client = new QueryClient();
    const load = () => Promise.reject(new Error('unreachable'));
    watch(client, ['navigation', 'count'], load, { retryDelay: 200, meta: BACKGROUND_LOAD });
    await wait(20);
    expect(client.getQueryState(['navigation', 'count'])?.fetchFailureCount).toBe(1);
    expect(retrying(client)).toBe(false);
    const page = watch(client, ['navigation', 'count'], load, { retryDelay: 200 });
    expect(retrying(client)).toBe(true);
    page();
    expect(client.getQueryState(['navigation', 'count'])?.fetchStatus).toBe('fetching');
    expect(retrying(client)).toBe(false);
  });

  it('is quiet outside a query provider and in the server\'s first draw', async () => {
    function Bare() { return <p>{String(useLoadRetrying())}</p>; }
    expect(renderToStaticMarkup(<Bare/>)).toBe('<p>false</p>');
    const client = new QueryClient();
    watch(client, ['page'], () => Promise.reject(new Error('unreachable')));
    await wait(20);
    state.client = false;
    expect(header(client)).not.toContain('bt-header-retry');
  });
});
