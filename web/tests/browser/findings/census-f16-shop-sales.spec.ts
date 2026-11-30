import { expect, test } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';
import { serveSellerPage } from '../fixtures/seller-page';
import { copy } from '../../../features/seller-profile/copy';

/**
 * F16: the shop page said completed sales were not shown yet. It now lists each released demo sale by watch name and
 * date, with a short demo note, and never shows a buyer or a price.
 */
const SHOP = '5a39864f-1ad9-5383-9a7b-d4f2e2425f0e';
const NAME = 'Watch Me Lebanon';
const SOLD = listing(1, { title: 'Rolex Datejust 36', sale_state: 'sold' });
const sales: { listing_id: string; released_at: string }[] = [
  { listing_id: String(SOLD.id), released_at: '2026-11-29T15:20:00Z' },
  { listing_id: 'watch-gone', released_at: '2026-11-20T09:00:00Z' },
];

for (const [locale, t] of [['en', copy.en], ['ar', copy.ar]] as const) {
  for (const [size, viewport] of [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]] as const) {
    test(`a shop page lists its completed sales by watch and date (${locale}, ${size})`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      // The sold watch keeps its public record but is no longer on sale.
      await serveCatalog(page, [SOLD], { list: () => ({ status: 200, body: { items: [], next_cursor: null, server_time: '2026-11-30T07:00:00Z' } }) });
      await serveSellerPage(page, SHOP, NAME, 'dealer');
      await page.route(`**/api/web/v1/orders/v1/sellers/${SHOP}/completed-sales`, route =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ simulated: true, items: sales }) }));
      await page.goto(`/${locale}/sellers/${SHOP}`);
      const history = page.getByRole('region', { name: t.history });
      await expect(history.getByRole('heading', { level: 3, name: new RegExp(t.sales) })).toBeVisible();
      const lines = history.locator('.seller-sale');
      await expect(lines).toHaveCount(2);
      await expect(lines.nth(0).getByRole('link', { name: String(SOLD.title) })).toHaveAttribute('href', `/${locale}/watches/${SOLD.id}`);
      await expect(lines.nth(0).locator('time')).toHaveAttribute('datetime', sales[0].released_at);
      await expect(lines.nth(1)).toContainText(t.saleUnnamed);
      await expect(lines.nth(1).getByRole('link')).toHaveCount(0);
      await expect(history.getByText(t.salesDemo)).toBeVisible();
      await expect(history).not.toContainText(/not shown here yet|لا تُعرض المبيعات/);
      // No price reaches the sales list, in either script.
      await expect(history.locator('.seller-sales')).not.toContainText(/\$|USD|4,?200|دولار/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await history.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `test-results/shots/${info.project.name}/f16-shop-sales-${locale}-${size}.png`, fullPage: true });
    });
  }

  test(`a shop with no completed sale says so, and a failed read offers a retry (${locale})`, async ({ page }, info) => {
    await serveCatalog(page, []);
    await serveSellerPage(page, SHOP, NAME, 'dealer');
    let fail = true;
    await page.route(`**/api/web/v1/orders/v1/sellers/${SHOP}/completed-sales`, route => fail
      ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', request_id: 'f16' } }) })
      : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ simulated: true, items: [] }) }));
    await page.goto(`/${locale}/sellers/${SHOP}`);
    const history = page.getByRole('region', { name: t.history });
    await expect(history.getByText(t.salesFailed)).toBeVisible();
    await page.screenshot({ path: `test-results/shots/${info.project.name}/f16-shop-sales-failed-${locale}.png`, fullPage: true });
    fail = false;
    await history.getByRole('button', { name: t.retry, exact: true }).click();
    await expect(history.getByText(t.salesNone)).toBeVisible();
  });
}
