import { test, expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * FE-08: one page header. Each page shows its title first and the description
 * under it, with no small label above the title, one level-one heading, and any
 * tabs inside the header. The Inbox header waits on its own page interface.
 */

/** Every row is read in both languages, both themes, on a desk and on a phone. */
const ROWS = (['en', 'ar'] as const).flatMap(locale => (['light', 'dark'] as const).flatMap(theme =>
  ([[1440, 900], [390, 844]] as const).map(([width, height]) => ({ locale, theme, width, height, phone: width < 800 }))));
type Row = (typeof ROWS)[number];
async function open(page: Page, context: BrowserContext, baseURL: string | undefined, row: Row, path: string) {
  await context.addCookies([{ name: 'bt-theme', value: row.theme, url: baseURL!, sameSite: 'Lax' }]);
  await page.setViewportSize({ width: row.width, height: row.height });
  await page.goto(`/${row.locale}${path}`);
}

const PAGES = ['/about', '/settings', '/account', '/help', '/services', '/business', '/offers'];

for (const row of ROWS) {
  for (const path of PAGES) {
    const label = `${path} ${row.locale} ${row.theme} ${row.width}x${row.height}`;
    test(`one header with the title first and its description under it (${label})`, async ({ page, context, baseURL }) => {
      await open(page, context, baseURL, row, path);
      const header = page.locator('.hx-head').first();
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(header.locator('h1')).toBeVisible();
      await expect(header.locator('.hx-lead > :not(.bt-back-control)')).toHaveCount(0);
      const description = header.locator('.hx-count');
      if (await description.count()) {
        // The header can still be arriving: measure the description once it is on screen.
        await expect(description.first()).toBeVisible();
        const [title, under] = await Promise.all([header.locator('h1').boundingBox(), description.first().boundingBox()]);
        expect(under!.y).toBeGreaterThanOrEqual(title!.y + title!.height - 1);
      }
    });
  }
}
