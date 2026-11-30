import { test, expect, type Page } from '@playwright/test';
import { finishTimedMotion } from '../helpers/header-fold';

/**
 * With reduced motion every page settles: nothing on the document clock keeps
 * running once it has loaded (a motion tied to the scroll position does not move
 * by itself). And waiting for finite motion to end never hangs, on a page too
 * short to scroll or at the top of one that can.
 */

const ROUTES = ['/en', '/en/watches', '/en/about', '/ar/watches', '/internal/components'];
/** Far longer than any finite beat; a wait still pending by then is a hang. */
const SETTLE_BOUND_MS = 5_000;

const running = (page: Page) => page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'running' && animation.timeline instanceof DocumentTimeline && !document.querySelector('.bt-spin, [aria-busy="true"]')).length);

for (const path of ROUTES) {
  test(`${path} settles with reduced motion`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(path);
    await expect(page.locator('#main-content')).toBeVisible();
    await expect.poll(() => running(page)).toBe(0);
  });
}

for (const size of [{ width: 1440, height: 2400 }, { width: 390, height: 480 }]) {
  test(`waiting for finite motion ends at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/en/about');
    await expect(page.locator('#main-content')).toBeVisible();
    const started = Date.now();
    await finishTimedMotion(page);
    expect(Date.now() - started).toBeLessThan(SETTLE_BOUND_MS);
  });
}
