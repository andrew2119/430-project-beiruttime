import { expect, test } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';

/**
 * A guest whose Watches page was fetched ahead follows the link after the connection drops.
 * The app keeps the navigation itself instead of a full page load, so it must show one clear offline state,
 * and the watch list must arrive by itself when the connection comes back.
 */
// Real cards only: while a read waits, the list shows loading placeholders built from the same card.
const cards = '.discovery-grid:not([role="status"]) .discovery-listing';
const WORDS = {
  en: { watches: 'Watches', waiting: 'The watches will show here when the connection returns.' },
  ar: { watches: 'الساعات', waiting: 'ستظهر الساعات هنا عند عودة الاتصال.' },
} as const;
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

test.use({ serviceWorkers: 'allow' });

for (const locale of ['en', 'ar'] as const) {
  for (const size of SIZES) {
    test(`a fetched-ahead watch list shows one offline state and returns with the connection (${locale} ${size.width})`, async ({ page, context, browserName }) => {
      test.skip(browserName !== 'chromium', 'the worker is driven through Chromium only');
      await page.setViewportSize(size);
      await serveCatalog(page, [listing(1), listing(2), listing(3)]);
      const fetchedAhead = page.waitForResponse((response) => !!response.request().headers()['next-router-prefetch'] && new URL(response.url()).pathname.startsWith(`/${locale}/watches`), { timeout: 15_000 });
      await page.goto(`/${locale}/help`);
      await page.evaluate(async () => {
        const workers = navigator.serviceWorker; await workers.ready;
        if (!workers.controller) await new Promise<void>((resolve) => workers.addEventListener('controllerchange', () => resolve(), { once: true }));
      });
      await fetchedAhead;
      // Every part of the Watches page is held before the drop, so the click needs no network.
      await page.waitForLoadState('networkidle');

      await context.setOffline(true);
      await page.getByRole('link', { name: WORDS[locale].watches, exact: true }).filter({ visible: true }).first().click();
      await expect(page, 'the app opens the held page itself').toHaveURL(new RegExp(`/${locale}/watches$`));
      await expect(page.locator('.bt-shell-connectivity'), 'the app says the connection is down').toBeVisible();
      await page.waitForTimeout(3000);
      await page.screenshot({ path: test.info().outputPath(`offline-${locale}-${size.width}.png`) });
      await expect.soft(page.locator('#main-content [aria-busy="true"], #main-content .discovery-grid[role="status"]'), 'nothing claims the list is on its way while offline').toHaveCount(0);
      await expect.soft(page.getByRole('heading', { name: WORDS[locale].waiting, exact: true }), 'the list says it waits for the connection').toBeVisible();

      await context.setOffline(false);
      await expect(page.locator(cards), 'the watch list returns with no button pressed').toHaveCount(3, { timeout: 15_000 });
      await expect(page.locator('.bt-shell-connectivity')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: WORDS[locale].waiting, exact: true })).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/${locale}/watches$`));
      await page.screenshot({ path: test.info().outputPath(`returned-${locale}-${size.width}.png`) });
    });
  }
}
