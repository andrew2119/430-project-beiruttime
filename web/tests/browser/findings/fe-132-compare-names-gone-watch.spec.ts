import { expect, test, type Page } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import { shot } from '../visual/shot';

/**
 * A compared watch that sells or leaves the collection is named in its column and in the tray,
 * with a visible note instead of blank cells; the watches still for sale keep their facts.
 * Census row F13; the demo never showed what happens when one disappears.
 */
const COPY = {
  en: { open: 'Compare', table: 'Watches side by side', sold: 'Sold', gone: 'This watch is not available to view.', note: 'Not available to buy right now', count: '2 no longer available', seller: 'Dealer · Hamra Time House' },
  ar: { open: 'قارن', table: 'الساعات جنباً إلى جنب', sold: 'مباعة', gone: 'هذه الساعة غير متاحة للعرض.', note: 'غير متاحة للشراء حالياً', count: '٢ لم تعد متاحة', seller: '' },
} as const;

async function chooseThree(page: Page, locale: 'en' | 'ar') {
  await openWatches(page, `/${locale}/watches`);
  const boxes = page.locator('.discovery-listing').getByRole('checkbox');
  for (const index of [0, 1, 2]) await boxes.nth(index).check();
}

for (const locale of ['en', 'ar'] as const) for (const screen of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a sold and a withdrawn watch are named while comparing (${locale}, ${screen.width} wide)`, async ({ page }) => {
  const t = COPY[locale];
  await page.setViewportSize(screen);
  const items = [1, 2, 3].map((n) => listing(n));
  // Watch 2 sold after the list was drawn; watch 3 left the collection.
  await serveCatalog(page, items, { detail: (item) => (item.id === 'watch-2' ? { sale_state: 'sold' } : {}) });
  await page.route((url) => url.pathname.endsWith('/discovery/watches/watch-3'), (route) => route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'not_found', request_id: 'test' } }) }));
  await chooseThree(page, locale);
  const tray = page.locator('.discovery-compare-tray');
  await expect(tray.getByText(t.count, { exact: true })).toBeVisible();
  await tray.getByRole('button', { name: t.open, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: t.table });
  await expect(dialog.getByRole('columnheader')).toHaveCount(4);
  await expect(dialog.getByRole('columnheader').nth(2)).toContainText(t.sold);
  await expect(dialog.getByRole('columnheader').nth(3)).toContainText(t.gone);
  const notes = dialog.locator('.discovery-compare-gone .notice');
  await expect(notes).toHaveCount(2);
  for (const index of [0, 1]) await expect(notes.nth(index)).toContainText(t.note);
  // The watch still for sale keeps all five facts, and every column can still be removed.
  await expect(dialog.locator('tbody tr').first().locator('td')).toHaveCount(3);
  if (t.seller) await expect(dialog.getByRole('cell', { name: t.seller })).toHaveCount(1);
  await expect(dialog.locator('tfoot button')).toHaveCount(3);
  await shot(page, `census-f13-compare-gone-${locale}-${screen.width}`);
});

test('a watch that sells while the table is open changes to a named note by itself', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const sold = new Set<string>();
  const items = [1, 2].map((n) => listing(n));
  await serveCatalog(page, items, { detail: (item) => (sold.has(item.id) ? { sale_state: 'sold' } : {}) });
  await openWatches(page, '/en/watches');
  const boxes = page.locator('.discovery-listing').getByRole('checkbox');
  for (const index of [0, 1]) await boxes.nth(index).check();
  await page.locator('.discovery-compare-tray').getByRole('button', { name: 'Compare', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Watches side by side' });
  await expect(dialog.getByRole('cell', { name: 'Dealer · Hamra Time House' })).toHaveCount(2);
  sold.add('watch-2');
  // The open table checks availability again on its own, about every fifteen seconds.
  await expect(dialog.locator('.discovery-compare-gone .notice')).toBeVisible({ timeout: 25_000 });
  await expect(dialog.getByRole('columnheader').nth(2)).toContainText('Sold');
  await expect(dialog.getByRole('cell', { name: 'Dealer · Hamra Time House' })).toHaveCount(1);
});
