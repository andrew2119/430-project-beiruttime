import { expect, test, type Browser, type TestInfo } from '@playwright/test';

/**
 * Pictures of the live site as a guest sees it today, for the side-by-side comparison with the new
 * screens. Each picture is the first screen of the page at the gallery's own sizes: desktop
 * 1440x900, and phone 390x844 at pixel ratio 3, English, light theme. Nothing is signed in, typed
 * or sent; the pages are only opened and pictured.
 */
const LIVE = 'https://web-production-9ed5e.up.railway.app';
const SIZES = [
  { name: '1440', options: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  { name: '390', options: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
] as const;

async function picture(browser: Browser, info: TestInfo, screen: string, size: (typeof SIZES)[number], path: () => Promise<string>) {
  const context = await browser.newContext({ ...size.options, colorScheme: 'light', locale: 'en-US', serviceWorkers: 'block' });
  await context.addCookies([
    { name: 'bt-theme', value: 'light', url: LIVE, sameSite: 'Lax' },
    { name: 'bt-locale', value: 'en', url: LIVE, sameSite: 'Lax' },
  ]);
  const page = await context.newPage();
  try {
    const address = await path();
    const answer = await page.goto(`${LIVE}${address}`, { waitUntil: 'load', timeout: 60_000 });
    expect(answer?.status(), `${address} answers`).toBeLessThan(400);
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1_500);
    const file = info.outputPath(`live-${screen}-${size.name}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    await info.attach(`live-${screen}-${size.name}`, { path: file, contentType: 'image/png' });
  } finally {
    await context.close();
  }
}

/** The first watch a guest can open from Watches today. */
async function firstWatch(browser: Browser) {
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  try {
    await page.goto(`${LIVE}/en/watches`, { waitUntil: 'load', timeout: 60_000 });
    const card = page.locator('a[href^="/en/watches/"]').first();
    await expect(card).toBeAttached({ timeout: 30_000 });
    return new URL((await card.getAttribute('href'))!, LIVE).pathname;
  } finally {
    await context.close();
  }
}

test.describe('the live site today, as a guest', () => {
  test.beforeEach(({ browserName }, info) => {
    test.skip(browserName !== 'chromium' || info.project.name !== 'desktop-chromium', 'pictured once, at both sizes, from the desktop run');
  });
  test.setTimeout(240_000);

  for (const size of SIZES) {
    test(`Watches at ${size.name}`, async ({ browser }, info) => {
      await picture(browser, info, 'watches', size, async () => '/en/watches');
    });
    test(`one watch at ${size.name}`, async ({ browser }, info) => {
      await picture(browser, info, 'watch', size, () => firstWatch(browser));
    });
    test(`Personalize at ${size.name}`, async ({ browser }, info) => {
      await picture(browser, info, 'personalize', size, async () => '/en/customize');
    });
    test(`Auction policy at ${size.name}`, async ({ browser }, info) => {
      await picture(browser, info, 'auction-policy', size, async () => '/en/auction-policy');
    });
  }
});
