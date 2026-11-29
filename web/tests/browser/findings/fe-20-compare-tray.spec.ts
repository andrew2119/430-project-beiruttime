import { expect, test } from '@playwright/test';
import { listing, serveCatalog } from '../fixtures/catalog';
import { openAtRest } from '../visual/at-rest';

/** Chosen watches gather in a tray; the tray opens them side by side and gives focus back on close. */
for (const screen of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`the compare tray counts, caps at three and opens a side-by-side table (${screen.width} wide)`, async ({ page }) => {
  await page.setViewportSize(screen);
  await serveCatalog(page, [1, 2, 3, 4].map((n) => listing(n)));
  await openAtRest(page, '/en/watches');
  const boxes = page.locator('.discovery-listing').getByRole('checkbox');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  const tray = page.locator('.discovery-compare-tray');
  await expect(tray).toContainText('2 of 3 selected');
  await boxes.nth(2).check();
  await expect(boxes.nth(3)).toBeDisabled();
  const open = tray.getByRole('button', { name: 'Compare' });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Watches side by side' });
  await expect(dialog.getByRole('columnheader')).toHaveCount(4);
  for (const row of ['Year', 'Reference', 'Condition', 'Documents', 'Seller']) await expect(dialog.getByRole('rowheader', { name: row })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'Dealer · Hamra Time House' }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await tray.getByRole('button', { name: 'Clear' }).click();
  await expect(tray).toHaveCount(0);
});
test('the compare tray reads right to left in Arabic', async ({ page }) => {
  await serveCatalog(page, [1, 2].map((n) => listing(n)));
  await openAtRest(page, '/ar/watches');
  const boxes = page.locator('.discovery-listing').getByRole('checkbox');
  await boxes.nth(0).check();
  await expect(page.locator('.discovery-compare-tray')).toContainText('١ من ٣ محددة');
  await expect(page.locator('.discovery-compare-tray')).toHaveCSS('direction', 'rtl');
});
