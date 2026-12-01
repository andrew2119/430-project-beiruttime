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
 * on a phone overflows. Each test holds the page at that point and finds that rest does not come
 * while the page is held, then lets the page go and finds it at rest, arrived.
 */

/** How long the list's read is held while rest is asked for: well inside the list's 4 s deadline. */
const READING_WINDOW_MS = 1_500;

test('a page is not at rest while a list is still reading its answer', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  let asked = false;
  let answered = false;
  await page.route('**/service-operations/v1/directory/businesses**', async (route) => {
    asked = true;
    await held;
    answered = true;
    await route.fallback();
  });
  await page.goto(localePath('en', '/services'));
  await expect(page.locator(PAGE_HEADING).first()).toBeVisible();
  await expect.poll(() => asked, { message: 'the list asked for the businesses' }).toBe(true);
  await expect(page.locator(LOADING_STATE), 'the list is still reading').toBeVisible();

  // The list gives up on a read after its own 4 s deadline and shows a failure, which is a page
  // at rest too, so the read is held for a fixed window well inside that deadline and let go.
  let rested = false;
  const rest = settleAtRest(page).then(() => {
    rested = true;
    return answered;
  });
  await page.waitForTimeout(READING_WINDOW_MS);
  expect(rested, 'not at rest while the list is reading').toBe(false);

  release();
  expect(await rest, 'rest came only after the list had its answer').toBe(true);
  await expect(page.locator(LOADING_STATE), 'the list has its answer').toHaveCount(0);
  expect(
    await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running' && animation.timeline instanceof DocumentTimeline && animation.effect?.getTiming().iterations !== Infinity).length),
    'the answer has finished arriving',
  ).toBe(0);
});

test('a page is not at rest while its title row waits for React to hydrate it', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  // Only the page's code is held: its stylesheets load, so the server HTML is parsed and drawn.
  await page.route((url) => url.pathname.startsWith('/_next/static/chunks/') && url.pathname.endsWith('.js'), async (route) => {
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
