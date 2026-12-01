import { expect, type Page } from '@playwright/test';
import { finishTimedMotion, settleHeaderFold } from '../helpers/header-fold';

/**
 * A page at rest: what a person sees once the page has finished arriving.
 *
 * Whatever is read or drawn while a page is still moving lands part of a pixel
 * off and differs from one load to the next, so every visual and computed
 * check waits for rest first. Rest is:
 * - the shell's frame is drawn: the page heading inside the main region, the
 *   desktop rail or the phone menu button for the screen's width, and the
 *   fonts loaded (the same frame tests/foundation/browser-matrix.js waits for);
 * - no page is still loading: no `.bt-page-wait` and no visible `.bt-placeholder` (every Skeleton and RowSkeleton bar carries it);
 * - every finite time-based motion has ended (a page's arrival, a section's
 *   arrival and a row's entrance all run on the document timeline);
 * - the pinned header's fold matches the tray's scroll.
 */

/** The shell's breakpoint: at or under this width the phone frame is drawn. */
export const PHONE_WIDTH = 850;

/**
 * The page heading inside the main region, which every page draws once it has
 * arrived: the foundation frame's title, or the shared page header's title on
 * pages that lay themselves out without that frame (Watches, watch detail).
 */
export const PAGE_HEADING = '#main-content :is(.bt-page h1, h1.hx-title)';

/** Waits for the shell's frame, the way the foundation browser matrix does. */
export async function waitForFrame(page: Page) {
  await expect(page.locator(PAGE_HEADING).first()).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate((phoneWidth) =>
          innerWidth <= phoneWidth
            ? !document.querySelector('.bt-shell-rail') && !!document.querySelector('.bt-shell-topbar button[aria-haspopup="dialog"]')
            : !!document.querySelector('.bt-shell-rail .bt-shell-navigation'),
        PHONE_WIDTH),
      { message: 'the navigation for this screen width is drawn' },
    )
    .toBe(true);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** Waits until the page has finished loading and moving. */
export async function settleAtRest(page: Page) {
  await expect(page.locator('.bt-page-wait')).toHaveCount(0);
  await expect(page.locator('.bt-placeholder:visible')).toHaveCount(0);
  // A title row is drawn one-line until hydrated code measures it; a streamed part can hydrate late.
  await expect(page.locator('.hx-titlerow:visible:not([data-bt-fit-ready])')).toHaveCount(0);
  await finishTimedMotion(page);
  await settleHeaderFold(page);
}

/** Opens a route, proves it answered, and waits for it to come to rest. */
export async function openAtRest(page: Page, path: string) {
  const response = await page.goto(path);
  expect(response?.status(), `${path} answers`).toBe(200);
  await waitForFrame(page);
  await settleAtRest(page);
}
