import { test, expect } from '@playwright/test';
import { openRoute } from '../helpers/page-routes';

/**
 * The front of the marketplace is Watches.
 * The bare language addresses land there in the reader's language, and no Dashboard is
 * offered anywhere in the shell.
 */

const CASES = [
  { address: '/en', locale: 'en' },
  { address: '/en/', locale: 'en' },
  { address: '/ar', locale: 'ar' },
] as const;

for (const { address, locale } of CASES) {
  test(`${address} lands on Watches in ${locale}`, async ({ page }) => {
    await page.goto(address);
    await expect(page).toHaveURL(new RegExp(`/${locale}/watches$`));
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('main h1')).toBeVisible();
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  for (const locale of ['en', 'ar'] as const) {
    test(`no Dashboard is offered in ${locale} at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/${locale}/watches`);
      if (viewport.width <= 850) await page.getByRole('button', { name: locale === 'en' ? 'Open navigation' : 'افتح قائمة التنقل', exact: true }).click();
      const shell = page.locator('.bt-shell');
      await expect(shell.getByText(/dashboard/i)).toHaveCount(0);
      await expect(shell.getByText('لوحة التحكم')).toHaveCount(0);
      const bare = await page.locator('a[href]').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')).filter(href => href === '/' || href === '/en' || href === '/ar'));
      expect(bare, 'shell links go to a real page, not the bare address').toEqual([]);
    });
  }
}

test('the brand mark returns to Watches from any page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/about');
  await page.locator('.bt-shell-rail .bt-shell-brand').click();
  await expect(page).toHaveURL(/\/en\/watches$/);
});

// A guest's bare address answers in a stream, so it leaves twice: by the page's own redirect once
// the page runs, and by the one-second refresh the server writes as its fallback, counted from load.
// On a busy runner the page's move can come late, just as the refresh starts, and on Safari's engine
// it then interrupts the refresh's load ("Frame load interrupted"). Holding the page's main thread
// just after load for a length near the refresh's mark puts the page's move there.
const STALLS = Array.from({ length: 3 }, () => Array.from({ length: 21 }, (_, step) => 850 + step * 3)).flat();
test('the page walk opens the bare address on the page it lands on, when its move away starts as the refresh does', async ({ browser, baseURL }) => {
  test.setTimeout(600_000);
  for (const [round, stall] of STALLS.entries()) {
    await test.step(`round ${round + 1}: the page held ${stall}ms after load`, async () => {
      const context = await browser.newContext({ baseURL });
      await context.addInitScript(length => {
        if (location.pathname.replace(/\/$/, '') !== '/en') return;
        addEventListener('load', () => setTimeout(() => {
          const end = performance.now() + length;
          while (performance.now() < end);
        }, 0));
      }, stall);
      try {
        const page = await context.newPage();
        await openRoute(page, 'en', '/');
        await expect(page).toHaveURL(/\/en\/watches$/);
        expect(await page.evaluate(() => document.readyState)).toBe('complete');
        await expect(page.locator('main h1')).toBeVisible();
      } finally {
        await context.close();
      }
    });
  }
});
