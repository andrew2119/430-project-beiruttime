import { expect, type Page } from '@playwright/test';
import { finishTimedMotion, settleHeaderFold } from './header-fold';
import { PHONE_WIDTH } from '../visual/at-rest';

/**
 * Opening a page on a slow runner.
 *
 * A loaded runner can hold a page's main thread for seconds while the page
 * hydrates and reads its data, and a check that gives up in the default few
 * seconds reads that slow runner as a missing page. Opening a route waits for
 * the page's heading, its frame and the end of its loading for up to
 * ROUTE_OPEN_WAIT_MS each, which outlasts a held main thread with room to
 * spare, then brings the page to rest the way visual/at-rest.ts does.
 * tests/browser/routing/route-open-freeze.spec.ts holds a page's main thread
 * for six seconds and proves this helper waits it out.
 */

/** How long opening a route waits for each sign that the page has arrived. */
export const ROUTE_OPEN_WAIT_MS = 15_000;

/** The page heading inside the main region, which every page draws once it has arrived. */
export const PAGE_HEADING = '#main-content .bt-page h1';

/** Opens a route, proves it answered, and waits, long enough to outlast a held main thread, for it to arrive and rest. */
export async function openRoute(page: Page, path: string) {
  const response = await page.goto(path);
  expect(response?.status(), `${path} answers`).toBe(200);
  await expect(page.locator(PAGE_HEADING).first(), `${path} shows its heading`).toBeVisible({ timeout: ROUTE_OPEN_WAIT_MS });
  // The same frame visual/at-rest.ts waits for: the desktop rail, or the phone menu button.
  await page.waitForFunction(
    (phoneWidth) =>
      innerWidth <= phoneWidth
        ? !document.querySelector('.bt-shell-rail') && !!document.querySelector('.bt-shell-topbar button[aria-haspopup="dialog"]')
        : !!document.querySelector('.bt-shell-rail .bt-shell-navigation'),
    PHONE_WIDTH,
    { timeout: ROUTE_OPEN_WAIT_MS },
  );
  await expect(page.locator('.bt-page-wait'), `${path} finishes loading`).toHaveCount(0, { timeout: ROUTE_OPEN_WAIT_MS });
  await expect(page.locator('.bt-placeholder:visible'), `${path} replaces its placeholders`).toHaveCount(0, { timeout: ROUTE_OPEN_WAIT_MS });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await finishTimedMotion(page);
  await settleHeaderFold(page);
}
