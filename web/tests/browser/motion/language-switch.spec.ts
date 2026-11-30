import { test, expect, type Page } from '@playwright/test';
import { PAGE_HEADING } from '../visual/at-rest';

/**
 * Switching the language is one cross-fade over the whole document, on the
 * first switch after a load as on later ones: the old language holds still under
 * the snapshot until the new one is mirrored and filled in, so the direction
 * flip and the new copy land in a single frame and nothing moves after the
 * fade. With reduced motion the switch happens in place.
 */

type Switches = { started: number; nested: number; finished: number };
declare global {
  interface Window { __switches?: Switches }
}

async function countSwitches(page: Page) {
  await page.addInitScript(() => {
    const record: Switches = { started: 0, nested: 0, finished: 0 };
    window.__switches = record;
    const start = Document.prototype.startViewTransition;
    if (typeof start !== 'function') return;
    let active = 0;
    Document.prototype.startViewTransition = function (this: Document, ...args: Parameters<Document['startViewTransition']>) {
      record.started += 1;
      if (active > 0) record.nested += 1;
      active += 1;
      const transition = start.apply(this, args);
      void transition.finished.catch(() => undefined).finally(() => { active -= 1; record.finished += 1; });
      return transition;
    };
  });
}

const supported = (page: Page) => page.evaluate(() => typeof document.startViewTransition === 'function');
const reduced = (page: Page) => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
const switches = (page: Page) => page.evaluate(() => window.__switches!);
const heading = (page: Page) => page.locator(PAGE_HEADING).first();
const place = (page: Page) => heading(page).evaluate(node => { const box = node.getBoundingClientRect(); return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width) }; });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test('the first language switch after a load is one cross-fade with no jump after it', async ({ page }) => {
  await countSwitches(page);
  await page.goto('/en/watches');
  await expect(heading(page)).toBeVisible();
  const still = await reduced(page);
  test.skip(!still && !(await supported(page)), 'This engine draws no document snapshot');
  await page.locator('.bt-shell-rail .bt-locale-control').click();
  await expect(page).toHaveURL(/\/ar\/watches$/);
  await expect.poll(() => page.evaluate(() => document.documentElement.dir)).toBe('rtl');
  if (still) {
    expect((await switches(page)).started, 'reduced motion switches in place').toBe(0);
    return;
  }
  await expect.poll(async () => (await switches(page)).finished).toBe(1);
  const record = await switches(page);
  expect(record.started, 'one cross-fade carries the switch').toBe(1);
  expect(record.nested, 'no snapshot opens inside another').toBe(0);
  // What the fade revealed is where the page stays: the direction and the copy
  // landed under the snapshot, so nothing shifts once it ends.
  const revealed = await place(page);
  await page.waitForTimeout(600);
  expect(await place(page)).toEqual(revealed);
  await expect(page.locator('html')).not.toHaveAttribute('data-bt-theme-transition', '');
});

test('switching back is the same single cross-fade', async ({ page }) => {
  await countSwitches(page);
  await page.goto('/ar/watches');
  await expect(heading(page)).toBeVisible();
  test.skip((await reduced(page)) || !(await supported(page)), 'Needs a document snapshot and motion');
  await page.locator('.bt-shell-rail .bt-locale-control').click();
  await expect(page).toHaveURL(/\/en\/watches$/);
  await expect.poll(async () => (await switches(page)).finished).toBe(1);
  expect((await switches(page)).started).toBe(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.dir)).toBe('ltr');
});
