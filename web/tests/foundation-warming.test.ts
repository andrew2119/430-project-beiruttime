import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURE_CONTRACTS, PAGE_CONTRACTS } from '../shell/foundation/page-registry';
import { PAGES, PAGE_LOADERS, pageFor, type PageEntry, type WarmDepth } from '../lib/page-speed/pages';
import { FIRST_IDLE_MS, waitForFirstIdle } from '../lib/page-speed/running';
import { createReadScope, type ReadScope } from '../lib/page-speed/scope';

const FEATURES = join(__dirname, '../features');
const kindOf = (entry: PageEntry) => 'warm' in entry ? 'never' : 'own' in entry ? 'own' : entry.reads ? 'reads' : 'code';

describe('the page table', () => {
  it('holds every feature that declares its pages, and each route once', () => {
    const declared = readdirSync(FEATURES).filter(name => existsSync(join(FEATURES, name, 'delivery-contract.json'))).sort();
    expect(Object.keys(FEATURE_CONTRACTS).sort()).toEqual(declared);
    const routes = PAGES.map(entry => entry.route);
    expect(new Set(routes).size).toBe(routes.length);
    expect(routes.sort()).toEqual(PAGE_CONTRACTS.map(page => page.route).sort());
  });

  it('names the pages whose own view still asks its reads', () => {
    expect(PAGES.filter(entry => kindOf(entry) === 'own').map(entry => entry.route).sort()).toEqual([
      '/business/contacts', '/business/job-changes', '/business/membership', '/business/review-history', '/business/work',
      '/cancellations', '/care/cleaning', '/care/fit', '/care/reduction', '/inbox', '/operations/audit', '/operations/inspections',
      '/operations/verification', '/passports/[passport_id]', '/questions', '/seller/payout-recipient', '/seller/verification',
    ]);
  });

  it('warms the public pages from their own reads, and says why for every page it does not', () => {
    expect(PAGES.filter(entry => kindOf(entry) === 'reads').map(entry => entry.route).sort())
      .toEqual(['/business', '/internal/page', '/sellers/[id]', '/services', '/watches', '/watches/[id]']);
    for (const entry of PAGES) if ('why' in entry) expect(entry.why.length, entry.route).toBeGreaterThan(20);
    expect(kindOf(pageFor('/')!.entry)).toBe('never');
  });

  it('loads each read from a reads row, as a function', async () => {
    const reads = new Set(PAGE_CONTRACTS.filter(page => page.kind === 'reads').map(page => page.read));
    for (const [id, load] of Object.entries(PAGE_LOADERS)) {
      expect(reads.has(id), id).toBe(true);
      expect(typeof await load(), id).toBe('function');
    }
  });
});

describe('matching an address', () => {
  it('finds the page in either language with its params, query and no fragment', () => {
    const match = pageFor('/en/watches/AB-3?from=list#history')!;
    expect(match.entry.route).toBe('/watches/[id]');
    expect(match.params).toEqual({id: 'AB-3'});
    expect(match.query.get('from')).toBe('list');
    expect(match.address).toBe('/en/watches/AB-3?from=list');
    expect(pageFor('/ar/watches/AB-3')!.entry.route).toBe('/watches/[id]');
    expect(pageFor('/en/watches/A%20B')!.params).toEqual({id: 'A B'});
    expect(pageFor('/ar/watches')!.entry.route).toBe('/watches');
  });

  it('prefers a written part over a named one', () => {
    expect(pageFor('/en/business/contacts')!.entry.route).toBe('/business/contacts');
    expect(pageFor('/en/business')!.entry.route).toBe('/business');
  });

  it('knows pages that read nothing of their own', () => {
    const about = pageFor('/en/about')!.entry;
    expect(kindOf(about)).toBe('code');
  });

  it('refuses what is no page of this site', () => {
    for (const address of ['/en/nowhere', 'https://example.test/en/watches', '//example.test/en/watches', '/en\\watches', '/en/watches/%E0%A4%A', '/en/watches/a b'])
      expect(pageFor(address), address).toBeNull();
  });
});

