import { expect, test } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import { shot } from '../visual/shot';

/**
 * Census row F13, from the 30 Nov guest walk: on a phone the comparison showed one watch at a time,
 * its row labels broke apart letter by letter, and it had no price or sale-type row.
 * Two watches now sit side by side at 390, every label keeps whole words, and price and sale type lead the table.
 */
const COPY = {
  en: { open: 'Compare', table: 'Watches side by side', price: 'Price', mode: 'Sale type', fixed: 'Fixed price', auction: 'Auction', bidding: 'Auction: bidding details are on the watch page', amount: '4,200.00 USD', remove: 'Remove' },
  ar: { open: 'قارن', table: 'الساعات جنباً إلى جنب', price: 'السعر', mode: 'نوع البيع', fixed: 'سعر ثابت', auction: 'مزاد', bidding: 'مزاد: تفاصيل المزايدة في صفحة الساعة', amount: '', remove: 'إزالة' },
} as const;

for (const locale of ['en', 'ar'] as const) for (const screen of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`two compared watches show price and sale type side by side (${locale}, ${screen.width} wide)`, async ({ page }) => {
  const t = COPY[locale];
  await page.setViewportSize(screen);
  await serveCatalog(page, [listing(1), listing(2, { sale_mode: 'auction', price: null, ends_at: '2026-12-20T18:00:00Z' })]);
  await openWatches(page, `/${locale}/watches`);
  const boxes = page.locator('.discovery-listing').getByRole('checkbox');
  for (const index of [0, 1]) await boxes.nth(index).check();
  await page.locator('.discovery-compare-tray').getByRole('button', { name: t.open, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: t.table });
  const rows = dialog.locator('tbody tr');
  await expect(rows.nth(0).getByRole('rowheader')).toHaveText(t.price);
  await expect(rows.nth(1).getByRole('rowheader')).toHaveText(t.mode);
  await expect(rows.nth(1).getByRole('cell')).toHaveText([t.fixed, t.auction]);
  await expect(rows.nth(0).getByRole('cell').nth(1)).toHaveText(t.bidding);
  if (t.amount) await expect(rows.nth(0).getByRole('cell').nth(0)).toHaveText(t.amount);
  // Both watch columns are inside the visible part of the table, with no sideways scrolling needed.
  const region = await dialog.locator('table').evaluate((table) => {
    // The visible part is what every surrounding box up to the window leaves of the table.
    let left = -Infinity, right = Infinity;
    for (let around = table.parentElement; around; around = around.parentElement) {
      const box = around.getBoundingClientRect();
      left = Math.max(left, box.left);
      right = Math.min(right, box.right);
      if (around.getAttribute('role') === 'dialog') break;
    }
    return [...table.querySelectorAll('thead th')].map((cell) => {
      const own = cell.getBoundingClientRect();
      return own.left >= left - 1 && own.right <= right + 1;
    });
  });
  expect(region).toEqual([true, true, true]);
  // A label that keeps whole words never needs more room than its column gives it.
  const overflowing = await dialog.locator('tbody th[scope="row"]').evaluateAll((cells) => cells.filter((cell) => cell.scrollWidth > cell.clientWidth + 1).map((cell) => cell.textContent));
  expect(overflowing).toEqual([]);
  // The narrow watch columns once cut the remove label short; the visible word now fits its button.
  const removers = dialog.locator('tfoot button');
  await expect(removers).toHaveText([t.remove, t.remove]);
  expect(await removers.evaluateAll((buttons) => buttons.filter((button) => button.scrollWidth > button.clientWidth + 1).length)).toBe(0);
  await shot(page, `census-f13-compare-phone-${locale}-${screen.width}`);
});
