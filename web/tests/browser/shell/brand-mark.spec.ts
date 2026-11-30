import { test, expect } from '@playwright/test';

/**
 * The watch mark at the sizes a person meets it: in the sidebar header on a
 * computer, in the top bar on a phone, and as the browser and home-screen icon.
 * Each case saves a picture at real size.
 */
const SIZES = [
  { name: 'computer', bar: '.bt-shell-rail', use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false } },
  { name: 'phone', bar: '.bt-shell-topbar', use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
] as const;

for (const size of SIZES) test.describe(size.name, () => {
  test.use(size.use);
  for (const locale of ['en', 'ar'] as const) for (const theme of ['light', 'dark'] as const) {
    test(`the header mark at real size (${locale} ${theme})`, async ({ page, context, baseURL }) => {
      await context.addCookies([{ name: 'bt-theme', value: theme, url: baseURL!, sameSite: 'Lax' }]);
      await page.goto(`/${locale}/help`);
      const brand = page.locator(`${size.bar} .bt-shell-brand`);
      const mark = brand.locator('.bt-brand-mark');
      await expect(mark).toBeVisible();
      const box = await mark.boundingBox();
      expect([Math.round(box!.width), Math.round(box!.height)]).toEqual([43, 32]);
      const around = (await brand.boundingBox())!;
      await page.screenshot({ path: test.info().outputPath(`mark-${size.name}-${locale}-${theme}.png`),
        clip: { x: Math.max(0, around.x - 8), y: Math.max(0, around.y - 8), width: Math.min(around.width + 16, size.use.viewport.width - Math.max(0, around.x - 8)), height: around.height + 16 } });
    });
  }
});

test('the browser icon at tab, bookmark and home-screen size', async ({ page }) => {
  await page.goto('/en/help');
  const href = await page.locator('link[rel="icon"]').getAttribute('href');
  await page.evaluate(async source => {
    const row = document.createElement('div');
    row.id = 'icon-sizes';
    Object.assign(row.style, { position: 'fixed', insetBlockStart: '0', insetInlineStart: '0', zIndex: '2147483647', display: 'flex', gap: '16px', alignItems: 'center', padding: '16px', background: '#ffffff' });
    for (const size of [16, 32, 48, 180]) {
      const image = new Image(size, size);
      image.src = source;
      await image.decode();
      row.append(image);
    }
    document.body.append(row);
  }, href!);
  await page.locator('#icon-sizes').screenshot({ path: test.info().outputPath('mark-icon-sizes.png') });
});
