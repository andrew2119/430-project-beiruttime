import { expect, test } from '@playwright/test';
import { localePath } from '../fixtures/worst-case';
import { openRoute, PAGE_HEADING, ROUTE_OPEN_WAIT_MS } from '../helpers/route-open';

/**
 * Opening a route outlasts a held main thread. Once the page's first read
 * answers, its main thread is held for six seconds, the way a loaded runner can
 * hold it while a page hydrates. Opening the route must wait that out and still
 * find the page open, so a slow runner is never read as a missing page.
 */
const HOLD_MS = 6_000;

type Held = { __btHeldMs?: number };

test('opening a route waits out a main thread held for six seconds once its first read answers', async ({ page }) => {
  expect(ROUTE_OPEN_WAIT_MS, 'the wait outlasts the hold with room to spare').toBeGreaterThan(HOLD_MS + 5_000);
  test.setTimeout(ROUTE_OPEN_WAIT_MS * 2 + 30_000);
  await page.addInitScript((holdMs) => {
    const held = window as unknown as Held;
    const read = window.fetch.bind(window);
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const url = new URL(args[0] instanceof Request ? args[0].url : String(args[0]), location.href);
      try {
        return await read(...args);
      } finally {
        if (held.__btHeldMs === undefined && url.origin === location.origin && url.pathname.startsWith('/api/')) {
          const start = performance.now();
          while (performance.now() - start < holdMs) {
            // Hold the main thread: no event, frame or script runs until this ends.
          }
          held.__btHeldMs = performance.now() - start;
        }
      }
    };
  }, HOLD_MS);

  const started = Date.now();
  await openRoute(page, localePath('en', '/watches'));
  const elapsed = Date.now() - started;

  expect(await page.evaluate(() => (window as unknown as Held).__btHeldMs), 'the page read its data and its main thread was held').toBeGreaterThanOrEqual(HOLD_MS);
  expect(elapsed, 'opening the route waited through the hold').toBeGreaterThan(HOLD_MS);
  await expect(page.locator(PAGE_HEADING).first(), 'the page is open after the hold').toBeVisible();
});
