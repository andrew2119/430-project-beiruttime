import { expect, test, type Browser } from '@playwright/test';

/**
 * Every screen marks exactly one destination as the current one, the row of the page you are on:
 * the sidebar at desktop width, the bottom bar on a phone (a page that has no place in the bar
 * marks More). Nothing else in the shell reads as current: not the account foot, not a second row.
 */
const SIZES = [
  { name: 'desktop', options: { viewport: { width: 1440, height: 900 } }, marks: '.bt-shell-navigation [aria-current="page"]' },
  { name: 'phone', options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
    marks: '.bt-shell-dock [aria-current="page"], .bt-shell-dock .bt-shell-dock-menu-current' },
] as const;

const SCREENS = [
  { name: 'Watches', path: '/en/watches', row: '/en/watches' },
  { name: 'Personalize', path: '/en/customize', row: '/en/customize' },
  { name: 'Auction policy', path: '/en/auction-policy', row: '/en/auction-policy' },
] as const;

async function open(browser: Browser, baseURL: string, size: (typeof SIZES)[number], path: string) {
  const context = await browser.newContext({ ...size.options, baseURL, colorScheme: 'light' });
  await context.addCookies([{ name: 'bt-theme', value: 'light', url: baseURL, sameSite: 'Lax' }]);
  const page = await context.newPage();
  await page.goto(path);
  await expect(page.locator('main').first()).toBeVisible();
  return { context, page };
}

test.describe('one current destination', () => {
  test.beforeEach(({ browserName }, info) => {
    test.skip(browserName !== 'chromium' || info.project.name !== 'desktop-chromium', 'both sizes are checked from the desktop run');
  });

  for (const size of SIZES) {
    for (const screen of SCREENS) {
      test(`${screen.name} marks one destination on the ${size.name}`, async ({ browser, baseURL }) => {
        const { context, page } = await open(browser, baseURL!, size, screen.path);
        try {
          const marked = page.locator(size.marks);
          await expect(marked).toHaveCount(1);
          if (size.name === 'desktop') await expect(marked).toHaveAttribute('href', screen.row);
          await expect(page.locator('.bt-destination-foot[aria-current="page"]')).toHaveCount(0);
        } finally {
          await context.close();
        }
      });
    }

    test(`a watch's own page keeps Watches as the one destination on the ${size.name}`, async ({ browser, baseURL }) => {
      const { context, page } = await open(browser, baseURL!, size, '/en/watches');
      try {
        const card = page.locator('main a[href^="/en/watches/"]').first();
        await card.waitFor({ state: 'attached', timeout: 20_000 }).catch(() => undefined);
        test.skip(await card.count() === 0, 'no watch is listed on this stack');
        await page.goto(new URL((await card.getAttribute('href'))!, baseURL).pathname);
        const marked = page.locator(size.marks);
        await expect(marked).toHaveCount(1);
        if (size.name === 'desktop') await expect(marked).toHaveAttribute('href', '/en/watches');
      } finally {
        await context.close();
      }
    });
  }
});
