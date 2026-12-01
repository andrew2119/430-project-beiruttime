import { expect, test } from '@playwright/test';
import { localePath } from '../fixtures/worst-case';
import { LOADING_STATE, PAGE_HEADING, settleAtRest, unhydratedTitleRows } from './at-rest';

/**
 * A page is at rest only once it has finished arriving, and two ways it can look arrived
 * while it is not each once let a check read a page in the middle of changing.
 *
 * The services page draws its heading while its list is still reading the businesses, so on a
 * slow machine a scan ran over the busy list as its answer arrived and faded in, and read the
 * list heading's colour mid-fade. The about page draws a part streamed in late as server HTML,
 * and until React hydrates that part its title row keeps the one-line layout that a long title
 * on a phone overflows. Each test holds the page at that point until rest gives up waiting, so
 * rest never comes while the page is held, then lets the page go and finds it at rest, arrived.
 */

test('a page is not at rest while a list is still reading its answer', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  let asked = false;
  await page.route('**/service-operations/v1/directory/businesses**', async (route) => {
    asked = true;
    await held;
    await route.fallback();
  });
  await page.goto(localePath('en', '/services'));
  await expect(page.locator(PAGE_HEADING).first()).toBeVisible();
  await expect.poll(() => asked, { message: 'the list asked for the businesses' }).toBe(true);
  await expect(page.locator(LOADING_STATE), 'the list is still reading').toBeVisible();

  await expect(settleAtRest(page), 'not at rest while the list is reading').rejects.toThrow(/aria-busy/);

  release();
  await settleAtRest(page);
  await expect(page.locator(LOADING_STATE), 'the list has its answer').toHaveCount(0);
  expect(
    await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running' && animation.timeline instanceof DocumentTimeline && animation.effect?.getTiming().iterations !== Infinity).length),
    'the answer has finished arriving',
  ).toBe(0);
});

test('a page is not at rest while its title row waits for React to hydrate it', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  await page.route('**/_next/static/chunks/**', async (route) => {
    await held;
    await route.fallback();
  });
  // The page's code is held, so its load never comes; its server HTML is drawn all the same.
  await page.goto(localePath('en', '/about'), { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.hx-titlerow').first(), 'the server drew the title row').toBeVisible();
  expect(await page.evaluate(unhydratedTitleRows), 'the title row is not hydrated yet').toBeGreaterThan(0);

  await expect(settleAtRest(page), 'not at rest while the title row is not hydrated').rejects.toThrow(/every page title row is hydrated/);

  release();
  await settleAtRest(page);
  expect(await page.evaluate(unhydratedTitleRows), 'every title row is hydrated').toBe(0);
});
