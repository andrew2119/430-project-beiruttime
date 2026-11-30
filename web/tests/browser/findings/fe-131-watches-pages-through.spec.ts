import { expect, test } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import { shot } from '../visual/shot';

/**
 * A shared Watches address keeps its dollar range and sort on every page: the visitor pages
 * forward and back through the matching watches, and each page asks the collection for the
 * same criteria. Census row F11; the demo had too few watches to try paging by hand.
 */
const firstPage = [1, 2, 3, 4].map((n) => listing(n, { price: { amount: `${3000 - n * 100}.00`, currency: 'USD' } }));
const secondPage = [5, 6].map((n) => listing(n, { price: { amount: `${3000 - n * 100}.00`, currency: 'USD' } }));
const shared = '/en/watches?q=diver&min_price=200&max_price=3000&sort=price_desc';

for (const screen of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a shared search pages forward and back with its criteria (${screen.width} wide)`, async ({ page }) => {
  await page.setViewportSize(screen);
  const asked: URLSearchParams[] = [];
  await serveCatalog(page, [...firstPage, ...secondPage], {
    list: (url) => {
      asked.push(url.searchParams);
      const second = url.searchParams.get('cursor') === 'page-2';
      return { status: 200, body: { items: second ? secondPage : firstPage, next_cursor: second ? null : 'page-2', total: 6, server_time: new Date().toISOString() } };
    },
  });
  await openWatches(page, shared);
  const cards = page.locator('.discovery-listing');
  await expect(cards).toHaveCount(4);
  await expect(page.getByRole('status').filter({ hasText: 'Total matching watches' })).toContainText('6');
  const paging = page.locator('nav.discovery-pagination');
  await expect(paging.getByRole('link', { name: 'Back to first page' })).toHaveCount(0);
  await paging.getByRole('link', { name: 'Next watches' }).scrollIntoViewIfNeeded();
  await shot(page, `census-f11-watches-page-1-${screen.width}`);

  await paging.getByRole('link', { name: 'Next watches' }).click();
  await expect(page).toHaveURL(/[?&]cursor=page-2/);
  const second = new URL(page.url()).searchParams;
  expect(second.get('q')).toBe('diver');
  expect([second.get('min_price'), second.get('max_price'), second.get('sort')]).toEqual(['200', '3000', 'price_desc']);
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText('Steel diver 5');
  await expect(paging.getByRole('link', { name: 'Next watches' })).toHaveCount(0);
  await expect(paging.getByRole('link', { name: 'Back to first page' })).toBeVisible();
  await paging.scrollIntoViewIfNeeded();
  await shot(page, `census-f11-watches-page-2-${screen.width}`);

  await paging.getByRole('link', { name: 'Back to first page' }).click();
  await expect(cards).toHaveCount(4);
  expect(new URL(page.url()).searchParams.has('cursor')).toBe(false);
  // Every page asked the collection for the same dollar range, in cents, and the same order.
  expect(asked.length).toBeGreaterThanOrEqual(3);
  for (const params of asked) expect([params.get('q'), params.get('min_minor'), params.get('max_minor'), params.get('sort')]).toEqual(['diver', '20000', '300000', 'price_desc']);
});
