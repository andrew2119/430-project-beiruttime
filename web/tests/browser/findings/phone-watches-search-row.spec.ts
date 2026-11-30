import { expect, test } from '@playwright/test';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';

/**
 * On a 390 wide phone the Watches search label spans the row above the box, so
 * it never folds into a narrow column, and the box keeps most of the row
 * beside the search button.
 */

for (const locale of ['en', 'ar'] as const) {
  test(`the phone search row keeps its label whole and its box wide (${locale})`, async ({ browser, baseURL }) => {
    const t = locale === 'ar' ? ar : en;
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    try {
      await page.goto(`/${locale}/watches`);
      const row = page.locator('.discovery-search-row').first();
      await expect(row).toBeVisible();
      const label = row.locator('.bt-field-label');
      const box = row.locator('input[name="q"]');
      const button = row.getByRole('button', { name: t.apply, exact: true });
      const [labelBox, inputBox, buttonBox, rowBox] = await Promise.all([label.boundingBox(), box.boundingBox(), button.boundingBox(), row.boundingBox()]);
      expect(labelBox!.width, 'the label spans the row').toBeGreaterThan(rowBox!.width - 2);
      const lines = await label.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
      });
      expect(lines, 'the label folds onto at most two lines').toBeLessThanOrEqual(2);
      expect(Math.abs(inputBox!.y + inputBox!.height - (buttonBox!.y + buttonBox!.height)), 'box and button share a row').toBeLessThan(2);
      expect(inputBox!.width, 'the box holds its placeholder').toBeGreaterThan(rowBox!.width * 0.6);
    } finally {
      await context.close();
    }
  });
}
