import { expect, test } from '@playwright/test';

/**
 * Measurement only: how long the watch list takes to show its cards, and how
 * long the loading blocks stay on screen, at 1440 and 390 wide.
 */

const RUNS = 10;
/** A watch card, or the list's settled empty or error panel (the test database may hold no watches). */
const LIST = 'main article, main .bt-state:not([data-kind=loading])';

declare global { interface Window { __timing: Record<string, number> } }

for (const width of [1440, 390]) {
  test(`watch cards timing at ${width}`, async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.addInitScript(() => {
      const timing: Record<string, number> = {};
      window.__timing = timing;
      const LIST = 'main article, main .bt-state:not([data-kind=loading])';
      const shown = (node: Element) => node.getClientRects().length > 0;
      const tick = () => {
        const now = performance.now();
        const waiting = !!document.querySelector('.bt-page-wait') || [...document.querySelectorAll('.bt-placeholder')].some(shown);
        if (waiting && timing.blocksFirst === undefined) timing.blocksFirst = now;
        if (timing.cards === undefined && [...document.querySelectorAll(LIST)].some(shown)) timing.cards = now;
        if (timing.blocksFirst !== undefined && !waiting && timing.blocksGone === undefined) timing.blocksGone = now;
        if (timing.cards === undefined || timing.blocksGone === undefined) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const rows: Record<string, number | null>[] = [];
    for (let run = 0; run < RUNS + 1; run++) {
      await page.goto('/en/watches');
      await expect(page.locator(LIST).first()).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(500);
      const row = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
        const fcp = performance.getEntriesByName('first-contentful-paint')[0];
        const t = window.__timing;
        return { cards: t.cards ?? null, blocksFirst: t.blocksFirst ?? null, blocksGone: t.blocksGone ?? null, load: nav?.loadEventEnd ?? null, fcp: fcp?.startTime ?? null };
      });
      if (run > 0) rows.push(row);
    }
    const median = (key: string) => {
      const values = rows.map(row => row[key]).filter((value): value is number => typeof value === 'number').sort((a, b) => a - b);
      return values.length ? Math.round(values[Math.floor(values.length / 2)]) : null;
    };
    const summary = { width, runs: rows.length, median: Object.fromEntries(['cards', 'blocksFirst', 'blocksGone', 'load', 'fcp'].map(key => [key, median(key)])), rows: rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value === null ? null : Math.round(value)]))) };
    console.log(`TIMING ${JSON.stringify(summary)}`);
    await testInfo.attach(`timing-${width}`, { body: JSON.stringify(summary, null, 1), contentType: 'text/plain' });
  });
}
