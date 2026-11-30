import { expect, test, type Page } from '@playwright/test';
import { catalog, listing, serveCatalog } from '../fixtures/catalog';

/**
 * A page that opens while the connection is down asks again on its own when the connection returns.
 * The browser is offline before any of the app's code runs, so the app never hears the drop itself,
 * only the return: the watch list must then load its cards, and the rail's session notice must clear,
 * with no Try again pressed.
 */
const refresh = '/api/web/v1/identity/v1/accounts/refresh';
// Real cards only: while a read waits for the connection, the list shows loading placeholders built from the same card.
const cards = '.discovery-grid:not([role="status"]) .discovery-listing';

async function startOffline(page: Page) {
  const network = { up: false };
  await page.addInitScript(() => {
    const state = { up: false };
    Object.defineProperty(window, '__btNetwork', { value: state });
    Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => state.up });
  });
  await serveCatalog(page, [listing(1), listing(2), listing(3)]);
  // While the connection is down, the list and the session restore fail the way a dropped network fails them.
  await page.route((url) => url.pathname === catalog || url.pathname === refresh, (route) => network.up ? route.fallback() : route.abort('internetdisconnected'));
  return async function reconnect() {
    network.up = true;
    await page.evaluate(() => {
      (window as unknown as { __btNetwork: { up: boolean } }).__btNetwork.up = true;
      window.dispatchEvent(new Event('online'));
    });
  };
}

for (const locale of ['en', 'ar'] as const) {
  test(`the watch list and the session recheck when the connection returns (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const reconnect = await startOffline(page);
    await page.goto(`/${locale}/watches`);
    await expect(page.locator('#main-content h1').first()).toBeVisible();
    // The app has started and met the dropped connection: the offline card is up and no real card has loaded.
    await expect(page.locator('.bt-shell-connectivity')).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.locator(cards)).toHaveCount(0);

    await reconnect();
    await expect(page.locator('.bt-shell-connectivity')).toHaveCount(0);
    await expect(page.locator(cards), 'the list loads its cards with no button pressed').toHaveCount(3, { timeout: 10_000 });
    await expect(page.locator('#main-content [role="alert"]')).toHaveCount(0);
    await expect(page.locator('.bt-shell-rail .bt-shell-profile .bt-state'), 'the session notice clears with no button pressed').toHaveCount(0, { timeout: 10_000 });
    await page.screenshot({ path: test.info().outputPath(`reconnect-${locale}.png`) });
  });
}
