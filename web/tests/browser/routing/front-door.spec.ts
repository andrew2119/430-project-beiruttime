import { test, expect } from '@playwright/test';

/**
 * The front of the marketplace is Watches.
 * The bare language addresses land there in the reader's language, and no Dashboard is
 * offered anywhere in the shell.
 */

const CASES = [
  { address: '/en', locale: 'en' },
  { address: '/en/', locale: 'en' },
  { address: '/ar', locale: 'ar' },
] as const;

for (const { address, locale } of CASES) {
  test(`${address} lands on Watches in ${locale}`, async ({ page }) => {
    await page.goto(address);
    await expect(page).toHaveURL(new RegExp(`/${locale}/watches$`));
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('main h1')).toBeVisible();
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  for (const locale of ['en', 'ar'] as const) {
    test(`no Dashboard is offered in ${locale} at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(`/${locale}/watches`);
      if (viewport.width <= 850) await page.getByRole('button', { name: locale === 'en' ? 'Open navigation' : 'افتح قائمة التنقل', exact: true }).click();
      const shell = page.locator('.bt-shell');
      await expect(shell.getByText(/dashboard/i)).toHaveCount(0);
      await expect(shell.getByText('لوحة التحكم')).toHaveCount(0);
      const bare = await page.locator('a[href]').evaluateAll(nodes => nodes.map(node => node.getAttribute('href')).filter(href => href === '/' || href === '/en' || href === '/ar'));
      expect(bare, 'shell links go to a real page, not the bare address').toEqual([]);
    });
  }
}

test('the brand mark returns to Watches from any page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en/about');
  await page.locator('.bt-shell-rail .bt-shell-brand').click();
  await expect(page).toHaveURL(/\/en\/watches$/);
});
