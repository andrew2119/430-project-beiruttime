import { expect, test } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import { shot } from '../visual/shot';

/**
 * Census row F11, from the 30 Nov guest walk: the Watches cards named a real business the demo presents
 * without the "not affiliated" note that the watch page and the comparison already carry.
 * A private seller's card never carries it.
 */
const NOTE = { en: 'Demo profile, not affiliated', ar: 'ملف تجريبي، بلا ارتباط رسمي' } as const;

for (const locale of ['en', 'ar'] as const) for (const screen of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a presented business on a watch card says it is a demo profile (${locale}, ${screen.width} wide)`, async ({ page }) => {
  await page.setViewportSize(screen);
  await serveCatalog(page, [listing(1), listing(2)], {
    detail: (item) => ({ seller: item.id === 'watch-1'
      ? { display_name: 'Watch Me Lebanon', kind: 'dealer', completed_sales: 4, joined_at: null }
      : { display_name: 'Rami', kind: 'private', completed_sales: 1, joined_at: null } }),
  });
  await openWatches(page, `/${locale}/watches`);
  const sellers = page.locator('.discovery-listing-seller');
  await expect(sellers.nth(0)).toContainText('Watch Me Lebanon');
  await expect(sellers.nth(0)).toContainText(NOTE[locale]);
  await expect(sellers.nth(1)).not.toContainText(NOTE[locale]);
  await shot(page, `census-f11-card-demo-profile-${locale}-${screen.width}`);
});