describe('the first idle moment', () => {
  afterEach(() => {vi.useRealTimers();});
  it('waits for the idle callback where there is one', () => {
    const ready = vi.fn();
    let idle: (() => void) | undefined;
    const requestIdleCallback = vi.fn((run: () => void, {timeout}: {timeout: number}) => {expect(timeout).toBe(FIRST_IDLE_MS);idle = run;});
    waitForFirstIdle({requestIdleCallback} as unknown as Window, ready);
    expect(ready).not.toHaveBeenCalled();
    idle!();
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it('without one, takes the task after load, bounded, and only once', () => {
    vi.useFakeTimers();
    const view = Object.assign(new EventTarget(), {document: {readyState: 'loading'}, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms)});
    const ready = vi.fn();
    waitForFirstIdle(view as unknown as Window, ready);
    vi.advanceTimersByTime(100);
    expect(ready).not.toHaveBeenCalled();
    view.dispatchEvent(new Event('load'));
    vi.advanceTimersByTime(0);
    expect(ready).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(FIRST_IDLE_MS);
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it('without one, never waits past the bound for a slow load', () => {
    vi.useFakeTimers();
    const view = Object.assign(new EventTarget(), {document: {readyState: 'loading'}, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms)});
    const ready = vi.fn();
    waitForFirstIdle(view as unknown as Window, ready);
    vi.advanceTimersByTime(FIRST_IDLE_MS);
    expect(ready).toHaveBeenCalledTimes(1);
    view.dispatchEvent(new Event('load'));
    vi.advanceTimersByTime(0);
    expect(ready).toHaveBeenCalledTimes(1);
  });
});

describe('warming the public pages', () => {
  let scope: ReadScope, asked: string[];
  const SELLER = '00000000-0000-4000-8000-0000000000aa';
  beforeEach(() => {
    scope = createReadScope('public:guest');
    asked = [];
    vi.stubGlobal('fetch', async (path: string) => {
      asked.push(path);
      const body = /\/discovery\/watches\/[^/?]+$/.test(path) ? {id: 'AB-3', brand: 'rolex', seller: {id: SELLER}} : {};
      return new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});
    });
  });
  afterEach(() => {scope.clear();vi.unstubAllGlobals();});

  async function warm(address: string, depth: WarmDepth) {
    const match = pageFor(address)!;
    if (!('reads' in match.entry) || !match.entry.reads) throw new Error(`${address} has no reads`);
    const reads = await match.entry.reads();
    await reads({scope, person: null, route: match.entry.route, params: match.params, query: match.query, depth});
    return asked.map(path => path.replace(/^\/api\/web\/v1/, ''));
  }

  it('asks the Watches list for the address search', async () => {
    const paths = await warm('/en/watches?brand=rolex', 'glance');
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/^\/catalog\/v1\/discovery\/watches\?/);
    expect(paths[0]).toContain('brand=rolex');
  });

  it('asks a listing alone on a glance', async () => {
    expect(await warm('/en/watches/AB-3', 'glance')).toEqual(['/catalog/v1/discovery/watches/AB-3']);
  });

  it('asks a listing, then its seller and similar watches, on an open', async () => {
    const paths = await warm('/ar/watches/AB-3', 'open');
    expect(paths[0]).toBe('/catalog/v1/discovery/watches/AB-3');
    const rest = paths.slice(1);
    expect(rest.some(path => /^\/catalog\/v1\/discovery\/watches\?.*brand=rolex/.test(path))).toBe(true);
    expect(rest.some(path => path.startsWith(`/catalog/v1/discovery/watches?seller_id=${SELLER}`))).toBe(true);
    expect(paths).toHaveLength(3);
  });

  it('asks the next questions from the held listing, never twice', async () => {
    await warm('/en/watches/AB-3', 'glance');
    asked = [];
    const paths = await warm('/en/watches/AB-3', 'open');
    expect(paths).toHaveLength(2);
    expect(paths.every(path => path.startsWith('/catalog/v1/discovery/watches?'))).toBe(true);
  });

  it('asks the seller profile', async () => {
    const paths = await warm(`/en/sellers/${SELLER}`, 'glance');
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(new RegExp(`^/identity/public-profiles/${SELLER}\\?page=1&operation_id=`));
  });

  it('asks the first page of Business', async () => {
    const paths = await warm('/en/business', 'glance');
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/\/v2\/businesses\?page=1&page_size=25$/);
  });

  it('asks Services for the purpose and the business the address names', async () => {
    const business = '00000000-0000-4000-8000-0000000000bb';
    const paths = await warm(`/en/services?purpose=customization&business=${business}`, 'open');
    expect(paths.sort()).toEqual([
      `/service-operations/v1/directory/businesses/${business}`,
      '/service-operations/v1/directory/businesses?purpose=customization',
    ]);
  });

  it('asks nothing for a scope that has closed', async () => {
    scope.clear();
    expect(await warm('/en/business', 'open')).toEqual([]);
  });
});
