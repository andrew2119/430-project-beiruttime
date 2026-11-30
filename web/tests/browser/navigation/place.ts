import { expect, type Locator, type Page } from '@playwright/test';
import { reviewWatchDetail, reviewWatches } from '../../fixtures/worst-case';
import { finishTimedMotion, TRAY } from '../helpers/header-fold';

/**
 * Reading and leaving the content frame's place, for the return memory's specs
 * (shell/foundation/return-memory.tsx). The site scrolls inside the frame, never the
 * window, so a place is the frame's own scroll.
 */

export const frame = (page: Page) => page.locator(TRAY);
export const frameTop = (page: Page) => frame(page).evaluate((element) => Math.round(element.scrollTop));

/** Leave `target` in the middle of the frame, as a person reading down a list would,
 *  once the page rests: a scroll taken while it still rises in measures a moving card. */
export async function leaveAt(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  await finishTimedMotion(page);
  await target.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  // The recorder writes a place a moment after the last scroll.
  await page.waitForTimeout(300);
  return frameTop(page);
}

/** Where a part stands in the frame: the same part at the same height is the same place. */
export const placeOf = (target: Locator) =>
  target.evaluate((element) => Math.round(element.getBoundingClientRect().top - element.closest('main')!.getBoundingClientRect().top));

/** Press a control once the page rests, so the press never has to scroll to reach it. */
export async function pressAtRest(page: Page, control: Locator) {
  await expect(control).toBeVisible();
  await finishTimedMotion(page);
  await control.click();
}

/** The watches list's cards, and a watch page's back control and title. */
export const watchCards = (page: Page) => page.locator('a.discovery-listing-link');
export const backToWatches = (page: Page, locale: 'en' | 'ar' = 'en') =>
  page.locator('.bt-header-lead').getByRole('link', { name: locale === 'en' ? 'Back to watches' : 'العودة إلى الساعات', exact: true });
export const pageTitle = (page: Page) => page.locator('main h1#page-title');

/** The list's own address; a watch's page reads `LISTING/<id>`. */
export const LISTING = '/api/web/v1/catalog/v1/discovery/watches';

/** Enough watches to scroll through, answered at the list's own request, and each one's
 *  page: the review stack starts with an empty catalog. Every other read goes through. */
export async function stockWatches(page: Page, count = 24) {
  const [row] = reviewWatches('demo').items;
  const items = Array.from({ length: count }, (_, index) => ({ ...row, id: `place-watch-${index + 1}`, title: `${row.title} ${index + 1}` }));
  const list = { ...reviewWatches('demo'), items };
  await page.route((url) => url.pathname === LISTING || url.pathname.startsWith(`${LISTING}/`), (route) => {
    const rest = new URL(route.request().url()).pathname.slice(LISTING.length);
    const watch = items.find((item) => `/${item.id}` === rest);
    if (rest === '') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(list) });
    if (watch) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...reviewWatchDetail(), ...watch }) });
    return route.fallback();
  });
}

/** Open the watches list at `search` and wait for enough cards to scroll through. */
export async function openWatches(page: Page, search = '', locale: 'en' | 'ar' = 'en') {
  await stockWatches(page);
  await page.goto(`/${locale}/watches${search}`);
  await expect(watchCards(page).nth(8)).toBeVisible();
}
