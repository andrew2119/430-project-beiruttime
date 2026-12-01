import { expect, test, type Page } from '@playwright/test';

/**
 * A text field under 16px makes a phone browser zoom the page when the field
 * takes focus. The floor in styles/base.css covers every narrow screen and
 * every touch-first screen, so a large phone or a tablet held sideways (932 by
 * 430, wider than 48rem) keeps it too. A desktop with a mouse keeps the 14px
 * control size.
 */

const PAGES = ['/en/watches', '/ar/watches'] as const;
const FIELDS = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit]):not([type=hidden]):visible, select:visible, textarea:visible';

async function fieldSizes(page: Page, path: string) {
  await page.goto(path);
  // The fields are read once the page has drawn its search, not the moment loading ends.
  await expect(page.getByRole('search').locator('input[name="q"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const fields = await page.locator(FIELDS).all();
  return Promise.all(fields.map(field => field.evaluate(node => parseFloat(getComputedStyle(node).fontSize))));
}

test.describe('a touch screen held sideways', () => {
  test.use({ viewport: { width: 932, height: 430 }, hasTouch: true, isMobile: true });
  for (const path of PAGES) test(`${path} keeps the 16px field floor`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Touch emulation with a mobile viewport is Chromium only');
    const sizes = await fieldSizes(page, path);
    expect(await page.evaluate(() => ({
      wide: innerWidth > 48 * parseFloat(getComputedStyle(document.documentElement).fontSize),
      touch: matchMedia('(pointer: coarse)').matches,
    }))).toEqual({ wide: true, touch: true });
    expect(sizes.length, 'the page draws a field').toBeGreaterThan(0);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(16);
  });
});

test.describe('a phone held upright', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  for (const path of PAGES) test(`${path} keeps the 16px field floor`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Touch emulation with a mobile viewport is Chromium only');
    const sizes = await fieldSizes(page, path);
    expect(sizes.length, 'the page draws a field').toBeGreaterThan(0);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(16);
  });
});

test.describe('a desktop with a mouse', () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });
  for (const path of PAGES) test(`${path} keeps the 14px control size`, async ({ page }) => {
    const sizes = await fieldSizes(page, path);
    expect(await page.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(true);
    expect(sizes.length, 'the page draws a field').toBeGreaterThan(0);
    for (const size of sizes) expect(size).toBeLessThan(16);
  });
});
