import { expect, test } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';
import { openAtRest } from '../visual/at-rest';

/** The sample badge follows the listing's own flag, on the card and on the watch page, and nowhere else. */
for (const locale of ['en', 'ar'] as const) {
  test(`only a flagged listing carries the sample badge (${locale})`, async ({ page }) => {
    const sample = locale === 'en' ? 'Sample listing' : 'إعلان تجريبي';
    await serveCatalog(page, [listing(1, { demo: true }), listing(2, { title: 'Sample dial chronograph' })]);
    await openAtRest(page, `/${locale}/watches`);
    const cards = page.locator('.discovery-listing');
    await expect(cards.nth(0).getByText(sample, { exact: true })).toBeVisible();
    await expect(cards.nth(1).getByText(sample, { exact: true })).toHaveCount(0);
    await openAtRest(page, `/${locale}/watches/watch-1`);
    await expect(page.locator('.discovery-header-tags').getByText(sample, { exact: true })).toBeVisible();
    await openAtRest(page, `/${locale}/watches/watch-2`);
    await expect(page.locator('.discovery-header-tags').getByText(sample, { exact: true })).toHaveCount(0);
  });
}
