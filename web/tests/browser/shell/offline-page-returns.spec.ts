import { expect, test } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';

/**
 * A guest who follows a link while the connection is down gets the worker's full offline page.
 * When the connection comes back, that page returns to the page the guest asked for by itself,
 * with no Try again pressed.
 */
// Real cards only: while a read waits, the list shows loading placeholders built from the same card.
const cards = '.discovery-grid:not([role="status"]) .discovery-listing';
const WORDS = {
  en: { watches: 'Watches', offline: "You're offline" },
  ar: { watches: 'الساعات', offline: 'أنت غير متصل' },
} as const;
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }] as const;

test.use({ serviceWorkers: 'allow' });

for (const locale of ['en', 'ar'] as const) {
  for (const size of SIZES) {
    test(`the offline page returns to the watch list when the connection comes back (${locale} ${size.width})`, async ({ page, context, browserName }) => {
      test.skip(browserName !== 'chromium', 'the worker is driven through Chromium only');
      const words = WORDS[locale];
      await page.setViewportSize(size);
      await serveCatalog(page, [listing(1), listing(2), listing(3)]);
      // No route is fetched ahead of the click, so following the link while offline always falls back to a full page load.
      await page.route('**/*', (route) => route.request().headers()['next-router-prefetch'] ? route.abort() : route.fallback());
      await page.goto(`/${locale}/help`);
      await page.evaluate(async () => {
        const workers = navigator.serviceWorker; await workers.ready;
        if (!workers.controller) await new Promise<void>((resolve) => workers.addEventListener('controllerchange', () => resolve(), { once: true }));
      });

      await context.setOffline(true);
      await page.getByRole('link', { name: words.watches, exact: true }).filter({ visible: true }).first().click();
      const offline = page.getByRole('heading', { level: 1, name: words.offline, exact: true });
      await expect(offline, 'the worker answers the link with its offline page').toBeVisible({ timeout: 10_000 });
      await expect(page).toHaveURL(new RegExp(`/${locale}/watches$`));
      await page.screenshot({ path: test.info().outputPath(`offline-${locale}-${size.width}.png`) });

      await context.setOffline(false);
      await expect(page.locator(cards), 'the watch list returns with no button pressed').toHaveCount(3, { timeout: 15_000 });
      await expect(offline).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/${locale}/watches$`));
      await page.screenshot({ path: test.info().outputPath(`returned-${locale}-${size.width}.png`) });
    });
  }
}
