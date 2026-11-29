import { expect, test, type Page } from '@playwright/test';
import { backToWatches, leaveAt, openWatches, pageTitle, pressAtRest, watchCards } from './place';

/**
 * Arriving where the person already was. A return (the back control, the browser's Back
 * and Forward) fades the page in as one piece at once: its own entry motions finish on
 * the spot, a loading frame standing in for it shows at once with no fade, and content
 * that arrives later inside the faded page moves with it instead of fading again. A
 * move within a section keeps the header still while the tabs' highlight slides over.
 * A key press on a link never arms an arrival. The fade is the stylesheet's
 * (`[data-bt-return]`, styles/page-header.css); the mark on <html> is `data-arrival`.
 */

const LISTING = '/api/web/v1/catalog/v1/discovery/watches';

/** Note, from now on, every part marked to fade in and every arrival mark set. */
async function recordArrivals(page: Page) {
  await page.evaluate(() => {
    const log = { faded: [] as Element[], kinds: [] as string[] };
    (window as unknown as { arrivalLog: typeof log }).arrivalLog = log;
    new MutationObserver((records) => {
      for (const record of records) {
        const part = record.target as Element;
        if (record.attributeName === 'data-bt-return' && part.hasAttribute('data-bt-return')) log.faded.push(part);
        if (record.attributeName === 'data-arrival' && document.documentElement.dataset.arrival) log.kinds.push(document.documentElement.dataset.arrival);
      }
    }).observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['data-bt-return', 'data-arrival'] });
  });
}
/** What the log holds: the kinds set, how many parts faded, whether any faded part sits
 *  inside another, whether one was a loading placeholder, and whether one holds the header. */
const arrivals = (page: Page) =>
  page.evaluate(() => {
    const { faded, kinds } = (window as unknown as { arrivalLog: { faded: Element[]; kinds: string[] } }).arrivalLog;
    const loading = '[aria-busy="true"]:not(button), .bt-skeleton, .bt-page-wait';
    return {
      kinds,
      faded: faded.length,
      nested: faded.some((part) => faded.some((other) => other !== part && other.contains(part))),
      placeholder: faded.some((part) => part.matches(loading)),
      header: faded.some((part) => !!part.querySelector('.bt-header-panel') || !!part.closest('.bt-header-panel')),
    };
  });
/** The header card's own entry motions still playing. */
const headerMoving = (page: Page) =>
  page.evaluate(() => document.querySelector('.bt-header-panel')?.getAnimations({ subtree: true }).filter((animation) => animation.playState === 'running' && animation.effect?.getTiming().iterations !== Infinity).length ?? 0);

test.describe('arriving where the person already was', () => {
  test('the back control from a watch fades the list in as one piece, at once', async ({ page }) => {
    await openWatches(page);
    await leaveAt(page, watchCards(page).nth(6));
    await pressAtRest(page, watchCards(page).nth(6));
    await expect(pageTitle(page)).toBeVisible();
    await recordArrivals(page);
    await pressAtRest(page, backToWatches(page));
    await expect(page).toHaveURL(/\/en\/watches$/);
    expect(await headerMoving(page), 'the header does not rise in again on a return').toBe(0);
    await expect.poll(() => arrivals(page)).toMatchObject({ kinds: ['return'], nested: false, placeholder: false });
    expect((await arrivals(page)).faded).toBeGreaterThanOrEqual(1);
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.arrival ?? null)).toBeNull();
  });

  test('a cold Back shows the list\'s loading frame at once and fades the list in once', async ({ page }) => {
    await openWatches(page);
    await pressAtRest(page, watchCards(page).nth(2));
    await expect(pageTitle(page)).toBeVisible();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route((url) => url.pathname === LISTING, async (route) => { await held; await route.continue(); });
    await page.evaluate(() => (window as unknown as { queryClientReset?: () => void }).queryClientReset?.());
    await recordArrivals(page);
    await page.goBack();
    await expect(page.locator('.bt-page-wait, .bt-skeleton').first()).toBeVisible();
    expect((await arrivals(page)).placeholder, 'the loading frame shows at once, with no fade').toBe(false);
    release();
    await expect(watchCards(page).first()).toBeVisible();
    await expect.poll(() => arrivals(page)).toMatchObject({ kinds: ['return'], nested: false, placeholder: false });
  });

  test('content arriving late after a return does not fade again', async ({ page }) => {
    await openWatches(page);
    await pressAtRest(page, watchCards(page).nth(1));
    const similar = page.getByRole('region', { name: /similar/i });
    await pressAtRest(page, similar.getByRole('link').first());
    await expect(pageTitle(page)).toBeVisible();
    // The previous watch's similar watches arrive after its page has faded in.
    await page.route((url) => url.pathname.endsWith('/similar'), async (route) => { await new Promise((resolve) => setTimeout(resolve, 400)); await route.continue(); });
    await recordArrivals(page);
    await page.goBack();
    await expect(similar.getByRole('link').first()).toBeVisible();
    const seen = await arrivals(page);
    expect(seen.kinds).toEqual(['return']);
    expect(seen.nested, 'a late part inside the faded page moves with it').toBe(false);
    expect(seen.faded).toBe(1);
  });

  test('the browser\'s Back and Forward fade each page in at once', async ({ page }) => {
    await openWatches(page);
    await pressAtRest(page, watchCards(page).nth(3));
    await expect(pageTitle(page)).toBeVisible();
    await recordArrivals(page);
    await page.goBack();
    await expect(watchCards(page).first()).toBeVisible();
    await page.goForward();
    await expect(pageTitle(page)).toBeVisible();
    await expect.poll(async () => (await arrivals(page)).kinds).toEqual(['return', 'return']);
    expect(await headerMoving(page)).toBe(0);
  });

  test('a newly opened page rises in as usual: opening is no return', async ({ page }) => {
    await openWatches(page);
    await recordArrivals(page);
    await pressAtRest(page, watchCards(page).nth(3));
    await expect(pageTitle(page)).toBeVisible();
    const seen = await arrivals(page);
    expect(seen.kinds).toEqual([]);
    expect(seen.faded).toBe(0);
  });

  test('Space on a marked link does not arm an arrival', async ({ page }) => {
    await openWatches(page);
    await pressAtRest(page, watchCards(page).nth(3));
    await expect(pageTitle(page)).toBeVisible();
    await recordArrivals(page);
    await backToWatches(page).focus();
    await page.keyboard.press('Space');
    await page.waitForTimeout(200);
    expect((await arrivals(page)).kinds).toEqual([]);
  });

  test('under reduced motion a return marks no fade and nothing moves', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openWatches(page);
    await pressAtRest(page, watchCards(page).nth(3));
    await recordArrivals(page);
    await pressAtRest(page, backToWatches(page));
    await expect(watchCards(page).first()).toBeVisible();
    const seen = await arrivals(page);
    expect(seen.kinds).toEqual(['return']);
    expect(seen.faded).toBe(0);
  });
});
