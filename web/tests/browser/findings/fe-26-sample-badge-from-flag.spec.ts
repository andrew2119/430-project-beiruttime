import { expect, test } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';

/** The sample badge follows the listing's own flag, on the card and on the watch page, and nowhere else. */
for (const locale of ['en', 'ar'] as const) {
  test(`only a flagged listing carries the sample badge (${locale})`, async ({ page }) => {
    // The badge reads the page's own words, so a copy change cannot pass for a missing badge.
    const sample = (locale === 'en' ? en : ar).demo;
    await serveCatalog(page, [listing(1, { demo: true }), listing(2, { title: 'Sample dial chronograph' })]);
    await openWatches(page, `/${locale}/watches`);
    const cards = page.locator('.discovery-listing');
    await expect(cards.nth(0).getByText(sample, { exact: true })).toBeVisible();
    await expect(cards.nth(1).getByText(sample, { exact: true })).toHaveCount(0);
    await openWatches(page, `/${locale}/watches/watch-1`);
    await expect(page.locator('.discovery-header-tags').getByText(sample, { exact: true })).toBeVisible();
    await openWatches(page, `/${locale}/watches/watch-2`);
    await expect(page.locator('.discovery-header-tags').getByText(sample, { exact: true })).toHaveCount(0);
  });
}
