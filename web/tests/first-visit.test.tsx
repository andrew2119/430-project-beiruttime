import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

/* A page's header rises in on the page's first visit of the session only. The first
 * mount of a page in the tab's session answers true, every later mount answers false,
 * clearing the session's storage (signing out) starts it over, and a browser that
 * blocks storage still gets one arrival per page load. */

// A mount's effects run as it draws, so one draw is one whole visit.
vi.mock('react', async () => {
  const real = await vi.importActual<typeof import('react')>('react');
  return { ...real, useEffect: (effect: () => void) => { effect(); } };
});
vi.mock('next/navigation', () => ({ usePathname: () => '/en/watches', useRouter: () => ({ push: vi.fn() }) }));

const storage = () => {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), clear: () => items.clear() };
};
let session = storage();
beforeEach(() => { session = storage(); vi.stubGlobal('sessionStorage', session); });
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

/** Mount a probe of the hook for `page` and read its answer. */
async function visit(page: string) {
  const { useFirstVisitOfSession } = await import('../shell/foundation/page');
  function Probe() { return <i>{String(useFirstVisitOfSession(page))}</i>; }
  return renderToStaticMarkup(<Probe/>) === '<i>true</i>';
}

describe('a page\'s first visit of the session', () => {
  it('answers true on the first visit and false on every later one, page by page', async () => {
    expect(await visit('/en/watches')).toBe(true);
    expect(await visit('/en/watches')).toBe(false);
    expect(await visit('/en/watches')).toBe(false);
    expect(await visit('/en/sellers')).toBe(true);
  });

  it('keeps its record under the site\'s own name', async () => {
    await visit('/en/settings');
    expect(session.getItem('bt-visited:/en/settings')).toBe('1');
  });

  it('starts over once signing out clears the session\'s storage', async () => {
    await visit('/en/watches');
    session.clear();
    expect(await visit('/en/watches')).toBe(true);
  });

  it('keeps one arrival per page load when the browser blocks storage', async () => {
    const blocked = () => { throw new DOMException('blocked', 'SecurityError'); };
    vi.stubGlobal('sessionStorage', { getItem: blocked, setItem: blocked });
    expect(await visit('/en/watches')).toBe(true);
    expect(await visit('/en/watches')).toBe(false);
  });
});
