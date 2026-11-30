import { test, expect, type Page } from '@playwright/test';

/**
 * The theme switch cross-fades the whole document on the first click after a
 * load, exactly as on every later click: one snapshot, the new theme drawn under
 * it, and while it plays only the body and the cards pause their own colour
 * transitions. With reduced motion the theme changes in place.
 */

type Crossfades = { started: number; marked: number; paused: string[] };
declare global {
  interface Window { __crossfades?: Crossfades }
}

/** Counts every document snapshot from the first script on, before the app runs. */
async function countCrossfades(page: Page) {
  await page.addInitScript(() => {
    const record: Crossfades = { started: 0, marked: 0, paused: [] };
    window.__crossfades = record;
    const start = Document.prototype.startViewTransition;
    if (typeof start !== 'function') return;
    Document.prototype.startViewTransition = function (this: Document, ...args: Parameters<Document['startViewTransition']>) {
      record.started += 1;
      if (this.documentElement.hasAttribute('data-bt-theme-transition')) record.marked += 1;
      const transition = start.apply(this, args);
      void transition.ready.then(() => {
        const body = getComputedStyle(document.body).transitionProperty;
        const card = document.querySelector('.bt-card');
        record.paused = [body, card ? getComputedStyle(card).transitionProperty : 'none'];
      }, () => undefined);
      return transition;
    };
  });
}

const supported = (page: Page) => page.evaluate(() => typeof document.startViewTransition === 'function');
const reduced = (page: Page) => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
const theme = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);
const crossfades = (page: Page) => page.evaluate(() => window.__crossfades!);

// The rail's footer carries the switch on a wide screen.
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test('the first theme click after a load is one cross-fade, as later clicks are', async ({ page }) => {
  await countCrossfades(page);
  await page.goto('/en/watches');
  // The option that is not current: each click picks the other theme.
  const toggle = page.locator('.bt-theme-switch').first().locator('.bt-segment-item:not([data-on])');
  await expect(toggle).toBeVisible();
  const still = await reduced(page);
  test.skip(!(await supported(page)) && !still, 'This engine draws no document snapshot');
  const before = await theme(page);
  await toggle.click();
  await expect.poll(() => theme(page)).not.toBe(before);
  const first = await crossfades(page);
  if (still) {
    expect(first.started, 'reduced motion changes the theme in place').toBe(0);
    return;
  }
  expect(first.started, 'the first click cross-fades').toBe(1);
  expect(first.marked, 'the snapshot carries the theme pacing').toBe(1);
  // Only the body and the cards pause: their own colour change would play twice.
  expect(first.paused).toEqual(['none', 'none']);
  await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-bt-theme-transition'))).toBe(false);
  await toggle.click();
  await expect.poll(() => theme(page)).toBe(before);
  expect((await crossfades(page)).started, 'a later click cross-fades the same way').toBe(2);
});

test('an arrow key on the switch cross-fades like a click', async ({ page }) => {
  await countCrossfades(page);
  await page.goto('/en/watches');
  const still = await reduced(page);
  test.skip(still || !(await supported(page)), 'Needs a document snapshot and motion');
  const current = page.locator('.bt-theme-switch').first().locator('.bt-segment-item[data-on]');
  await current.focus();
  const before = await theme(page);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => theme(page)).not.toBe(before);
  expect((await crossfades(page)).started).toBe(1);
});
