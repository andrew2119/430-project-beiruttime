import { expect, test } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';

/** A filter the list cannot use is dropped and named once in plain words; the page never fails. */
for (const locale of ['en', 'ar'] as const) {
  test(`a linked filter the list cannot use is dropped with a plain notice (${locale})`, async ({ page }) => {
    await serveCatalog(page, [listing(1)]);
    await page.goto(`/${locale}/watches?sale_mode=offers&brand=Atelier`);
    await expect(page).toHaveURL(new RegExp(`/${locale}/watches\\?brand=Atelier$`));
    await expect(page.locator('.notice[role="status"]')).toHaveText(locale === 'en' ? 'That filter is not available.' : 'هذا الفلتر غير متاح.');
    await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveCount(0);
    await expect(page.locator('.discovery-listing')).toHaveCount(1);
  });
}
test('a filter the server refuses is taken out of the address and the search runs without it', async ({ page }) => {
  await serveCatalog(page, [listing(1)], {
    list: (url) => url.searchParams.has('location') ? { status: 422, body: { error: { code: 'validation_error', request_id: 'test', details: { fields: [{ path: 'query.location', code: 'unsupported' }] } } } } : null,
  });
  await page.goto('/en/watches?location=Tripoli&brand=Atelier');
  await expect(page).toHaveURL(/\/en\/watches\?brand=Atelier$/);
  await expect(page.locator('.notice[role="status"]')).toBeVisible();
  await expect(page.locator('[role="alert"]:not(#__next-route-announcer__)')).toHaveCount(0);
  await expect(page.locator('.discovery-listing')).toHaveCount(1);
});
