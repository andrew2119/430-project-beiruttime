import { expect, test } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';
import { openAtRest } from '../visual/at-rest';

/** Copying a search link copies these exact filters and says so in a toast. */
test('copy search link puts the filtered address on the clipboard and confirms it', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium lets a test read the clipboard');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await serveCatalog(page, [listing(1)]);
  await openAtRest(page, '/en/watches?brand=Atelier&sort=price_asc');
  await page.getByRole('button', { name: 'Copy search link' }).click();
  await expect(page.getByText('Search link copied')).toBeVisible();
  const copied = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  expect(copied.pathname).toBe('/en/watches');
  expect(copied.searchParams.get('brand')).toBe('Atelier');
  expect(copied.searchParams.get('sort')).toBe('price_asc');
});
test('a copy the browser refuses says so', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) } }); });
  await serveCatalog(page, [listing(1)]);
  await openAtRest(page, '/ar/watches');
  await page.locator('.discovery-results-head').getByRole('button').click();
  await expect(page.locator('[data-bt-toast-region]').getByText('تعذّر نسخ الرابط')).toBeVisible();
});
